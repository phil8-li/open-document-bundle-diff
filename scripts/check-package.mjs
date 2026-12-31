// Packs the library, installs the tarball in an unrelated project and checks what a user gets:
// the README example, every entry point, strict TypeScript and the JSON Schema.
//   node scripts/check-package.mjs [--offline]      --offline skips TypeScript and Ajv
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dir = mkdtempSync(path.join(os.tmpdir(), 'bundle-diff-consumer-'))
const run = (command, args, cwd = dir) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const write = (name, text) => writeFileSync(path.join(dir, name), text)

const EXPECTED_FILES = [
  'CHANGELOG.md', 'LICENSE', 'README.md', 'adapters.d.ts', 'browser.d.ts', 'browser.js', 'bundle.d.ts',
  'bin/bundle-diff.mjs',
  'demo/shims/buffer.js', 'demo/shims/crypto.js', 'demo/shims/inflate.js', 'demo/shims/zlib.js',
  'demo/app.bundle.js', 'demo/app.js', 'demo/index.html', 'demo/sample.js', 'demo/serve.mjs', 'demo/styles.css',
  'demo/vendor/LICENSE-design-tokens.txt', 'demo/vendor/LICENSE-icons.txt', 'demo/vendor/palette.css', 'demo/vendor/tokens.css',
  'docs/ABOUT.md', 'docs/ARCHITECTURE.md', 'docs/BENCHMARKS.md', 'docs/MIGRATION.md',
  'docs/REQUIREMENTS.md', 'docs/ROADMAP.md', 'docs/TESTING.md',
  'example.mjs', 'index.d.ts', 'index.js', 'manifest.schema.json', 'package.json', 'spill.d.ts',
  ...['before', 'after'].flatMap((side) => ['reading-notes.md', 'release-notes.pdf', 'weather-log.xlsx', 'scanned-map.pdf']
    .map((name) => `examples/${side}/${name}`)),
  'examples/before.zip', 'examples/after.zip',
  'examples/before/garden-plan.txt', 'examples/before/old-checklist.txt', 'examples/after/packing-list.txt', 'examples/after/plans/garden-plan.txt',
  'src/adapters/inflate.js', 'src/adapters/pdf-encodings.js', 'src/adapters/pdf-filters.js', 'src/adapters/pdf-text.js', 'src/adapters/pdftotext.js', 'src/adapters/read.js',
  'src/adapters/xlsx-align.js', 'src/adapters/xlsx-cells.js', 'src/adapters/xlsx-columns.js', 'src/adapters/xlsx-formula.js', 'src/adapters/xml-stream.js',
  'src/bundle.js', 'src/bundle/aspects.js', 'src/bundle/engine.js', 'src/bundle/features.js', 'src/bundle/files.js', 'src/bundle/format.js', 'src/bundle/node.js',
  'src/bundle/notes.js', 'src/bundle/office-rest.js', 'src/bundle/pdf-notes.js', 'src/bundle/rtf.js', 'src/bundle/sentences.js', 'src/bundle/source.js', 'src/bundle/zip.js', 'src/reorganize.js',
  'src/adapters.js', 'src/adapters/common.js', 'src/adapters/ooxml.js', 'src/adapters/pdf-fonts.js', 'src/adapters/pdf-glyphs.js', 'src/adapters/pdf.js', 'src/adapters/xml.js', 'src/adapters/zip.js',
  'src/adjacent.js', 'src/bytes.js', 'src/edited-pages.js', 'src/external.js', 'src/flat.js', 'src/identity.js', 'src/jsonl.js', 'src/partitions.js',
  'src/pdf-pages.js', 'src/spill.js', 'src/text.js', 'src/transitions.js', 'src/validation.js', 'src/version-chain.js',
]

