import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import vm from 'node:vm'
import { extractPdf } from '../src/adapters.js'
import { compareBundles, formatBundleReport, openZipBundle } from '../src/bundle.js'
import { makePdf, makeZip } from './document-fixtures.js'

const note = (text, { author = 'Reviewer 1', rect = '0 0 9 9', type = 'Text', more = '' } = {}) => `<< /Type /Annot /Subtype /${type} /Rect [${rect}]${author ? ` /T (${author})` : ''} /Contents (${text}) ${more} >>`
const LINK = '<< /Type /Annot /Subtype /Link /Rect [0 0 5 5] /A << /S /URI /URI (https://example.com/a) >> >>'
const page = (text, ...annots) => ({ text, ...(annots.length && { annots: `[${annots.join(' ')}]` }) })
async function compare(before, after, options) {
  const [x, y] = [before, after].map((pdf) => openZipBundle(makeZip({ 'a.pdf': Array.isArray(pdf) ? makePdf(pdf) : pdf })))
  const report = await compareBundles(x, y, options)
  const details = report.changed[0]?.details
  return { report, details, text: formatBundleReport(report), kinds: details?.pages.map((p) => p.kind) }
}
const notesOf = ({ details }) => details.annotations?.map((n) => [n.kind, n.beforePage, n.afterPage, n.before, n.after])
const line = (text) => new RegExp(`^ {4}${text.replace(/[.()]/g, '\\$&')}$`, 'm')

test('PDF notes: an edited, a new and a removed note give page, author and text', async () => {
  const edit = await compare([page('Plan'), page('Costs', note('Check the sum.'))], [page('Plan'), page('Costs', note('Check the sum again.'))])
  assert.deepEqual(notesOf(edit), [['edited', 2, 2, 'Check the sum.', 'Check the sum again.']])
  assert.deepEqual(edit.kinds, ['annotations'])
  assert.match(edit.text, line('page 2 note (Reviewer 1): Check the sum. -> Check the sum again.'))
  const other = await compare([page('Plan', note('One tree.'), note('Paint the old gate green.'))],
    [page('Plan', note('Paint the old gate blue.'), note('Buy rope.', { type: 'Highlight', author: null }))])
  assert.deepEqual(notesOf(other), [['edited', 1, 1, 'Paint the old gate green.', 'Paint the old gate blue.'], ['removed', 1, null, 'One tree.', null], ['added', null, 1, null, 'Buy rope.']])
  assert.match(other.text, line('page 1 Highlight note added: Buy rope.'))
  const author = await compare([page('Plan', note('Done.'))], [page('Plan', note('Done.', { author: 'Reviewer 2' }))])
  assert.deepEqual(author.details.annotations.map((n) => [n.kind, n.beforeAuthor, n.afterAuthor]), [['edited', 'Reviewer 1', 'Reviewer 2']])
  assert.match(author.text, line('page 1 note (Reviewer 1 -> Reviewer 2): Done.'))
})

test('PDF notes: two edited notes that changed places are paired by their words', async () => {
  const [gate, sum] = ['Paint the old gate green.', 'Check the sum of page nine.']
  const { details, kinds } = await compare([page('Plan', note(gate), note(sum))], [page('Plan', note(`${sum} Now.`), note(gate.replace('green', 'blue')))])
  assert.deepEqual([kinds, details.annotations.map((n) => [n.kind, n.before]).sort()], [['annotations'], [['edited', sum], ['edited', gate]]])
})

