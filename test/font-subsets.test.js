import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { comparePdfPages } from '../index.js'
import { extractDocument, extractPdf } from '../src/adapters.js'
import { addDrawing, box, cffPage, charstring, content, copyOf, editOutlines, editTables, find, findAll, isComposite, isSimple, keepPages, pageNumbers, putTogether, renumber, replace, seeded, simplePages, swapText, takeApart, target } from './font-files.js'

const file = (name) => readFileSync(new URL(`../fixtures/subsets/files/${name}.pdf`, import.meta.url))
const document = (name) => readFileSync(new URL(`../fixtures/documents/files/${name}.pdf`, import.meta.url))
const read = (bytes, fontKeys = 'glyphs', version = '1') => extractPdf(bytes, { scope: 's', bundle: 'b', version, fontKeys })
const keys = (bytes, fontKeys) => read(bytes, fontKeys).pageSet.pages.map((page) => page.content)
const kept = (before, after, fontKeys) => comparePdfPages(read(before, fontKeys).pageSet, read(after, fontKeys, '2').pageSet).alignment.length

test('BD-18: a new character in a font subset, or another order of its characters, changes only the page that draws it, for each exporter', () => {
  for (const [name, count] of [['chrome-report', 200], ['chrome-chinese', 40], ['quartz-report', 200], ['pdfkit-report', 40], ['pdfkit-chinese', 40], ['pdfkit-date', 20]]) {
    const [before, after] = [file(`${name}-1`), file(`${name}-2`)]
    assert.equal(kept(before, after, 'bytes'), 0, name)
    assert.equal(kept(before, after), count - 1, name)
    const { fontKeys } = read(after)
    assert.deepEqual([fontKeys.kind, fontKeys.fontsByBytes, fontKeys.pagesByBytes], ['glyphs', 0, 0], name)
    assert.ok(fontKeys.fonts > 0, name)
  }
})

test('BD-18: without the option nothing changes, and the two kinds of keys never meet', () => {
  for (const bytes of [file('chrome-report-1'), file('quartz-report-1'), document('typst-loans'), document('reportlab-rota-1'), document('pikepdf-active')]) {
    const plain = extractPdf(bytes, { scope: 's', bundle: 'b', version: '1' })
    assert.deepEqual(read(bytes, 'bytes'), plain)
    assert.equal(Object.hasOwn(plain, 'fontKeys'), false)
    const glyphs = read(bytes)
    const other = new Set([...plain.pageSet.pages, ...plain.items].map((entry) => entry.content))
    const pages = glyphs.items.find((item) => item.id === 'pdf:pages')
    for (const { content } of [...glyphs.pageSet.pages, pages]) assert.ok(content.startsWith('glyphs:sha256:') && !other.has(content))
    assert.equal(comparePdfPages(plain.pageSet, { ...glyphs.pageSet, version: '2' }).alignment.length, 0)
  }
  for (const fontKeys of ['glyph', null, true]) assert.throws(() => read(file('pdfkit-report-1'), fontKeys), /invalid options/)
  assert.throws(() => extractDocument(file('pdfkit-report-1'), { scope: 's', bundle: 'b', version: '1', fontKeys: 'glyphs' }), /invalid options/)
})

// One page of a file from an exporter, and what may be done to it.
const one = (name, page) => keepPages(takeApart(file(name)), [page])
const english = one('chrome-report-2', 131) // "Checked by Zoë.", with a composite glyph
const simple = one('quartz-report-2', 131)
const drawn = one('chrome-chinese-2', 21)
const cff = one('pdfkit-chinese-2', 21)

const program = (f) => target(f, find(f, /\/FontFile2/).dict, 'FontFile2')
const biggest = (f) => findAll(f, /\/FontFile2/).map(({ dict }) => target(f, dict, 'FontFile2')).sort((a, b) => b.data.length - a.data.length)[0]
const outlines = (change) => (f) => editOutlines(biggest(f), change)
const flip = (tag, at) => (f) => editTables(biggest(f), (tables) => { tables.get(tag)[at] ^= 1 })
const lastPoint = (outline) => {
  // Fixture outlines are padded, so the last byte that is not zero is part of a coordinate.
  let at = outline.length - 1
  while (outline[at] === 0) at -= 1
  return at
}

function checkEach(base, changes) {
  const [before] = keys(putTogether(base))
  assert.equal(keys(putTogether(copyOf(base)))[0], before)
  for (const [name, change] of Object.entries(changes)) {
    const f = copyOf(base)
    change(f)
    const [after] = keys(putTogether(f))
    assert.notEqual(after, before, name)
    assert.ok(after.startsWith('glyphs:sha256:'), name)
  }
}