// Test the exact three commands a new reader sees. Validate *before* invoking
// the shell, including the URL that Git redirects to this checkout's snapshot.
function checkQuickStart(readme) {
  const url = 'https://github.com/phil8-li/open-document-bundle-diff.git'
  const block = /^```([^\n]*)\n([\s\S]*?)^```$/m.exec(readme)
  assert.equal(block?.[1], 'sh', 'The first README example must be a shell block')
  const script = block[2]
  assert.equal(script, `git clone ${url}\ncd open-document-bundle-diff\nnode bin/bundle-diff.mjs examples/before examples/after\n`)

  const repo = mkdtempSync(path.join(dir, 'snapshot-'))
  const empty = mkdtempSync(path.join(dir, 'reader-'))
  const files = run('git', ['ls-files', '-co', '--exclude-standard', '-z'], root).split('\0').filter(Boolean)
  for (const file of files) if (existsSync(path.join(root, file))) cpSync(path.join(root, file), path.join(repo, file))
  run('git', ['init', '-q'], repo)
  run('git', ['add', '.'], repo)
  run('git', ['-c', 'user.name=Reader', '-c', 'user.email=reader.invalid', 'commit', '-qm', 'Example'], repo)
  const output = execFileSync('sh', ['-e'], {
    cwd: empty, encoding: 'utf8', input: script,
    env: {
      ...process.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(repo).href}.insteadOf`,
      GIT_CONFIG_VALUE_0: url,
      GIT_ALLOW_PROTOCOL: 'file',
    },
  })
  assert.match(output, /^CHANGED\b[^]*^ADDED\b[^]*^REMOVED\b[^]*^RENAMED\b[^]*^NOT READ\b[^]*scanned-map\.pdf/m)
  console.log('The first README example ran from an empty folder without a network or install.')
}

const SMOKE = `
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { compareAdjacent, compareJsonlStreams, comparePdfPages, compareText } from 'open-document-bundle-diff'
import * as core from 'open-document-bundle-diff'
import * as browser from 'open-document-bundle-diff/browser'
import { compareXlsxCells, createPdftotextExtractor, extractDocument, extractPdf } from 'open-document-bundle-diff/adapters'
import { compareBundles, formatBundleReport, openFileBundle, openFolderBundle, openZipBundle } from 'open-document-bundle-diff/bundle'
import { createTempDirSpill } from 'open-document-bundle-diff/spill'

assert.deepEqual(Object.keys(browser), Object.keys(core))
const samples = new URL('./examples/', import.meta.resolve('open-document-bundle-diff/package.json'))
const folder = await openFolderBundle(new URL('before/', samples))
const summary = await compareBundles(folder, new URL('after/', samples))
assert.equal(summary.schema, 'open-document-bundle-diff/bundle-report@1')
assert.deepEqual(summary.changed.map((file) => file.afterPath), ['reading-notes.md', 'release-notes.pdf', 'weather-log.xlsx'])
assert.equal(summary.changed[0].details.textChanges.length, 1)
assert.equal(summary.changed[1].details.textChanges.length, 1)
assert.equal(summary.changed[2].details.cells.length, 1)
assert.equal(summary.changed[2].details.rows.length, 1)
assert.equal(summary.unread[0].reason, 'scanned')
assert.deepEqual(JSON.parse(formatBundleReport(summary, { format: 'json' })), summary)
assert.throws(() => openZipBundle(new Uint8Array()), { code: 'INVALID_ARCHIVE' })
const book = await compareBundles(await openFileBundle(new URL('before/weather-log.xlsx', samples)), new URL('after/weather-log.xlsx', samples))
assert.deepEqual([book.before.kind, book.changed[0].details.cells.length], ['file', 1])
assert.equal(typeof createPdftotextExtractor(), 'function')
assert.equal(typeof compareXlsxCells, 'function')
const empty = { complete: true, documents: [] }
const proposed = core.proposeBundleReorganization(empty, empty)
assert.deepEqual(core.adjudicateReorganization(proposed, []).unresolved, [])
const before = { scope: 's', bundle: 'b', version: '1', revision: 'r1', parentRevision: null, complete: true, items: [{ id: 'a', label: 'A', content: 'c1' }] }
const after = { ...before, version: '2', revision: 'r2', parentRevision: 'r1', items: [{ id: 'a', label: 'B', content: 'c2' }] }
assert.deepEqual(compareAdjacent(before, after).transitions[0].reasons, ['replaced', 'renamed'])
assert.deepEqual(core.compare(before, after, { includeUnchanged: true }).unchanged, [])
assert.throws(() => compareAdjacent(before, { ...after, parentRevision: 'other' }), /broken revision lineage/)

const jsonl = ({ items, complete, ...header }) => [
  { type: 'header', ...header },
  ...items.map((item) => ({ type: 'item', revision: header.revision, ...item })),
  { type: 'end', revision: header.revision, complete, totalItems: items.length },
].map((row) => JSON.stringify(row) + '\\n')
const split = { ...before, scope: '📄' }
const [header, ...rows] = jsonl(split)
const boundary = header.indexOf('📄') + 1
const chunks = [header.slice(0, boundary), '', header.slice(boundary), ...rows]
const limits = { maxRowBytes: Buffer.byteLength(header) - 1 }
assert.deepEqual(core.importManifestJsonl(chunks, limits), split)
assert.deepEqual(await browser.importManifestJsonlStream(chunks, limits), split)
const result = await compareJsonlStreams(jsonl(before), jsonl(after), { spill: createTempDirSpill({ parentDir: '.' }) })
assert.equal(result.changes.length, 2)
assert.ok(!(await readdir('.')).some((name) => name.includes('spill')))

const pdf = Buffer.from('%PDF-1.4\\n1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj 2 0 obj <</Type/Pages/Count 1/Kids[3 0 R]>> endobj 3 0 obj <</Type/Page/Parent 2 0 R>> endobj trailer <</Root 1 0 R>>')
const { pageSet, outcome, unsupportedContent } = extractDocument(pdf, { scope: 's', bundle: 'f', version: '1' })
assert.deepEqual([outcome, unsupportedContent[0].coverage], ['partial', 'bytes'])
const cut = extractDocument(Buffer.from(pdf.toString().replace('3 0 obj', '3 0 xxx')), { scope: 's', bundle: 'f', version: '2' })
assert.deepEqual([cut.complete, cut.outcome, cut.unsupportedContent.map((u) => u.coverage)], [false, 'unsupported', ['none']])
const elsewhere = extractDocument(Buffer.from(pdf.toString().replace('R>> endobj trailer', 'R/Contents 4 0 R>> endobj 4 0 obj <</F(page.dat)/Length 0>>\\nstream\\n\\nendstream endobj trailer')), { scope: 's', bundle: 'f', version: '3' })
assert.deepEqual([elsewhere.complete, elsewhere.pageSet.pages[0].content, elsewhere.unsupportedContent.some((u) => u.kind === 'externalStream')], [false, null, true])
assert.equal(comparePdfPages(pageSet, { ...pageSet, version: '2' }).complete, true)
const byGlyphs = extractPdf(pdf, { scope: 's', bundle: 'f', version: '2', fontKeys: 'glyphs' })
assert.deepEqual(byGlyphs.fontKeys, { kind: 'glyphs', fonts: 0, fontsByBytes: 0, pagesByBytes: 0 })
assert.equal(comparePdfPages(pageSet, byGlyphs.pageSet).alignment.length, 0)
const everything = extractPdf(pdf, { scope: 's', bundle: 'f', version: '2', fontKeys: 'glyphs', normalizeOffsets: true, decodeFilters: 'all', pageLinks: true, annotations: true })
assert.deepEqual([everything.pageLinks, everything.annotations, everything.formFields, everything.fontKeys.normalizeOffsets], [[], [], [], true])
assert.throws(() => extractPdf(pdf, { scope: 's', bundle: 'f', version: '2', normalizeOffsets: 'yes' }), { message: 'invalid options' })
const [logBefore, logAfter] = await Promise.all(['before', 'after'].map((side) => readFile(new URL(side + '/weather-log.xlsx', samples))))
assert.deepEqual((await compareXlsxCells(logBefore, logAfter, { alignColumns: true })).columns, [])
assert.equal((await compareXlsxCells(logBefore, logAfter)).columns, undefined)
await assert.rejects(compareBundles(folder, folder, { alignColumns: 'yes' }), { message: 'invalid options' })

const report = (version, texts) => ({ document: 'd', version, complete: true, pages: texts.map((text, index) => ({ index, content: text + index, text: text + '\\nPage ' + (index + 1) + ' of ' + texts.length })) })
const texts = ['Opening hours and holidays', 'Buses leave from the gate', 'Lunch is served in the hall', 'Lost items are in the office']
const paired = comparePdfPages(report('1', texts), report('2', ['Cover', ...texts.slice(0, 3), 'Lost items are in the library']), { matchEdited: true })
assert.deepEqual(paired.contentChanges.map((row) => [row.kind, row.afterIndex, row.numberingOnly]), [['inserted', 0, undefined], ['replaced', 1, true], ['replaced', 2, true], ['replaced', 3, true], ['replaced', 4, false]])
const swapped = comparePdfPages(report('1', texts), report('2', [texts[0], texts[2], texts[1], texts[3]]), { matchEdited: true })
assert.deepEqual(swapped.contentChanges.map((row) => [row.beforeIndex, row.afterIndex, row.numberingOnly]), [[1, 2, true], [2, 1, true]])
assert.deepEqual(compareText('Pay 1,240.50 now', 'Pay 1,340.50 now'), { hunks: [{ before: { start: 4, end: 12 }, after: { start: 4, end: 12 } }], aligned: true })
assert.throws(() => compareText('a', null), { message: 'invalid text' })

const require = createRequire(import.meta.url)
assert.equal(require('open-document-bundle-diff/package.json').version, ${JSON.stringify(JSON.parse(readFileSync(path.join(root, 'package.json'))).version)})
await assert.rejects(import('open-document-bundle-diff/src/jsonl.js'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
`

const TYPES = `
import {
  adjudicateCandidates, compare, compareAdjacent, compareAdjacentPartitions, compareJsonlStreams, comparePartitions,
  comparePdfPages, compareText, groupTransitions, importManifestJsonl, importManifestJsonlStream, isPartitionedManifest,
  adjudicateReorganization, proposeBundleReorganization, proposeIdentityCandidates, summarizeVersionChain,
  type ComparePdfPagesOptions, type CompareTextOptions, type Manifest, type PartitionedManifest, type PdfPageDiff, type SpillStorage, type TextDiff, type TextHunk, type VersionChainSummary, type VersionTransition,
} from 'open-document-bundle-diff'
import { compare as browserCompare } from 'open-document-bundle-diff/browser'
import { compareXlsxCells, createPdftotextExtractor, extractDocument, extractPdf, extractXlsx, type UnsupportedCoverage, type UnsupportedKind } from 'open-document-bundle-diff/adapters'
import { compareBundles, formatBundleReport, openFileBundle, openFolderBundle, openZipBundle, type BundleReport, type PdfFieldChange, type PdfNoteChange } from 'open-document-bundle-diff/bundle'
import { createTempDirSpill, removeStaleSpillDirs } from 'open-document-bundle-diff/spill'

const flat: Manifest = { scope: 's', bundle: 'b', version: '1', complete: true, items: [], revision: 'r1', parentRevision: null }
const parts: PartitionedManifest = { scope: 's', bundle: 'b', version: '1', complete: true, partitions: [], revision: 'r1' }
const use = (..._values: unknown[]) => {}

const revision: string = compareAdjacent(flat, flat).transitions[0]!.fromRevision
const coverage = compareAdjacent(parts, parts, { allowCrossPartitionMoves: false }).partitions
use(revision, coverage, compareAdjacentPartitions(parts, parts), browserCompare(flat, flat))
// @ts-expect-error flat manifests take no options
compareAdjacent(flat, flat, {})
// @ts-expect-error both sides must have the same shape
compareAdjacent(flat, parts)

const groups = groupTransitions(compare(flat, flat))
// @ts-expect-error a bare diff carries no revisions
use(groups[0]!.fromRevision)
const endpoints: VersionTransition<'endpoint'>[] = groupTransitions(comparePartitions(parts, parts), { before: parts, after: parts })
const nullable: string | null = endpoints[0]!.toRevision
use(nullable)
const changed: boolean | null = groups[0]!.contentChanged
use(changed)

const spill: SpillStorage = createTempDirSpill({ maxBytes: 1 })
const collected = await compareJsonlStreams(['x'], ['y'], { spill, maxItems: 5 })
use(collected.changes, removeStaleSpillDirs({ olderThanMs: 1 }))
const grouped = await compareJsonlStreams(['x'], ['y'], { output: 'transitions', adjacent: true })
use(grouped.transitions[0]!.before)
const streamed = await compareJsonlStreams(['x'], ['y'], { onRow: (row) => use(row.kind) })
// @ts-expect-error rows go to onRow instead of the result
use(streamed.changes)
// @ts-expect-error a bare string is not a stream
use(compareJsonlStreams('x', ['y']), importManifestJsonlStream('x'))

use(compare(flat, flat, { includeUnchanged: true }).unchanged?.[0]?.id)
use(comparePartitions(parts, parts, { includeUnchanged: true }).unchanged?.[0]?.partition)
const empty = { complete: true, documents: [] }
use(adjudicateReorganization(proposeBundleReorganization(empty, empty), []).accepted)
const bytes = new Uint8Array()
const folder = await openFolderBundle('before')
const zip = openZipBundle(bytes, { name: 'sample.zip' })
use((await openFileBundle('before.xlsx', { limits: { maxFileBytes: 1 } })).kind === 'file')
const bundle: BundleReport = await compareBundles(folder, zip, { includeUnchanged: true, pdfText: async () => ['Page'] })
const renameChanged: boolean | null = bundle.renamed[0]?.contentChanged ?? null
use(renameChanged, folder.rootDirectories?.[0], zip.rootDirectories?.[0], bundle.before.root, bundle.unread[0]?.unreadPages)
use(bundle.unchanged?.[0]?.sameBytes, formatBundleReport(bundle, { format: 'markdown' }))
use((await compareXlsxCells(bytes, bytes, { maxChanges: 10 })).cells[0]?.afterValue)
use((await compareXlsxCells(bytes, bytes, { alignColumns: true })).columns[0]?.afterCol)
const [file] = (await compareBundles(await openFileBundle('before.pdf'), 'after.pdf', { alignColumns: false })).changed
const noted: PdfNoteChange | undefined = file?.details.annotations?.[0]
const field: PdfFieldChange | undefined = file?.details.formFields?.[0]
use(noted?.afterPage, field?.beforeState, file?.details.columns?.[0]?.header, file?.details.pages?.some((page) => page.kind === 'annotations' || page.alsoChanged?.includes('images')))
// @ts-expect-error not a yes or no
use(compareBundles('a', 'b', { alignColumns: 'yes' }))
// @ts-expect-error choose a supported output format
formatBundleReport(bundle, { format: 'html' })
const options = { scope: 's', bundle: 'b', version: '1' }
use(extractPdf(bytes, { ...options, pdfText: createPdftotextExtractor() }).textStatus?.pages)
use(extractDocument(bytes, { ...options, pdfText: 'builtin' }))
// @ts-expect-error an asynchronous extractor is only supported by compareBundles
extractPdf(bytes, { ...options, pdfText: async () => ['Page'] })
const pages = extractPdf(new Uint8Array(), options).pageSet
const elsewhere: UnsupportedKind = 'externalStream'
const kinds: UnsupportedKind[] = [elsewhere, ...extractDocument(new Uint8Array(), options).unsupportedContent.map((u) => u.kind)]
const unread = (coverage: UnsupportedCoverage) => coverage === 'none'
const outcome: 'full' | 'partial' | 'unsupported' = extractXlsx(new Uint8Array(), options).outcome
use(outcome, extractPdf(new Uint8Array(), options).unsupportedContent.some((u) => unread(u.coverage)))
// @ts-expect-error every entry has an outcome of its own
use(extractPdf(new Uint8Array(), options).unsupportedContent[0]!.outcome)
use(comparePdfPages(pages, pages).layoutChanges, kinds, compare(extractXlsx(new Uint8Array(), options), flat))
const byWords: ComparePdfPagesOptions = { matchEdited: true, matchMovedEdited: true }
const diff: PdfPageDiff = comparePdfPages(pages, pages, byWords)
for (const change of diff.contentChanges) {
  if (change.kind === 'replaced' && change.basis === 'similarText') use(change.similarity.toFixed(2), change.numberingOnly === true, change.ambiguous, change.afterIndex + 1)
  // @ts-expect-error only pairs by words have a similarity
  if (change.kind === 'replaced' && change.basis === 'samePosition') use(change.similarity)
}
// @ts-expect-error unknown option
comparePdfPages(pages, pages, { matchEdit: true })
// @ts-expect-error not a yes or no
comparePdfPages(pages, pages, { matchEdited: 'yes' })
const limit: CompareTextOptions = { maxEdits: 10 }
const text: TextDiff = compareText('a', 'b', limit)
const hunk: TextHunk | undefined = text.hunks[0]
const place: number | undefined = hunk?.before.start
use(place, text.aligned === false, compareText('a', 'b').hunks.length)
// @ts-expect-error two texts are needed
compareText('a')
// @ts-expect-error null is not a text
compareText('a', null)
use(extractPdf(new Uint8Array(), { ...options, fontKeys: 'glyphs' }).fontKeys?.fontsByBytes)
const read = extractPdf(new Uint8Array(), { ...options, fontKeys: 'glyphs', normalizeOffsets: true, decodeFilters: 'all', pageLinks: true, annotations: true })
use(read.pageLinks?.[0]?.targetPage, read.annotations?.[0]?.contents, read.formFields?.[0]?.value, read.fontKeys?.normalizeOffsets)
// @ts-expect-error not a yes or no
extractPdf(new Uint8Array(), { ...options, normalizeOffsets: 'yes' })
// @ts-expect-error unknown filters
extractPdf(new Uint8Array(), { ...options, decodeFilters: 'some' })
// @ts-expect-error only for PDF files
extractXlsx(new Uint8Array(), { ...options, normalizeOffsets: true })
// @ts-expect-error unknown kind of key
extractPdf(new Uint8Array(), { ...options, fontKeys: 'outlines' })
// @ts-expect-error only for PDF files
extractXlsx(new Uint8Array(), { ...options, fontKeys: 'glyphs' })
// @ts-expect-error unknown limit
extractPdf(new Uint8Array(), { ...options, limits: { maxPage: 1 } })

const proposal = proposeIdentityCandidates(flat, flat, { ids: 'local' })
use(adjudicateCandidates(proposal, [{ candidateId: 'x', decision: 'accept', decidedBy: 'Dana' }]).accepted)
// @ts-expect-error a decision needs a person
adjudicateCandidates(proposal, [{ candidateId: 'x', decision: 'accept' }])

const imported = importManifestJsonl('')
const summary: VersionChainSummary = summarizeVersionChain([flat, imported])
use(summary, isPartitionedManifest(imported), comparePartitions(parts, importManifestJsonl('', { partitioned: true })))
// @ts-expect-error complete is required
const incomplete: PartitionedManifest = { scope: 's', bundle: 'b', version: '1', partitions: [] }
use(incomplete)
`

const SCHEMA = `
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import Ajv2020 from 'ajv/dist/2020.js'
import { importManifestJsonl } from 'open-document-bundle-diff'

const require = createRequire(import.meta.url)
const schema = JSON.parse(readFileSync(require.resolve('open-document-bundle-diff/manifest.schema.json'), 'utf8'))
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema)
const flat = [
  { type: 'header', scope: 's', bundle: 'b', version: '1', revision: 'r1', parentRevision: null, expectedPages: 1 },
  { type: 'page', revision: 'r1', pageIndex: 0, itemCount: 1, complete: true },
  { type: 'item', revision: 'r1', pageIndex: 0, id: 'a', label: 'A', content: 'c' },
  { type: 'end', revision: 'r1', complete: true, totalPages: 1, totalItems: 1 },
]
const partitioned = [
  { type: 'header', scope: 's', bundle: 'b', version: '1', revision: 'r1', parentRevision: null, partitioned: true },
  { type: 'partition', revision: 'r1', id: 'p', complete: true, sealed: true },
  { type: 'item', revision: 'r1', partition: 'p', id: 'a', label: 'A', content: 'c' },
  { type: 'end', revision: 'r1', complete: true, totalItems: 1 },
]
for (const rows of [flat, partitioned]) {
  for (const row of rows) assert.equal(validate(row), true)
  assert.equal(validate(importManifestJsonl(rows.map((row) => JSON.stringify(row)).join('\\n'))), true)
}
const manifest = importManifestJsonl(flat.map((row) => JSON.stringify(row)).join('\\n'))
for (const bad of [
  { scope: 's', bundle: 'b', version: '1', partitions: [] },
  { type: 'page', revision: 'r1', pageIndex: 0, complete: true },
  { type: 'end', revision: 'r1', complete: true },
  { ...manifest, extraKey: 1 },
]) assert.equal(validate(bad), false)
`

try {
  checkQuickStart(readFileSync(path.join(root, 'README.md'), 'utf8'))
  const [packed] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', dir], root))
  assert.deepEqual(packed.files.map((file) => file.path).sort(), [...EXPECTED_FILES].sort())
  console.log(`Packed ${packed.files.length} files, ${packed.size} bytes (${packed.unpackedSize} unpacked).`)

  write('package.json', JSON.stringify({ name: 'consumer', private: true, type: 'module' }))
  run('npm', ['install', '--offline', '--no-audit', '--no-fund', `./${packed.filename}`])
  const installed = path.join(dir, 'node_modules/open-document-bundle-diff')
  assert.deepEqual(readdirSync(path.join(dir, 'node_modules')).filter((name) => !name.startsWith('.')), ['open-document-bundle-diff'])

  let links = 0
  for (const document of EXPECTED_FILES.filter((file) => file.endsWith('.md'))) {
    const text = readFileSync(path.join(installed, document), 'utf8')
    for (const [, target] of text.matchAll(/\]\(((?!https?:|#)[^)\s]+)\)/g)) {
      assert.ok(existsSync(path.join(installed, path.dirname(document), target.split('#')[0])), `${document}: ${target}`)
      links += 1
    }
  }
  console.log(`Every relative link works in the installed package (${links} links).`)

  const examples = [...readFileSync(path.join(installed, 'README.md'), 'utf8').matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.ok(examples.length > 0)
  examples.forEach((code, i) => {
    write(`readme-${i}.mjs`, code)
    write(`readme-${i}.ts`, code)
    run('node', [`readme-${i}.mjs`])
  })
  write('smoke.mjs', SMOKE)
  run('node', ['smoke.mjs'])
  run('node', [path.join(installed, 'example.mjs')])
  const samples = path.join(installed, 'examples')
  const cli = run('npx', ['--offline', '--no-install', 'bundle-diff', path.join(samples, 'before'), path.join(samples, 'after'), '--format', 'json'])
  const report = JSON.parse(cli)
  assert.deepEqual([report.changed.length, report.added.length, report.removed.length, report.renamed.length, report.unread.length], [3, 1, 1, 1, 1])
  console.log('The installed bundle-diff command reported all five categories.')
  console.log(`${examples.length} README examples, every entry point and example.mjs ran.`)

  if (process.argv.includes('--offline')) {
    console.log('Skipped TypeScript and Ajv (--offline).')
  } else {
    run('npm', ['install', '--no-save', '--no-audit', '--no-fund', 'typescript@5.8.3', '@types/node@22.15.3', 'ajv@8.20.0'])
    const compilerOptions = {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, exactOptionalPropertyTypes: true,
      noEmit: true, skipLibCheck: false, types: ['node'],
    }
    write('check.ts', TYPES)
    write('tsconfig.json', JSON.stringify({
      compilerOptions: { ...compilerOptions, noUncheckedIndexedAccess: true }, include: ['check.ts'],
    }))
    run('npx', ['tsc', '--project', '.'])
    // README examples are JavaScript, so their own helper functions have no parameter types.
    write('tsconfig.readme.json', JSON.stringify({
      compilerOptions: { ...compilerOptions, noImplicitAny: false }, include: ['readme-*.ts'],
    }))
    run('npx', ['tsc', '--project', 'tsconfig.readme.json'])
    console.log('Strict TypeScript passed (NodeNext, exactOptionalPropertyTypes), and README examples type-check.')
    write('schema.mjs', SCHEMA)
    run('node', ['schema.mjs'])
    console.log('JSON Schema passed in strict Ajv 8 (Draft 2020-12).')
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