test('the explorer shows PDF notes, form fields and Excel columns', async () => {
  const app = readFileSync(new URL('../demo/app.js', import.meta.url), 'utf8')
  const start = app.indexOf('function bundleChanges(details)')
  const show = vm.runInNewContext(`${app.slice(start, app.indexOf('// --- PDF pages tab', start))}\nbundleChanges`, {
    sides: ['before', 'after'], visible: String, unreadPageNotes: () => null, markRanges: String, aspectLabels: {}, plural: (n, word) => `${n} ${word}`,
    h: (_, attributes, ...children) => children.flat(Infinity).filter(Boolean).join(''),
  })
  const real = async (stem, ext) => {
    const [a, b] = ['before', 'after'].map((side) => openZipBundle(makeZip({ [`a.${ext}`]: readFileSync(new URL(`../fixtures/real-world/files/${stem}-${side}.${ext}`, import.meta.url)) })))
    return show((await compareBundles(a, b)).changed[0].details).filter(Boolean).join('')
  }
  assert.equal(await real('rw20-incremental', 'pdf'), 'Page 2 note added: Put in: Reviewer 1: confirm gauge calibration on page 2.')
  assert.equal(await real('rw22-acroform', 'pdf'), 'Page 1 field berthStatus changed: Taken out: Pending → Put in: ClearedPage 1 field cleared changed: Taken out: Off → Put in: Yes')
  assert.equal(show({ textChanges: [], textChangesOmitted: 0, aligned: true, pages: [{ kind: 'edited', beforePage: 1, afterPage: 2, moved: false, ambiguous: false, alsoChanged: ['images', 'links'] }] }).filter(Boolean).join(''),
    'Pages 1 → 2: edited (images and links also changed)')
  assert.equal(await real('rw10-col-insert', 'xlsx'), 'Supplies · column C (Region) insertedSupplies!D3 (was C3) Taken out: 145 → Put in: 160')
})

test('PDF notes: a note that only moves along with its page is no change', async () => {
  const pages = [page('Plan'), page('Costs', note('Check the sum.')), page('Dates')]
  const { details, text } = await compare(pages, [page('Cover'), ...pages])
  assert.deepEqual([details.annotations, details.pages.map((p) => [p.kind, p.afterPage])], [undefined, [['inserted', 1]]])
  assert.doesNotMatch(text, /note/)
  const edit = await compare(pages, [page('Cover'), pages[0], page('Costs', note('Check the total.')), pages[2]])
  assert.deepEqual(notesOf(edit), [['edited', 2, 3, 'Check the sum.', 'Check the total.']])
  assert.match(edit.text, line('page 2 -> 3 note (Reviewer 1): Check the sum. -> Check the total.'))
})

test('PDF notes: anything else that changed on the page is still said', async () => {
  const before = [page('Costs', note('Old.'), LINK)]
  for (const [name, after, kind] of [
    ['only the note', page('Costs', note('New.'), LINK), 'annotations'],
    ['a stamp of the time and a window', page('Costs', note('New.', { more: '/M (D:20260101) /NM (x)' }), LINK, '<< /Type /Annot /Subtype /Popup /Rect [0 0 1 1] >>'), 'annotations'],
    ['another link', page('Costs', note('New.'), LINK.replace('/a)', '/b)')), 'otherContent'],
    ['a note in another place', page('Costs', note('New.', { rect: '5 5 9 9' }), LINK), 'otherContent'],
    ['another part of the page', { ...page('Costs', note('New.'), LINK), box: '5 5 300 300' }, 'otherContent'],
    ['other text', page('Prices', note('New.'), LINK), 'edited'],
  ]) {
    const { details, kinds, text } = await compare(before, [after])
    assert.ok(kinds.includes(kind), `${name}: ${kinds}`)
    assert.equal(details.annotations.length, 1, name)
    assert.equal(/non-text content changed/.test(text), kind === 'otherContent', name)
  }
  // No note changed its text here, so nothing explains the page.
  assert.deepEqual((await compare(before, [page('Costs', note('Old.', { rect: '5 5 9 9' }), LINK)])).kinds, ['otherContent'])
})

