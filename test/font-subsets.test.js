import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { comparePdfPages } from '../index.js'
import { extractDocument, extractPdf } from '../src/adapters.js'
import { charstring, copyOf, editTables, find, findAll, keepPages, makeCff, pageNumbers, putTogether, readOutlines, seeded, takeApart, target, writeOutlines } from './font-files.js'

const file = (name) => readFileSync(new URL(`../fixtures/subsets/files/${name}.pdf`, import.meta.url))
const document = (name) => readFileSync(new URL(`../fixtures/documents/files/${name}.pdf`, import.meta.url))
const read = (bytes, fontKeys = 'glyphs', version = '1') => extractPdf(bytes, { scope: 's', bundle: 'b', version, fontKeys })
const keys = (bytes, fontKeys) => read(bytes, fontKeys).pageSet.pages.map((page) => page.content)
const kept = (before, after, fontKeys) => comparePdfPages(read(before, fontKeys).pageSet, read(after, fontKeys, '2').pageSet).alignment.length

test('BD-18: a new character in a font subset changes only the page that draws it, for each exporter', () => {
  for (const [name, count] of [['chrome-report', 200], ['chrome-chinese', 40], ['quartz-report', 200], ['pdfkit-report', 40], ['pdfkit-chinese', 40]]) {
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
const replace = (object, from, to) => {
  const next = object.dict.replace(from, to)
  assert.notEqual(next, object.dict, `${from}`)
  object.dict = next
}
const swapText = (object, from, to) => {
  const text = object.data.toString('latin1')
  const next = text.replace(from, to)
  assert.notEqual(next, text, `${from}`)
  object.data = Buffer.from(next, 'latin1')
}
const content = (f) => target(f, f.objects.get(pageNumbers(f)[0]).dict, 'Contents')
const flip = (tag, at) => (f) => editTables(biggest(f), (tables) => { tables.get(tag)[at] ^= 1 })
const outlines = (change) => (f) => editTables(biggest(f), (tables) => {
  const list = readOutlines(tables)
  change(list, tables)
  writeOutlines(tables, list)
})
const isComposite = (outline) => outline.length > 0 && outline.readInt16BE(0) < 0
const isSimple = (outline) => outline.length > 0 && outline.readInt16BE(0) > 0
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

  // One page with a CFF font that is made here, because no exporter in the fixtures uses subroutines.
  const box = [100, 'vlineto', 100, 'hlineto', -100, 'vlineto', 'return']
  const usual = { local: [charstring(...box)], shared: [charstring(0, 'hmoveto', 'return')], glyph: [50, 0, 'rmoveto', -107, 'callsubr', -107, 'callgsubr', 'endchar'], matrix: null }
  const made = (settings = {}, { text = '<00050007>', extra = [], hint } = {}) => {
    const { local, shared, glyph, matrix } = { ...usual, ...settings }
    return putTogether({
      root: 1,
      objects: new Map(Object.entries({
        1: { dict: '<< /Type /Catalog /Pages 2 0 R >>', data: null },
        2: { dict: '<< /Type /Pages /Count 1 /Kids [3 0 R] >>', data: null },
        3: { dict: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', data: null },
        4: { dict: '<< >>', data: Buffer.from(`BT /F1 40 Tf 20 60 Td ${text} Tj ET`) },
        5: { dict: '<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Made /Encoding /Identity-H /DescendantFonts [6 0 R] >>', data: null },
        6: { dict: '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /ABCDEF+Made /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /FontDescriptor 7 0 R >>', data: null },
        7: { dict: '<< /Type /FontDescriptor /FontName /ABCDEF+Made /Flags 4 /FontBBox [0 0 500 500] /ItalicAngle 0 /Ascent 500 /Descent 0 /CapHeight 500 /StemV 60 /FontFile3 8 0 R >>', data: null },
        8: { dict: '<< /Subtype /CIDFontType0C >>', data: makeCff([[5, charstring(...glyph)], [7, charstring(10, 'hmoveto', 90, 'hlineto', 200, 'vlineto', 'endchar')], ...extra], { local, shared, matrix, hint }) },
      }).map(([number, object]) => [Number(number), object])),
    })
  }
  const [key] = keys(made())
  assert.deepEqual(read(made()).fontKeys, { kind: 'glyphs', fonts: 1, fontsByBytes: 0, pagesByBytes: 0 })
  // The same drawing without subroutines, and one more character that is not drawn.
  assert.equal(keys(made({ local: [], shared: [], glyph: [50, 0, 'rmoveto', 100, 'vlineto', 100, 'hlineto', -100, 'vlineto', 0, 'hmoveto', 'endchar'] }))[0], key)
  assert.equal(keys(made({}, { extra: [[9, charstring(3, 'hmoveto', 4, 'hlineto', 5, 'vlineto', 'endchar')]] }))[0], key)
  for (const [name, other] of Object.entries({
    'a subroutine of the font': made({ local: [charstring(101, ...box.slice(1))] }),
    'a subroutine of all fonts': made({ shared: [charstring(1, 'hmoveto', 'return')] }),
    'a glyph': made({ glyph: [51, ...usual.glyph.slice(1)] }),
    'the font matrix': made({ matrix: ['0.002', '0', '0', '0.001', '0', '0'] }),
    'a hint': made({}, { hint: 61 }),
    'a character that the font does not have': made({}, { text: '<00050008>' }),
    'other characters': made({}, { text: '<00070005>' }),
  })) assert.notEqual(keys(other)[0], key, name)
  // A subroutine that calls itself, one that is missing, and one without an end.
  for (const local of [[charstring(-107, 'callsubr', 'return')], [], [charstring(5, 'hlineto')]]) {
    const { fontKeys } = read(made({ local }))
    assert.equal(fontKeys.fontsByBytes, 1)
  }
})

test('BD-18: text in forms, patterns, annotations and Type 3 glyphs counts, and a font from outside makes a page fall back', () => {
  const change = (f, { inside = 'BT /F9 20 Tf <0028> Tj ET', at = 'form', looks = '' } = {}) => {
    const [name] = /\/F\d+/.exec(f.objects.get(pageNumbers(f)[0]).dict)
    const font = new RegExp(`${name} (\\d+) 0 R`).exec(f.objects.get(pageNumbers(f)[0]).dict)[1]
    const page = f.objects.get(pageNumbers(f)[0])
    const resources = `/Resources << /Font << /F9 ${font} 0 R >> ${looks} >>`
    f.objects.set(9000, { dict: `<< /Type /XObject /Subtype /Form /BBox [0 0 90 90] ${resources} >>`, data: Buffer.from(inside) })
    f.objects.set(9001, { dict: `<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /XStep 90 /YStep 90 /BBox [0 0 90 90] ${resources} >>`, data: Buffer.from(inside) })
    f.objects.set(9002, { dict: '<< /Type /Annot /Subtype /Stamp /Rect [10 10 99 99] /AP << /N 9000 0 R >> >>', data: null })
    f.objects.set(9003, { dict: `<< /Type /ExtGState /Font [${font} 0 R 12] >>`, data: null })
    f.objects.set(9004, { dict: '<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 9000 0 R >> >>', data: null })
    f.objects.set(9005, { dict: `<< /Type /Font /Subtype /Type3 /FontMatrix [.01 0 0 .01 0 0] /FontBBox [0 0 90 90] /FirstChar 65 /LastChar 65 /Widths [90] /Encoding << /Differences [65 /a] >> /CharProcs << /a 9006 0 R >> ${resources} >>`, data: null })
    f.objects.set(9006, { dict: '<< >>', data: Buffer.from(`90 0 d0 ${inside}`) })
    if (at === 'annotation') page.dict = page.dict.replace(/\/Annots ?\[[^\]]*\]/, '').replace(/>>$/, '/Annots [9002 0 R] >>')
    replace(page, /\/Font ?<</, `/XObject << /X9 9000 0 R >> /Pattern << /P9 9001 0 R >> /Font << /T9 9005 0 R `)
    page.dict = page.dict.replace(/\/ExtGState ?<</, '/ExtGState << /G9 9003 0 R /M9 9004 0 R ')
    const added = { form: '/X9 Do', pattern: '/Pattern cs /P9 scn 0 0 99 99 re f', mask: 'q /M9 gs 0 0 99 99 re f Q', glyph: 'BT /T9 12 Tf (A) Tj ET', state: '/G9 gs BT <0028> Tj ET', annotation: '' }[at]
    const stream = content(f)
    stream.data = Buffer.concat([stream.data, Buffer.from(`\n${added}`)])
    return putTogether(f)
  }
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
  assert.equal(read(change(copyOf(english), { at: 'state' })).fontKeys.pagesByBytes, 1)
})

test('BD-18: other glyph numbers, object numbers, font labels and resource names don\'t change the key', () => {
  const [before] = keys(putTogether(english))
  const f = copyOf(english)
  // Glyphs 40 to 90 in the opposite order, in the font, in the page and in every list that names them.
  const turn = (id) => (id >= 40 && id <= 90 ? 130 - id : id)
  const inHex = (text) => text.replace(/<([0-9A-F]+)>/gi, (_, hex) => `<${hex.replace(/..../g, (code) => turn(parseInt(code, 16)).toString(16).padStart(4, '0'))}>`)
  outlines((list, tables) => {
    const old = list.slice()
    const metrics = Buffer.from(tables.get('hmtx'))
    assert.ok(tables.get('hhea').readUInt16BE(34) > 90)
    old.forEach((outline, i) => {
      list[turn(i)] = outline
      metrics.copy(tables.get('hmtx'), 4 * turn(i), 4 * i, 4 * i + 4)
    })
    for (const outline of list.filter(isComposite)) {
      let at = 10
      for (let flags = 0x20; flags & 0x20;) {
        flags = outline.readUInt16BE(at)
        outline.writeUInt16BE(turn(outline.readUInt16BE(at + 2)), at + 2)
        at += flags & 1 ? 8 : 6
      }
    }
  })(f)
  content(f).data = Buffer.from(inHex(content(f).data.toString('latin1')).replace(/\/F4 /g, '/Other '))
  replace(f.objects.get(pageNumbers(f)[0]), '/F4 ', '/Other ')
  const widths = new Map()
  const list = find(f, /\/W \[/)
  const text = /\/W \[(.*)\]\s*\/DW/.exec(list.dict)[1]
  for (const [, first, inner, last, width] of text.matchAll(/(\d+) (?:\[([^\]]*)\]|(\d+) (\d+))/g)) {
    if (inner !== undefined) inner.split(' ').forEach((value, i) => widths.set(Number(first) + i, value))
    else for (let cid = Number(first); cid <= Number(last); cid += 1) widths.set(cid, width)
  }
  replace(list, /\/W \[.*\]\s*\/DW/, `/W [${[...widths].map(([cid, width]) => [turn(cid), width]).sort(([a], [b]) => a - b).map(([cid, width]) => `${cid} [${width}]`).join(' ')}] /DW`)
  const map = target(f, find(f, /\/ToUnicode/).dict, 'ToUnicode')
  const pairs = []
  for (const [, first, second, third] of map.data.toString('latin1').matchAll(/^<(....)> <(....+?)>(?: <(....)>)?$/gm)) {
    if (first === '0000' && second.toUpperCase() === 'FFFF') continue
    if (third === undefined) pairs.push([parseInt(first, 16), second])
    else for (let code = parseInt(first, 16); code <= parseInt(second, 16); code += 1) pairs.push([code, (parseInt(third, 16) + code - parseInt(first, 16)).toString(16).padStart(4, '0')])
  }
  const four = (value) => value.toString(16).padStart(4, '0')
  map.data = Buffer.from(`begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange ${pairs.length} beginbfchar ${pairs.map(([code, to]) => `<${four(turn(code))}> <${to}>`).join('\n')} endbfchar endcmap`)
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