test('BD-18: a change to anything that decides how a drawn TrueType character looks changes the key', () => {
  checkEach(english, {
    'an outline': outlines((list) => { for (const outline of list.filter(isSimple)) outline[lastPoint(outline)] ^= 1 }),
    'which glyph is an accent': outlines((list) => { const parts = list.find(isComposite); parts.writeUInt16BE(parts.readUInt16BE(12) + 1, 12) }),
    'where an accent is': outlines((list) => { const parts = list.find(isComposite); parts[parts.length - 1 - 2] ^= 8 }),
    'the outline of an accent': outlines((list) => { const parts = list.find(isComposite); const at = parts.readUInt16BE(parts.readUInt16BE(10) & 1 ? 20 : 18); list[at][lastPoint(list[at])] ^= 1 }),
    'units per em': flip('head', 19), 'the font program': flip('fpgm', 0), 'the size program': flip('prep', 0), 'the control values': flip('cvt ', 3),
    'the metrics of all glyphs': (f) => editTables(program(f), (tables) => { for (let at = 0; at < tables.get('hmtx').length - 3; at += 4) tables.get('hmtx')[at + 1] ^= 1 }),
    'two glyphs that change places': outlines((list) => { const at = list.map((outline, i) => (isSimple(outline) ? i : -1)).filter((i) => i > 3); [list[at[0]], list[at[1]]] = [list[at[1]], list[at[0]]]; [list[at[2]], list[at[3]]] = [list[at[3]], list[at[2]]] }),
    'a width': (f) => replace(find(f, /\/W \[/), /\/W \[0 \[500 300\]/, '/W [0 [500 310]'),
    'the usual width': (f) => replace(find(f, /\/W \[/), /\/W \[.*\](\s*\/DW \d+)?/, '/DW 432'),
    'another map from code to glyph': (f) => {
      const map = Buffer.alloc(2048)
      for (let cid = 0; cid < 1024; cid += 1) map.writeUInt16BE(cid ^ 1, 2 * cid)
      f.objects.set(9000, { dict: '<< >>', data: map })
      replace(find(f, /\/CIDToGIDMap/), '/CIDToGIDMap /Identity', '/CIDToGIDMap 9000 0 R')
    },
    'the text of a glyph': (f) => swapText(target(f, find(f, /\/ToUnicode/).dict, 'ToUnicode'), /<005A>/i, '<005B>'),
    'no text': (f) => replace(find(f, /\/ToUnicode/), /\/ToUnicode \d+ 0 R/, ''),
    'no font program': (f) => replace(find(f, /\/FontFile2/), /\/FontFile2 \d+ 0 R/, ''),
    'another font name': (f) => replace(find(f, /\/Subtype ?\/Type0/), /\+Subset/, '+Another'),
    'another writing mode': (f) => replace(find(f, /\/Identity-H/), '/Identity-H', '/Identity-V'),
    'another character set': (f) => replace(find(f, /\/Ordering/), '(Identity)', '(Japan1)'),
    'font flags': (f) => replace(find(f, /\/Flags/), '/Flags 4', '/Flags 6'),
    'the size of the text': (f) => swapText(content(f), / 16 Tf/, ' 15 Tf'),
    'one character': (f) => swapText(content(f), /<(....)(....)/, '<$2$1'),
  })
})

test('BD-18 regression: a table that no glyph needs, but that can make a viewer refuse the font, changes the key when it is damaged', () => {
  // Found by scripts/font-check.mjs: Quartz draws no text with this font when `name` holds a wrong number of records.
  checkEach(english, { 'the number of names': flip('name', 2), 'the version of the glyph names': flip('post', 1), 'the size of a character map': flip('cmap', 23) })
  checkEach(simple, { 'the number of names': flip('name', 2), 'the version of the glyph names': flip('post', 1), 'the number of glyph names': flip('post', 32), 'the length of a glyph name': flip('post', 114), 'the language of the character map': flip('cmap', 17), 'data after the character map': flip('cmap', 98), 'data after the glyph names': (f) => editTables(biggest(f), (tables) => { tables.set('post', Buffer.concat([tables.get('post'), Buffer.from('more')])) }) })
})

test('BD-18: a change to a font with codes of one byte, to its encoding or to its widths changes the key', () => {
  const letters = (f) => find(f, /\/FirstChar 33/)
  checkEach(simple, {
    'an outline': outlines((list) => { for (const outline of list.filter(isSimple)) outline[lastPoint(outline)] ^= 1 }),
    'the character map': flip('cmap', 60),
    'all widths': (f) => replace(letters(f), /\/Widths \[ \d+/, '/Widths [ 1'),
    'the first code': (f) => replace(letters(f), '/FirstChar 33', '/FirstChar 34'),
    'an encoding': (f) => replace(letters(f), '/FirstChar', '/Encoding /MacRomanEncoding /FirstChar'),
    'an encoding with other names': (f) => replace(letters(f), '/FirstChar', '/Encoding << /Differences [33 /A] >> /FirstChar'),
    'another encoding of the space': (f) => replace(find(f, /\/FirstChar 32/), '/MacRomanEncoding', '/WinAnsiEncoding'),
    'the text of a glyph': (f) => swapText(target(f, letters(f).dict, 'ToUnicode'), /<005a>/i, '<005b>'),
    'word spacing': (f) => swapText(content(f), /BT/, 'BT 3 Tw'),
  })
})

// A font with codes of one byte, made here. Each page shows one text.
const made = (settings) => read(putTogether(simplePages(settings)))
const same = (one, two) => one.pageSet.pages.map(({ content }, i) => content === two.pageSet.pages[i].content)

test('BD-18 regression: the names of the glyphs count, because viewers also look up a character by its name', () => {
  // In a font with only a (3, 0) map, PDF.js takes these names first.
  for (const kind of ['3 0', '3 1', '1 0']) {
    for (const encoding of ['/WinAnsiEncoding', '/MacRomanEncoding']) {
      const settings = { maps: { [kind]: { 65: 1, 66: 2, 67: 3 } }, encoding, texts: ['(A)', '(B)', '(C)'] }
      const [before, after] = [['.notdef', 'A', 'B', 'C'], ['.notdef', 'B', 'A', 'C']].map((names) => made({ ...settings, names }))
      assert.deepEqual([before, after].map(({ fontKeys }) => [fontKeys.fontsByBytes, fontKeys.pagesByBytes]), [[0, 0], [0, 0]])
      assert.deepEqual(same(before, after), [false, false, true], `${kind} ${encoding}`)
      // A name that is missing, or that two glyphs have.
      for (const [names, pages] of [[['.notdef', 'A', 'other', 'C'], 1], [['.notdef', 'A', 'A', 'C'], 2]]) {
        const other = made({ ...settings, names })
        assert.equal(other.fontKeys.pagesByBytes, pages)
        assert.deepEqual(same(before, other), [pages === 1, false, true], `${kind} ${encoding} ${names}`)
      }
    }
  }
  // Names of characters outside of ASCII, by their number in the list for Macs (98 is Adieresis) and spelled out.
  const names = ['.notdef', 'Adieresis', 'caron', 'Euro', 'brokenbar', 'thorn']
  for (const [encoding, codes] of [['/WinAnsiEncoding', { c4: 1, 80: 3, a6: 4, fe: 5 }], ['/MacRomanEncoding', { 80: 1, ff: 2 }]]) {
    const maps = { '3 1': { 0xc4: 1, 0x2c7: 2, 0x20ac: 3, 0xa6: 4, 0xfe: 5 } }
    assert.equal(made({ maps, names, encoding, count: 6, texts: Object.keys(codes).map((code) => `<${code}>`) }).fontKeys.pagesByBytes, 0, encoding)
  }
  const f = simplePages({ maps: { '3 1': { 0xc4: 1 } }, names: ['.notdef', 'x'], count: 2, texts: ['<c4>'] })
  editTables(f.objects.get(7), (tables) => { tables.set('post', Buffer.concat([tables.get('post').subarray(0, 34), Buffer.from([0, 0, 0, 98])])) })
  assert.equal(read(putTogether(f)).fontKeys.pagesByBytes, 0)
  // A character that only its name leads to. Quartz and PDF.js both draw glyph 2 for it, and nothing without the name.
  for (const [code, name] of [['80', 'Euro'], ['a6', 'brokenbar'], ['8a', 'Scaron']]) {
    const [before, after] = [name, 'X'].map((last) => made({ maps: { '1 0': { 65: 1, 0xdb: 1 } }, names: ['.notdef', 'A', last], count: 3, texts: [`<41${code}>`] }))
    assert.deepEqual(same(before, after), [false], name)
  }
})

test('BD-18 regression: a character that the Mac character set does not have is not looked up under another code', () => {
  // Quartz draws glyph 0 for these. Code 0 and code 0xdb of the map are not what they mean.
  for (const [code, maps] of [['a6', { 0: 1, 65: 2 }], ['80', { 0xdb: 1, 65: 2 }]]) {
    const [before, after] = [{}, { 0: [800, 800] }].map((boxes) => made({ maps: { '1 0': maps }, count: 3, boxes, texts: [`<41${code}>`, '(A)'] }))
    assert.deepEqual(same(before, after), [false, true], code)
    assert.equal(before.fontKeys.pagesByBytes, 1)
  }
})

test('BD-18 regression: without an encoding, a code that is another character in the standard encoding is not looked up as Unicode', () => {
  // Found by scripts/font-check.mjs: PDF.js draws the glyphs 2 and 3 for these codes, and Quartz draws glyph 0.
  for (const kinds of [['3 1'], ['3 1', '1 0']]) {
    const maps = Object.fromEntries(kinds.map((kind) => [kind, { 39: 3, 65: 1, 0x8a: 2, 0xa6: 3 }]))
    const [before, after] = [{}, { 0: [800, 800] }].map((boxes) => made({ maps, encoding: '', flags: 4, boxes, texts: ['(A)', '<8a>', '<a6>', '<27>'] }))
    assert.deepEqual(same(before, after), [true, false, false, false], `${kinds}`)
    assert.equal(before.fontKeys.pagesByBytes, 3)
  }
})

test('BD-18: word spacing makes code 32 differ from another code with the same glyph, width and text', () => {
  const text = 'begincmap 1 begincodespacerange <00> <FF> endcodespacerange 3 beginbfchar <20> <0020> <21> <0020> <22> <0020> endbfchar endcmap'
  const { fontKeys, pageSet } = made({ maps: { '1 0': { 32: 1, 33: 1, 34: 1 } }, encoding: '', flags: 4, text, texts: ['( )', '(!)', '(")'] })
  assert.deepEqual([fontKeys.fontsByBytes, fontKeys.pagesByBytes], [0, 0])
  const [space, one, two] = pageSet.pages.map(({ content }) => content)
  assert.equal(one, two)
  assert.notEqual(space, one)
})

// The same two characters in a TrueType font and in a Type 3 font, with this table of widths.
const drawnPage = (widths, codes = '[65 /A /B]') => ({
  root: 1,
  objects: new Map(Object.entries({
    1: { dict: '<< /Type /Catalog /Pages 2 0 R >>', data: null },
    2: { dict: '<< /Type /Pages /Count 1 /Kids [3 0 R] >>', data: null },
    3: { dict: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 60] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', data: null },
    4: { dict: '<< >>', data: Buffer.from('BT /F1 40 Tf 5 9 Td (BA) Tj ET') },
    5: { dict: `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /A 6 0 R /B 7 0 R >> /Encoding << /Differences ${codes} >> ${widths} >>`, data: null },
    6: { dict: '<< >>', data: Buffer.from('200 0 0 0 400 700 d1 0 0 400 700 re f') },
    7: { dict: '<< >>', data: Buffer.from('400 0 0 0 300 300 d1 0 0 300 300 re f') },
  }).map(([number, object]) => [Number(number), object])),
})
const simplePage = (widths) => {
  const f = simplePages({ maps: { '3 1': { 65: 1, 66: 2 } }, texts: ['(BA)'] })
  replace(f.objects.get(5), /\/FirstChar.*\/Widths \[[^\]]*\]/, widths)
  return f
}

test('BD-18 regression: a table of widths that a viewer refuses changes the key of a font with codes of one byte', () => {
  // Quartz then takes other widths for all characters, and PDF.js does not.
  const list = (count) => Array(count).fill(200).join(' ')
  const refused = {
    'no last code': '/FirstChar 65 /Widths [200 1500]',
    'a last code that is a name': '/FirstChar 65 /LastChar /Bad /Widths [200 1500]',
    'a last code with a fraction': '/FirstChar 65 /LastChar 66.5 /Widths [200 1500]',
    'a last code with a decimal point': '/FirstChar 65 /LastChar 66.0 /Widths [200 1500]',
    'a first code with a decimal point': '/FirstChar 65. /LastChar 66 /Widths [200 1500]',
    'a last code with a decimal point, stored elsewhere': '/FirstChar 65 /LastChar 90 0 R /Widths [200 1500]',
    'a last code before the first': '/FirstChar 65 /LastChar 64 /Widths [200 1500]',
    'a last code of 0': '/FirstChar 65 /LastChar 0 /Widths [200 1500]',
    'a last code above 255': `/FirstChar 65 /LastChar 256 /Widths [200 1500 ${list(190)}]`,
    'a first code below 0': `/FirstChar -1 /LastChar 66 /Widths [${list(66)} 200 1500]`,
    'too few widths': '/FirstChar 65 /LastChar 67 /Widths [200 1500]',
    'too many widths': '/FirstChar 65 /LastChar 66 /Widths [200 1500 9]',
    'a width that is no number': '/FirstChar 65 /LastChar 67 /Widths [200 1500 /Bad]',
  }
  for (const [kind, page] of [['TrueType', simplePage], ['Type 3', drawnPage]]) {
    const made = (widths) => {
      const f = page(widths)
      f.objects.set(90, { dict: '66.0', data: null })
      return read(putTogether(f))
    }
    const usual = made('/FirstChar 65 /LastChar 66 /Widths [200 1500]')
    assert.equal(usual.fontKeys.fontsByBytes + usual.fontKeys.pagesByBytes, 0, kind)
    // Without a width for one of its characters, only the page falls back.
    const less = made('/FirstChar 65 /LastChar 65 /Widths [200]')
    assert.deepEqual([same(usual, less), less.fontKeys.pagesByBytes], [[false], 1], kind)
    // Entries for characters that nothing draws don't count.
    for (const widths of [`/FirstChar 0 /LastChar 66 /Widths [${list(65)} 200 1500]`, `/FirstChar 65 /LastChar 255 /Widths [200 1500 ${list(189)}]`]) assert.deepEqual(same(usual, made(widths)), [true], `${kind} ${widths}`)
    for (const [name, widths] of Object.entries(refused)) {
      const other = made(widths)
      assert.deepEqual([same(usual, other), other.fontKeys.fontsByBytes], [[false], 1], `${kind}: ${name}`)
    }
  }
})

test('BD-18 regression: a whole number with a decimal point is another value, because Quartz refuses it as a code or a size', () => {
  const pair = (one, two) => [one, two].map((f) => read(putTogether(f)))
  const widths = '/FirstChar 65 /LastChar 66 /Widths [200 1500]'
  assert.deepEqual(same(...pair(drawnPage(widths), drawnPage(widths, '[65.0 /A /B]'))), [false])
  const wide = (list) => {
    const f = cffPage()
    replace(f.objects.get(6), '/DW 500', `/DW 500 /W ${list}`)
    return f
  }
  for (const list of ['[5.0 [700] 7 7 300]', '[5 [700] 7.0 7 300]', '[5 [700] 7 7.0 300]']) assert.deepEqual(same(...pair(wide('[5 [700] 7 7 300]'), wide(list))), [false], list)
  // A width can have a fraction, so there a decimal point says nothing.
  assert.deepEqual(same(...pair(wide('[5 [700] 7 7 300]'), wide('[5 [700.0] 7 7 300.0]'))), [true])

  const picture = (settings) => {
    const f = cffPage()
    replace(f.objects.get(3), '/Resources <<', '/Resources << /XObject << /I 9 0 R >>')
    f.objects.get(4).data = Buffer.concat([Buffer.from('q 90 0 0 90 9 9 cm /I Do Q '), f.objects.get(4).data])
    f.objects.set(9, { dict: `<< /Type /XObject /Subtype /Image /ColorSpace /DeviceGray ${settings} >>`, data: Buffer.from([1, 0, 99, 2, 50, 50]) })
    return f
  }
  const usual = '/Width 2 /Height 2 /BitsPerComponent 8 /DecodeParms << /Predictor 12 /Columns 2 >>'
  for (const [from, to] of [['Width 2', 'Width 2.0'], ['BitsPerComponent 8', 'BitsPerComponent 8.0'], ['Columns 2', 'Columns 2.0'], ['Predictor 12', 'Predictor 12.']]) {
    const [before, after] = pair(picture(usual), picture(usual.replace(from, to)))
    assert.deepEqual([same(before, after), after.complete, after.fontKeys.pagesByBytes], [[false], true, 0], to)
  }
  // The default keys take the two for one, as they did before.
  const plain = ['Width 2', 'Width 2.0'].map((width) => keys(putTogether(picture(usual.replace('Width 2', width))), 'bytes'))
  assert.deepEqual(plain[0], plain[1])
  // The same settings for the content of the page or for the font, where they are not part of what is drawn, and for a
  // page that is compared by its bytes: here its text has no font.
  const stored = (number, end, text) => {
    const f = cffPage({}, { text })
    if (text === '') f.objects.get(4).data = Buffer.from('BT <0005> Tj ET')
    const { dict, data } = f.objects.get(number)
    f.objects.set(number, { dict: dict.replace('<<', `<< /DecodeParms << /Predictor 12 /Columns ${data.length}${end} >>`), data: Buffer.concat([Buffer.from([0]), data]) })
    return f
  }
  for (const [number, text] of [[4, undefined], [4, ''], [8, undefined]]) {
    const [before, after] = pair(stored(number, '', text), stored(number, '.0', text))
    assert.deepEqual([same(before, after), before.fontKeys.pagesByBytes, after.complete], [[false], text === '' ? 1 : 0, true], `${number} ${text}`)
  }
})

test('BD-18 regression: a map to glyphs that has more entries than there are codes changes the key', () => {
  // Quartz draws other glyphs when the map has 140,000 bytes. A code has two bytes, so 65,536 entries are all.
  const mapped = (size) => {
    const f = copyOf(english)
    const map = Buffer.alloc(size)
    for (let cid = 0; cid < 90; cid += 1) map.writeUInt16BE(cid, 2 * cid)
    f.objects.set(9000, { dict: '<< >>', data: map })
    replace(find(f, /\/CIDToGIDMap/), '/CIDToGIDMap /Identity', '/CIDToGIDMap 9000 0 R')
    return read(putTogether(f))
  }
  const [usual, full, large] = [2048, 131072, 140000].map(mapped)
  assert.deepEqual([usual, full, large].map(({ fontKeys }) => fontKeys.fontsByBytes), [0, 0, 1])
  assert.deepEqual([same(usual, full), same(usual, large)], [[true], [false]])
})

test('BD-18: a change to a Type 3 font, or to a CFF font and its subroutines, changes the key', () => {
  const font = (f) => find(f, /\/Type3/)
  const glyphs = (f) => [...font(f).dict.matchAll(/\/g[0-9A-F]+ (\d+) 0 R/g)].map(([, number]) => f.objects.get(Number(number)))
  checkEach(drawn, {
    'the font matrix': (f) => replace(font(f), /\/FontMatrix \[\S+/, '/FontMatrix [.0011'),
    'the glyphs': (f) => { for (const glyph of glyphs(f)) swapText(glyph, /$/, ' 0 0 9 9 re f') },
    'the names of the codes': (f) => replace(font(f), /\/Differences \[0 \/g0/, '/Differences [1 /g0'),
    'a width': (f) => replace(font(f), /\/Widths \[500 300/, '/Widths [500 301'),
    'a font box that cuts': (f) => replace(font(f), /\/FontBBox \[[^\]]*\]/, '/FontBBox [50 0 60 -10]'),
    'a glyph that uses something without resources': (f) => { for (const glyph of glyphs(f)) swapText(glyph, /$/, ' /G3 gs') },
  })
  checkEach(cff, {
    'a width': (f) => replace(find(f, /\/W \[/), /\/W \[0 \[500 1000/, '/W [0 [500 1001'),
    'a kind of font program': (f) => replace(find(f, /CIDFontType0C/), 'CIDFontType0C', 'OpenType'),
  })

  const made = (...settings) => putTogether(cffPage(...settings))
  const [key] = keys(made())
  assert.deepEqual(read(made()).fontKeys, { kind: 'glyphs', fonts: 1, fontsByBytes: 0, pagesByBytes: 0 })
  // The same drawing without subroutines, and one more character that is not drawn.
  assert.equal(keys(made({ local: [], shared: [], glyph: [50, 0, 'rmoveto', 100, 'vlineto', 100, 'hlineto', -100, 'vlineto', 0, 'hmoveto', 'endchar'] }))[0], key)
  assert.equal(keys(made({}, { extra: [[9, charstring(3, 'hmoveto', 4, 'hlineto', 5, 'vlineto', 'endchar')]] }))[0], key)
  for (const [name, other] of Object.entries({
    'a subroutine of the font': made({ local: [charstring(101, ...box.slice(1))] }),
    'a subroutine of all fonts': made({ shared: [charstring(1, 'hmoveto', 'return')] }),
    'a glyph': made({ glyph: [51, 0, 'rmoveto', -107, 'callsubr', -107, 'callgsubr', 'endchar'] }),
    'the font matrix': made({ matrix: ['0.002', '0', '0', '0.001', '0', '0'] }),
    'a hint': made({}, { hint: 61 }),
    'a character that the font does not have': made({}, { text: '<00050008>' }),
    'other characters': made({}, { text: '<00070005>' }),
  })) assert.notEqual(keys(other)[0], key, name)
  // A subroutine that calls itself, one that is missing, one without an end, and nine that each call the next one 40 times.
  const growing = Array.from({ length: 9 }, (_, i) => charstring(...(i === 8 ? [1, 'hmoveto'] : Array.from({ length: 40 }, () => [i + 1 - 107, 'callsubr']).flat()), 'return'))
  for (const local of [[charstring(-107, 'callsubr', 'return')], [], [charstring(5, 'hlineto')], growing]) {
    const { fontKeys } = read(made({ local }))
    assert.equal(fontKeys.fontsByBytes, 1)
  }
})

test('BD-18: text in forms, patterns, annotations and Type 3 glyphs counts, and a font from outside makes a page fall back', () => {
  const change = (...settings) => putTogether(addDrawing(...settings))
  for (const at of ['form', 'pattern', 'mask', 'glyph', 'annotation']) {
    const usual = read(change(copyOf(english), { at }))
    assert.equal(usual.fontKeys.pagesByBytes, 0, at)
    assert.notEqual(keys(change(copyOf(english), { at, inside: 'BT /F9 20 Tf <003C> Tj ET' }))[0], usual.pageSet.pages[0].content, at)
    // The font gets a glyph that nothing draws, and the same page keeps its key.
    const more = copyOf(english)
    outlines((list, tables) => {
      list.push(Buffer.from(list.find(isSimple)))
      tables.get('maxp').writeUInt16BE(list.length, 4)
      tables.set('hmtx', Buffer.concat([tables.get('hmtx'), Buffer.from([2, 0, 0, 0])]))
      tables.get('hhea').writeUInt16BE(tables.get('hhea').readUInt16BE(34) + 1, 34)
    })(more)
    assert.equal(keys(change(more, { at }))[0], usual.pageSet.pages[0].content, at)
    // And with another outline for that character the key changes.
    const other = copyOf(english)
    outlines((list) => { list[0x28][lastPoint(list[0x28])] ^= 1 })(other)
    assert.notEqual(keys(change(other, { at }))[0], usual.pageSet.pages[0].content, at)
    // Text that has its font from whatever is around it.
    assert.equal(read(change(copyOf(english), { at, inside: 'BT <0028> Tj ET' })).fontKeys.pagesByBytes, 1, at)
  }
  for (const at of ['state', 'state after a font']) assert.equal(read(change(copyOf(english), { at })).fontKeys.pagesByBytes, 1, at)
})

test('BD-18: the part of a page that is shown, its unit and its layers count next to characters that are read by glyph', () => {
  const made = cffPage()
  // `at` says what the layer holds: the text of the page, or a form that it draws.
  const page = (base, { box = null, layer = '', settings = null, at = 'text' } = {}) => {
    const f = at === 'form' ? addDrawing(copyOf(base), { inside: `BT /F9 20 Tf <${base === made ? '0005' : '0028'}> Tj ET` }) : copyOf(base)
    const sheet = f.objects.get(pageNumbers(f)[0])
    if (box !== null) sheet.dict = sheet.dict.replace(/\/(?:MediaBox|CropBox) ?\[[^\]]*\]/g, '').replace(/>>\s*$/, `${box} >>`)
    if (settings !== null) {
      f.objects.set(9100, { dict: `<< ${layer} /Name (Draft) >>`, data: null })
      if (at === 'form') {
        assert.match(content(f).data.toString('latin1'), /\/X9 Do/)
        replace(f.objects.get(9000), '/Subtype /Form', '/Subtype /Form /OC 9100 0 R')
      }
      else {
        replace(sheet, /\/Resources ?<</, '/Resources << /Properties << /Own 9100 0 R >>')
        const text = content(f)
        text.data = Buffer.concat([Buffer.from('/OC /Own BDC\n'), text.data, Buffer.from('\nEMC')])
      }
      replace(f.objects.get(f.root), /<</, `<< /OCProperties << /OCGs [9100 0 R] ${settings} >>`)
    }
    const { complete, fontKeys, pageSet } = read(putTogether(f))
    // Otherwise the page was compared by its bytes, and this says nothing about glyph keys.
    if (complete) assert.deepEqual([fontKeys.fontsByBytes, fontKeys.pagesByBytes, fontKeys.fonts > 0], [0, 0, true])
    return pageSet.pages[0]
  }
  for (const base of [made, one('chrome-report-2', 131)]) {
    const plain = page(base, { box: '/MediaBox [0 0 200 200]' })
    for (const box of ['/MediaBox [0 0 100 100] /UserUnit 2', '/MediaBox [0 9 200 209]', '/MediaBox [0 0 200 200] /CropBox [9 9 150 150]', '/MediaBox [0 0 200 200] /CropBox [300 0 400 200]']) assert.notEqual(page(base, { box }).content, plain.content, box)
    for (const box of ['/MediaBox [200 200 0 0]', '/MediaBox [0 0 200 200] /CropBox [-9 -9 300 300]']) assert.deepEqual(page(base, { box }), plain, box)
    const cut = page(base, { box: '/MediaBox [0 0 200 200] /CropBox [-50 -50 150 150]' })
    assert.deepEqual([cut.width, cut.height], [150, 150])
    for (const at of ['text', 'form']) {
      for (const layer of ['', '/Type /OCG']) {
        const shown = page(base, { at, layer, settings: '/D << >>' }).content
        assert.equal(page(base, { at, layer, settings: '/D << /ON [9100 0 R] >>' }).content, shown)
        for (const settings of ['/D << /OFF [9100 0 R] >>', '/D << /BaseState /OFF >>', '/D << /AS [<< /Event /View /Category [/View] /OCGs [9100 0 R] >>] >>']) {
          const other = page(base, { at, layer, settings }).content
          assert.ok(other !== null && other !== shown, `${at} ${layer} ${settings}`)
        }
        for (const settings of ['/D << /AS [<< /Event 9999 0 R /OCGs [9100 0 R] >>] >>', '/D 9999 0 R']) assert.equal(page(base, { at, layer, settings }).content, null, `${at} ${layer} ${settings}`)
      }
    }
  }
})

test('BD-18: other glyph numbers, object numbers, font labels and resource names don\'t change the key', () => {
  const [before] = keys(putTogether(english))
  const f = copyOf(english)
  renumber(f)
  for (const { dict } of [find(f, /\/Type0/), find(f, /\/W \[/), find(f, /\/FontName/)]) assert.match(dict, /AAAAAA\+/)
  for (const object of f.objects.values()) object.dict = object.dict.replace(/AAAAAA\+/g, 'QWERTY+').replace(/(\d+) 0 R/g, (_, number) => `${Number(number) + 500} 0 R`)
  const moved = { root: f.root + 500, objects: new Map([...f.objects].map(([number, object]) => [number + 500, object])) }
  assert.notEqual(keys(putTogether(moved), 'bytes')[0], keys(putTogether(english), 'bytes')[0])
  assert.equal(keys(putTogether(moved))[0], before)
})

test('BD-18: a damaged font falls back, and never throws, hangs or keeps the key of a page that draws what changed', () => {
  const random = seeded(18)
  for (const [base, pattern, key] of [[english, /\/FontFile2/, 'FontFile2'], [simple, /\/FontFile2/, 'FontFile2'], [cff, /\/FontFile3/, 'FontFile3']]) {
    let byBytes = 0
    for (let i = 0; i < 60; i += 1) {
      const f = copyOf(base)
      const { dict } = find(f, pattern)
      const stream = target(f, dict, key)
      if (i % 3 === 0) stream.data = stream.data.subarray(0, Math.floor(random() * stream.data.length))
      else for (let k = 0; k <= i % 4; k += 1) stream.data[Math.floor(random() * Math.min(stream.data.length, i % 2 ? 400 : Infinity))] = Math.floor(random() * 256)
      const { fontKeys, pageSet } = read(putTogether(f))
      byBytes += fontKeys.fontsByBytes > 0
      assert.ok(pageSet.pages[0].content.startsWith('glyphs:sha256:'))
    }
    assert.ok(byBytes > 20, `${byBytes}`)
  }
  // Two damaged fonts of the same size are still different fonts.
  const damaged = [1, 2].map((byte) => {
    const f = copyOf(english)
    program(f).data = Buffer.alloc(3000, byte)
    return read(putTogether(f))
  })
  assert.deepEqual(damaged.map(({ fontKeys }) => fontKeys.fontsByBytes), [1, 1])
  assert.notEqual(damaged[0].pageSet.pages[0].content, damaged[1].pageSet.pages[0].content)
})