test('PDF pages: images and web links that changed beside the text are named, and nothing else is', async () => {
  const image = (data, more = '') => `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceGray ${more} /Length ${data.length} >>\nstream\n${data}\nendstream`
  const web = (...addresses) => addresses.map((address) => `<< /Type /Annot /Subtype /Link /Rect [0 0 5 5] /A << /S /URI /URI (${address}) >> >>`)
  // Both pictures stand in the resources that all pages share, as many programs write them.
  const pdf = (text, { one = 'aaaa', two = 'bbbb', more = '', draw = '/Im1 Do', links = [], first = 20, extra = 'null' } = {}) => makePdf([page(`${text}) Tj ET ${draw} BT /F1 12 Tf (`, ...links), page('Dates')], { objects: {
    2: `<< /Type /Pages /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 ${first} 0 R /Im2 ${first + 1} 0 R /Form 22 0 R /Loop 23 0 R >> >> /Count 2 /Kids [4 0 R 6 0 R] >>`,
    [first]: image(one, more), [first + 1]: image(two), 22: '<< /Type /XObject /Subtype /Form /BBox [0 0 9 9] /Length 7 >>\nstream\n/Im1 Do\nendstream', 23: extra,
  } })
  const inline = (data) => ({ draw: `BI /W 2 /H 2 /BPC 8 /CS /G ID ${data} EI` })
  const [a, b] = ['https://example.com/a', 'https://example.com/b']
  for (const [name, before, after, expected] of [
    ['no other change', {}, {}, undefined],
    ['another picture', {}, { one: 'cccc' }, ['images']],
    ['another picture in a form', { draw: '/Form Do' }, { draw: '/Form Do', one: 'cccc' }, ['images']],
    ['a picture that is gone', {}, { draw: '' }, ['images']],
    ['a picture drawn twice', {}, { draw: '/Im1 Do /Im1 Do' }, ['images']],
    ['another picture inside the page', inline('aaaa'), inline('cccc'), ['images']],
    ['a picture that this page does not draw', {}, { two: 'cccc' }, undefined],
    ['a picture in another place, with another number, name and notes', { more: '/Name /Im1' }, { more: '/Name /X9 /LastModified (D:2026)', first: 30, draw: 'q 2 0 0 2 9 9 cm /Im1 Do Q' }, undefined],
    ['another address', { links: web(a) }, { links: web(b) }, ['links']],
    ['a new link', {}, { links: web(a) }, ['links']],
    ['a link that now goes over two lines', { links: web(a) }, { links: web(a, a) }, undefined],
    ['both', { links: web(a) }, { links: web(a, b), one: 'cccc' }, ['images', 'links']],
  ]) {
    const { details, text } = await compare(pdf('The gate opens at nine.', before), pdf('The gate opens at ten.', after))
    assert.deepEqual(details.pages[0], { kind: 'edited', beforePage: 1, afterPage: 1, moved: false, ambiguous: false, ...(expected && { alsoChanged: expected }) }, name)
    assert.match(text, line(`page 1: edited${expected ? ` (${expected.join(' and ')} also changed)` : ''}`), name)
  }
  // Forms that draw themselves are not followed to the end, so nothing is said about their pictures.
  const loop = { draw: '/Loop Do', extra: '<< /Type /XObject /Subtype /Form /BBox [0 0 9 9] /Length 16 >>\nstream\n/Im1 Do /Loop Do\nendstream' }
  const unsure = await compare(pdf('The gate opens at nine.', loop), pdf('The gate opens at ten.', { ...loop, one: 'cccc' }))
  assert.deepEqual([unsure.kinds, unsure.details.pages[0].alsoChanged], [['edited'], undefined])
  // What a page shows beside its text is for bundle reports only.
  const plain = extractPdf(pdf('Plan'), { scope: 's', bundle: 'b', version: '1', pdfText: 'builtin', fontKeys: 'glyphs', annotations: true })
  assert.deepEqual([plain.pageParts, Object.keys(plain.pageSet.pages[0])], [undefined, ['index', 'content', 'rotation', 'width', 'height', 'text', 'extractor']])
})

test('PDF forms: a value that stands outside of the page is compared too', async () => {
  const form = (value, state = 'Off') => makePdf([page('Form', '20 0 R', '21 0 R')], {
    catalog: '/AcroForm << /Fields [22 0 R 23 0 R] >>',
    objects: {
      20: '<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /Parent 22 0 R >>', 21: `<< /Type /Annot /Subtype /Widget /Rect [9 9 18 18] /Parent 23 0 R /AS /${state} >>`,
      22: `<< /FT /Tx /T (berth) /V (${value}) /Kids [20 0 R] >>`, 23: '<< /FT /Btn /T (group) /Kids [21 0 R] >>',
    },
  })
  const parent = await compare(form('4'), form('7'))
  assert.deepEqual(parent.details.formFields.map((f) => [f.kind, f.name, f.beforePage, f.beforeValue, f.afterValue]), [['changed', 'berth', 1, '4', '7']])
  assert.deepEqual(parent.kinds, [])
  assert.match(parent.text, line('page 1 field berth: 4 -> 7'))
  const box = await compare(form('4'), form('4', 'On'))
  assert.deepEqual([box.kinds, box.details.formFields.map((f) => [f.name, f.beforeState, f.afterState])], [['annotations'], [['group', 'Off', 'On']]])
  assert.match(box.text, line('page 1 field group: Off -> On'))
  assert.equal((await compare(form('4'), form('4'))).report.unchangedCount, 1)
  const cleared = await compare(form('4'), form(''))
  assert.match(cleared.text, line('page 1 field berth: 4 -> (empty)'))
})

test('PDF notes: long and many notes stay within the limits, and their text cannot break the report', async () => {
  const many = (word) => [page('Plan', ...Array.from({ length: 30 }, (_, i) => note(`${word} ${i}`)))]
  const { details, text } = await compare(many('Old'), many('New'), { maxTextChanges: 5 })
  assert.deepEqual([details.annotations.length, details.textChangesOmitted], [5, 25])
  assert.match(text, /25 changes omitted/)
  const long = await compare([page('Plan', note('x'.repeat(5000)))], [page('Plan', note('x'.repeat(4999) + 'y'))])
  assert.ok(long.details.annotations[0].after.length <= 500 && long.details.annotations[0].after.endsWith('y'))
  const odd = await compare([page('Plan')], [page('Plan', note('One\\n# *Two* <b>\\033[1m'))])
  const md = formatBundleReport(odd.report, { format: 'markdown' })
  assert.ok(md.includes('note (Reviewer 1) added: One \\# \\*Two\\* \\<b\\>'), md)
  assert.doesNotMatch(md, /\u001b/)
})

test('normalizeOffsets is off unless asked for, and every stored glyph key stays as it was', () => {
  // The digest is of the keys that version 0.6.0 gave before the option existed.
  const digest = createHash('sha256')
  let count = 0
  let changed = 0
  for (const folder of ['documents', 'subsets']) {
    const files = new URL(`../fixtures/${folder}/files/`, import.meta.url)
    for (const name of readdirSync(files).filter((n) => n.endsWith('.pdf')).sort()) {
      const read = (more) => extractPdf(readFileSync(new URL(name, files)), { scope: 's', bundle: 'file', version: '1', fontKeys: 'glyphs', ...more })
      const [usual, off, on] = [read(), read({ normalizeOffsets: false }), read({ normalizeOffsets: true })]
      assert.deepEqual(off, usual)
      assert.deepEqual(on.fontKeys, { ...usual.fontKeys, normalizeOffsets: true })
      for (const [n, { content }] of usual.pageSet.pages.entries()) {
        digest.update(`${content}\n`)
        count += 1
        if (on.pageSet.pages[n].content !== content) changed += 1
      }
    }
  }
  assert.equal(count, 1105)
  assert.equal(digest.digest('hex'), '19cab366ef48ae4a643b468e1f6b40e92f970c028e359fdd8a964e1462afbbf1')
  assert.ok(changed > 0)
})

test('normalizeOffsets takes true or false only, and leaves byte keys alone', () => {
  const pdf = makePdf([{ text: 'Plan' }])
  const options = { scope: 's', bundle: 'b', version: '1' }
  assert.deepEqual(extractPdf(pdf, { ...options, normalizeOffsets: true }), extractPdf(pdf, options))
  for (const normalizeOffsets of [null, 0, 1, 'true', '', {}, []]) {
    assert.throws(() => extractPdf(pdf, { ...options, normalizeOffsets }), { message: 'invalid options' })
  }
})
