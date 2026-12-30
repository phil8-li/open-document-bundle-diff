// Frozen, independent BD-19 bundle acceptance oracle for open-document-bundle-diff.
// Verifies folder/ZIP bundle comparison, unread handling, and ZIP archive hardening.
//
// Generates 100 deterministic synthetic document pairs (25 text/md/json/csv, 25 DOCX, 25 XLSX, 25 PDF)
// plus 20 unread/damaged/scanned cases, 16 ZIP security attack fixtures, and 4 bundle add/remove controls.
// All ground truth is derived strictly from the generator's injected mutations, never from an implementation.
//
// Usage:
//   node test/acceptance-bundle-oracle.js --verify          Verify frozen files and a regenerated corpus
//   node test/acceptance-bundle-oracle.js --write-frozen    Write fixtures/bundle-eval/{expected,fingerprints,FROZEN}.json
//   node test/acceptance-bundle-oracle.js --oracle-check    Run scorer against perfect/empty/noisy controls
//   node test/acceptance-bundle-oracle.js [--out file.json] Run compareBundles on folders AND ZIPs
import { fingerprint, fingerprintPair } from './container-fingerprint.js'
import { sentences } from './expected-sentences.js'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import {
  VOCAB,
  buildDocxBuffer,
  buildSubsetFontPdf,
  buildXlsxBuffer,
  buildXrefPdf,
  createRng,
  docxFiles,
  makeEncryptedOffice,
  makePdf,
  makeRawZip,
  sha256,
  wPara,
  xlsxFiles,
} from './oracle-helpers.js'

export const ORACLE_SEED = 20261229
export const ORACLE_VERSION = 2
export const TARGETS = {
  minRecall: 0.95,
  minPrecision: 0.95,
  maxFalseRemovals: 0,
  minUnreadRecall: 1.0,
  minSecurityRejection: 1.0,
}

const DEFAULT_FROZEN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/bundle-eval')

const nCell = (v) => ({ t: 'n', v })
const sCell = (v) => ({ t: 's', v })
const iCell = (v) => ({ t: 'inlineStr', v })
const bCell = (v) => ({ t: 'b', v })
const eCell = (v) => ({ t: 'e', v })
const fCell = (f, v, vt) => ({ t: 'f', f, v, ...(vt ? { vt } : {}) })

function makePair(spec, includeBytes) {
  const beforeBuf = Buffer.isBuffer(spec.beforeBytes) ? spec.beforeBytes : Buffer.from(spec.beforeBytes, 'utf8')
  const afterBuf = Buffer.isBuffer(spec.afterBytes) ? spec.afterBytes : Buffer.from(spec.afterBytes, 'utf8')
  const entry = {
    id: spec.id,
    category: spec.category,
    subkind: spec.subkind,
    format: spec.format,
    description: spec.description,
    beforePath: spec.beforePath,
    afterPath: spec.afterPath,
    expectedStatus: spec.expectedStatus,
    changed: spec.changed,
    renamed: spec.renamed,
    edits: spec.edits ?? [],
    additions: spec.additions ?? [],
    removals: spec.removals ?? [],
    mustContainTokens: spec.mustContainTokens ?? [],
    ...(spec.meta ? { meta: spec.meta } : {}),
    beforeByteLength: beforeBuf.length,
    afterByteLength: afterBuf.length,
    beforeSha256: sha256(beforeBuf),
    afterSha256: sha256(afterBuf),
  }
  if (includeBytes) {
    entry.beforeBytes = beforeBuf
    entry.afterBytes = afterBuf
  }
  return entry
}

// ---------------------------------------------------------------------------
// 1. Plain text / Markdown / JSON / CSV (25 pairs)
// ---------------------------------------------------------------------------
function buildTextPairs(includeBytes) {
  const pairs = []
  const add = (s) => pairs.push(makePair({ category: 'text', ...s }, includeBytes))

  // 5 single-word edits
  const wordCases = [
    ['text-01', 'txt', 'notes/reading-01.txt', 'The morning ferry reached Harbor Point ahead of schedule.\nCalm water reflected the stone lantern along the pier.\n', 'ahead', 'behind', 'Single word edit in travel reading note'],
    ['text-02', 'md', 'weather/log-02.md', '# Cedar Ridge Log\n\nMorning sky remained clear with a gentle breeze from the east.\n', 'clear', 'overcast', 'Single word edit in weather markdown log'],
    ['text-03', 'txt', 'garden/herb-03.txt', 'Transplanted six rosemary cuttings into terracotta pots on the south bench.\n', 'rosemary', 'lavender', 'Single word edit in gardening log'],
    ['text-04', 'md', 'releases/v1-04.md', '## Release 1.4.0\n\n- Improved parser throughput for catalog exports.\n- Fixed trailing newline handling.\n', 'Improved', 'Doubled', 'Single word edit in release notes markdown'],
    ['text-05', 'json', 'catalog/item-05.json', JSON.stringify({ code: 'BK-104', title: 'Coastal Tides', shelf: 'B2', status: 'available' }, null, 2) + '\n', 'available', 'checked-out', 'Single string value edit in JSON catalog entry'],
  ]
  for (const [id, format, relPath, before, from, to, description] of wordCases) {
    add({
      id, subkind: 'single-word-edit', format, description,
      beforePath: relPath, afterPath: relPath,
      expectedStatus: 'changed', changed: true, renamed: false,
      edits: [{ kind: 'replace', location: 'body', before: from, after: to }],
      mustContainTokens: [from, to],
      beforeBytes: before, afterBytes: before.replace(from, to),
    })
  }

  // 4 sentence insertions/deletions
  add({
    id: 'text-06', subkind: 'sentence-insert', format: 'txt',
    description: 'Sentence inserted into travel itinerary',
    beforePath: 'travel/day-06.txt', afterPath: 'travel/day-06.txt',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: 'Board the regional train at platform four. Arrive in Kanazawa before noon.\n',
    afterBytes: 'Board the regional train at platform four. Pack a folding umbrella for the afternoon walk. Arrive in Kanazawa before noon.\n',
    edits: [{ kind: 'insert', location: 'sentence:2', before: null, after: 'Pack a folding umbrella for the afternoon walk.' }],
    additions: ['Pack a folding umbrella for the afternoon walk.'],
    mustContainTokens: ['umbrella'],
  })
  add({
    id: 'text-07', subkind: 'sentence-delete', format: 'md',
    description: 'Sentence deleted from reading notes',
    beforePath: 'notes/book-07.md', afterPath: 'notes/book-07.md',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: '# Northern Railways\n\nChapter three covers winter track inspection. Appendix two lists retired steam locomotives. The final map shows coastal branch lines.\n',
    afterBytes: '# Northern Railways\n\nChapter three covers winter track inspection. The final map shows coastal branch lines.\n',
    edits: [{ kind: 'delete', location: 'sentence:2', before: 'Appendix two lists retired steam locomotives.', after: null }],
    removals: ['Appendix two lists retired steam locomotives.'],
    mustContainTokens: ['locomotives'],
  })
  add({
    id: 'text-08', subkind: 'sentence-insert-delete', format: 'md',
    description: 'Sentence inserted and another deleted in gardening log',
    beforePath: 'garden/spring-08.md', afterPath: 'garden/spring-08.md',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: 'Sowed radish seeds along the eastern border. Mulched the strawberry bed with dry straw. Checked drip tubing for leaks.\n',
    afterBytes: 'Sowed radish seeds along the eastern border. Checked drip tubing for leaks. Recorded germination after five days.\n',
    edits: [
      { kind: 'delete', location: 'sentence:2', before: 'Mulched the strawberry bed with dry straw.', after: null },
      { kind: 'insert', location: 'sentence:3', before: null, after: 'Recorded germination after five days.' },
    ],
    additions: ['Recorded germination after five days.'],
    removals: ['Mulched the strawberry bed with dry straw.'],
    mustContainTokens: ['strawberry', 'germination'],
  })
  add({
    id: 'text-09', subkind: 'multi-sentence-delete', format: 'txt',
    description: 'Two sentences removed from weather bulletin',
    beforePath: 'weather/bulletin-09.txt', afterPath: 'weather/bulletin-09.txt',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: 'Barometric pressure held steady at 1018 hPa. Light fog lingered near Pine Valley. Visibility dipped to 400 meters. Afternoon sun cleared the basin.\n',
    afterBytes: 'Barometric pressure held steady at 1018 hPa. Afternoon sun cleared the basin.\n',
    edits: [{ kind: 'delete', location: 'sentence:2-3', before: 'Light fog lingered near Pine Valley. Visibility dipped to 400 meters.', after: null }],
    removals: ['Light fog lingered near Pine Valley.', 'Visibility dipped to 400 meters.'],
    mustContainTokens: ['lingered', '400'],
  })

  // 4 multi-paragraph edits
  add({
    id: 'text-10', subkind: 'multi-paragraph-edit', format: 'md',
    description: 'Multi-paragraph update in trip guide',
    beforePath: 'travel/lisbon-10.md', afterPath: 'travel/lisbon-10.md',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: [
      '# Lisbon Weekend', '', '## Morning',
      'Walk uphill through the tiled tramway streets and stop at a quiet viewpoint.', '',
      '## Afternoon',
      'Visit the maritime bookshop near the riverfront before taking the yellow ferry.', '',
      '## Evening',
      'Return along the promenade while the harbor breeze cools down.', '',
    ].join('\n'),
    afterBytes: [
      '# Lisbon Weekend', '', '## Morning',
      'Walk uphill through the tiled tramway streets and sketch the arched fountain.', '',
      '## Afternoon',
      'Visit the maritime bookshop near the riverfront before taking the yellow ferry.', '',
      '## Late Afternoon',
      'Cross the suspension walkway to photograph the ceramic pavilion.', '',
      '## Evening',
      'Return along the promenade while the harbor breeze cools down.', '',
    ].join('\n'),
    edits: [
      { kind: 'replace', location: 'paragraph:Morning', before: 'stop at a quiet viewpoint', after: 'sketch the arched fountain' },
      { kind: 'insert', location: 'section:Late Afternoon', before: null, after: 'Cross the suspension walkway to photograph the ceramic pavilion.' },
    ],
    additions: ['Cross the suspension walkway to photograph the ceramic pavilion.'],
    mustContainTokens: ['fountain', 'pavilion'],
  })
  add({
    id: 'text-11', subkind: 'multi-paragraph-edit', format: 'txt',
    description: 'Two paragraphs revised in book review',
    beforePath: 'notes/review-11.txt', afterPath: 'notes/review-11.txt',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: 'Timber Bridges describes truss spans across three mountain valleys.\n\nEach drawing includes joint measurements in millimeters.\n\nThe glossary defines twenty carpentry terms for beginners.\n',
    afterBytes: 'Timber Bridges describes arched spans across four mountain valleys.\n\nEach drawing includes joint measurements in millimeters.\n\nThe glossary defines thirty carpentry terms with diagrams.\n',
    edits: [
      { kind: 'replace', location: 'paragraph:1', before: 'truss spans across three', after: 'arched spans across four' },
      { kind: 'replace', location: 'paragraph:3', before: 'twenty carpentry terms for beginners', after: 'thirty carpentry terms with diagrams' },
    ],
    mustContainTokens: ['arched', 'thirty'],
  })
  add({
    id: 'text-12', subkind: 'multi-paragraph-edit', format: 'md',
    description: 'Heading renamed and paragraph removed in release notes',
    beforePath: 'releases/v2-12.md', afterPath: 'releases/v2-12.md',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: '# Release 2.0\n\n## Highlights\nAdded streaming JSONL summary output.\n\n## Deprecated\nLegacy table flag will be removed next quarter.\n\n## Fixes\nNormalized line endings on export.\n',
    afterBytes: '# Release 2.0\n\n## Key Changes\nAdded streaming JSONL summary output.\n\n## Fixes\nNormalized line endings on export.\n',
    edits: [
      { kind: 'replace', location: 'heading:2', before: 'Highlights', after: 'Key Changes' },
      { kind: 'delete', location: 'section:Deprecated', before: 'Legacy table flag will be removed next quarter.', after: null },
    ],
    removals: ['Legacy table flag will be removed next quarter.'],
    mustContainTokens: ['Key', 'Legacy'],
  })
  add({
    id: 'text-13', subkind: 'multi-paragraph-edit', format: 'txt',
    description: 'Checklist items edited across two paragraphs',
    beforePath: 'garden/autumn-13.txt', afterPath: 'garden/autumn-13.txt',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: 'Bed A: harvest remaining kale and turn compost into the top layer.\n\nBed B: store bamboo stakes inside the dry shed before frost arrives.\n',
    afterBytes: 'Bed A: harvest remaining spinach and turn leaf mold into the top layer.\n\nBed B: store bamboo stakes inside the north shed before frost arrives.\n',
    edits: [
      { kind: 'replace', location: 'paragraph:1', before: 'kale / compost', after: 'spinach / leaf mold' },
      { kind: 'replace', location: 'paragraph:2', before: 'dry shed', after: 'north shed' },
    ],
    mustContainTokens: ['spinach', 'north'],
  })

  // 4 structured JSON / CSV edits
  add({
    id: 'text-14', subkind: 'json-edit', format: 'json',
    description: 'JSON field updated and new key added',
    beforePath: 'weather/station-14.json', afterPath: 'weather/station-14.json',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: JSON.stringify({ station: 'Meadow Brook', elevationM: 412, sensors: ['temp', 'rain'] }, null, 2) + '\n',
    afterBytes: JSON.stringify({ station: 'Meadow Brook', elevationM: 418, sensors: ['temp', 'rain'], calibrated: '2026-09-01' }, null, 2) + '\n',
    edits: [
      { kind: 'replace', location: '$.elevationM', before: 412, after: 418 },
      { kind: 'insert', location: '$.calibrated', before: null, after: '2026-09-01' },
    ],
    additions: ['$.calibrated=2026-09-01'],
    mustContainTokens: ['418', 'calibrated'],
  })
  add({
    id: 'text-15', subkind: 'json-edit', format: 'json',
    description: 'JSON nested array item edited',
    beforePath: 'releases/manifest-15.json', afterPath: 'releases/manifest-15.json',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: JSON.stringify({ version: '0.9.1', modules: [{ name: 'lexer', files: 4 }, { name: 'writer', files: 3 }] }, null, 2) + '\n',
    afterBytes: JSON.stringify({ version: '0.9.2', modules: [{ name: 'lexer', files: 4 }, { name: 'writer', files: 5 }] }, null, 2) + '\n',
    edits: [
      { kind: 'replace', location: '$.version', before: '0.9.1', after: '0.9.2' },
      { kind: 'replace', location: '$.modules[1].files', before: 3, after: 5 },
    ],
    mustContainTokens: ['0.9.2'],
  })
  add({
    id: 'text-16', subkind: 'csv-edit', format: 'csv',
    description: 'CSV single cell value edit',
    beforePath: 'weather/daily-16.csv', afterPath: 'weather/daily-16.csv',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: 'date,station,temp_c,rain_mm\n2026-04-01,North Pier,11.2,0.0\n2026-04-02,North Pier,12.5,3.4\n2026-04-03,North Pier,10.8,1.1\n',
    afterBytes: 'date,station,temp_c,rain_mm\n2026-04-01,North Pier,11.2,0.0\n2026-04-02,North Pier,13.9,3.4\n2026-04-03,North Pier,10.8,1.1\n',
    edits: [{ kind: 'replace', location: 'row:3,col:temp_c', before: '12.5', after: '13.9' }],
    mustContainTokens: ['12.5', '13.9'],
  })
  add({
    id: 'text-17', subkind: 'csv-edit', format: 'csv',
    description: 'CSV row inserted and another deleted',
    beforePath: 'catalog/seeds-17.csv', afterPath: 'catalog/seeds-17.csv',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: 'code,plant,packets\nS01,basil,12\nS02,thyme,8\nS03,dill,5\n',
    afterBytes: 'code,plant,packets\nS01,basil,12\nS03,dill,5\nS04,fennel,10\n',
    edits: [
      { kind: 'delete', location: 'row:S02', before: 'S02,thyme,8', after: null },
      { kind: 'insert', location: 'row:S04', before: null, after: 'S04,fennel,10' },
    ],
    additions: ['S04,fennel,10'],
    removals: ['S02,thyme,8'],
    mustContainTokens: ['thyme', 'fennel'],
  })

  // 3 unchanged files
  const unchangedText = [
    ['text-18', 'txt', 'notes/unchanged-18.txt', 'Stone Lanterns discusses granite carving across garden paths.\n'],
    ['text-19', 'json', 'catalog/unchanged-19.json', JSON.stringify({ shelf: 'C4', count: 14, topic: 'botany' }, null, 2) + '\n'],
    ['text-20', 'csv', 'weather/unchanged-20.csv', 'hour,wind_kph,dir\n06:00,8,NE\n12:00,14,E\n'],
  ]
  for (const [id, format, relPath, body] of unchangedText) {
    add({
      id, subkind: 'unchanged', format, description: `Unchanged ${format} file`,
      beforePath: relPath, afterPath: relPath,
      expectedStatus: 'unchanged', changed: false, renamed: false,
      beforeBytes: body, afterBytes: body,
    })
  }

  // 3 exact renames
  const renameText = [
    ['text-21', 'txt', 'notes/old-almanac-21.txt', 'notes/harbor-almanac-21.txt',
      'Harbor Signals records semaphore flags, foghorn intervals, and tidal markers used along northern inlets.\nEntries span twelve months of low-tide harbor measurements taken from the timber pier.\n'],
    ['text-22', 'md', 'travel/bergen-draft-22.md', 'travel/bergen-final-22.md',
      '# Bergen Ferry Notes\n\nTake the morning funicular to the pine ridge before cloud cover lowers.\nBrowse the wooden wharf bookstall for regional trail maps and rain ponchos.\n'],
    ['text-23', 'csv', 'garden/plots-old-23.csv', 'garden/plots-2026-23.csv',
      'plot,crop,rows,spacing_cm\nP1,marigold,4,25\nP2,chamomile,3,20\nP3,parsley,5,15\n'],
  ]
  for (const [id, format, beforePath, afterPath, body] of renameText) {
    add({
      id, subkind: 'rename', format, description: `Exact rename of ${format} file`,
      beforePath, afterPath,
      expectedStatus: 'renamed', changed: false, renamed: true,
      beforeBytes: body, afterBytes: body,
    })
  }

  // 2 rename + edit
  add({
    id: 'text-24', subkind: 'rename-and-edit', format: 'md',
    description: 'Markdown file renamed and paragraph edited',
    beforePath: 'notes/pottery-draft-24.md', afterPath: 'notes/glaze-notebook-24.md',
    expectedStatus: 'renamed_and_changed', changed: true, renamed: true,
    beforeBytes: '# Pottery Glazes\n\nMix wood ash with stoneware clay and sieve twice through fine mesh.\nTest tiles are fired at cone six in a steady electric kiln.\nRecord surface sheen and color depth after cooling overnight.\n',
    afterBytes: '# Pottery Glazes\n\nMix wood ash with stoneware clay and sieve twice through fine mesh.\nTest tiles are fired at cone nine in a steady electric kiln.\nRecord surface sheen and color depth after cooling overnight.\n',
    edits: [{ kind: 'replace', location: 'sentence:2', before: 'cone six', after: 'cone nine' }],
    mustContainTokens: ['six', 'nine'],
  })
  add({
    id: 'text-25', subkind: 'rename-and-edit', format: 'txt',
    description: 'Plain text file renamed and sentence edited',
    beforePath: 'releases/draft-notes-25.txt', afterPath: 'releases/changelog-1-8-25.txt',
    expectedStatus: 'renamed_and_changed', changed: true, renamed: true,
    beforeBytes: 'Release 1.8 updates the CSV exporter with quoted header support.\nCommand line help now lists all benchmark flags in alphabetical order.\nDocumentation clarifies the default timeout of thirty seconds.\n',
    afterBytes: 'Release 1.8 updates the CSV exporter with quoted header support.\nCommand line help now lists all benchmark flags in alphabetical order.\nDocumentation clarifies the default timeout of forty-five seconds.\n',
    edits: [{ kind: 'replace', location: 'sentence:3', before: 'thirty', after: 'forty-five' }],
    mustContainTokens: ['thirty', 'forty-five'],
  })

  assert.equal(pairs.length, 25)
  return pairs
}

// ---------------------------------------------------------------------------
// 2. DOCX (25 pairs)
// ---------------------------------------------------------------------------
function buildDocxPairs(includeBytes) {
  const pairs = []
  const add = (s) => pairs.push(makePair({ category: 'docx', format: 'docx', ...s }, includeBytes))
  const paras = (list, opts) => list.map((t, i) => wPara(t, typeof opts === 'function' ? opts(i) : opts)).join('')

  // 6 paragraph edits
  add({
    id: 'docx-01', subkind: 'paragraph-edit', description: 'Single word edited in DOCX paragraph',
    beforePath: 'docs-in/reading-01.docx', afterPath: 'docs-in/reading-01.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Botanical Sketchbook covers fern fronds from damp woodland valleys.', 'Plates were inked with waterproof carbon ink.'])),
    afterBytes: buildDocxBuffer(paras(['Botanical Sketchbook covers moss fronds from damp woodland valleys.', 'Plates were inked with waterproof carbon ink.'])),
    edits: [{ kind: 'replace', location: 'word/document.xml:p[0]', before: 'fern', after: 'moss' }],
    mustContainTokens: ['fern', 'moss'],
  })
  add({
    id: 'docx-02', subkind: 'paragraph-edit', description: 'Multiple paragraphs edited in DOCX',
    beforePath: 'docs-in/weather-02.docx', afterPath: 'docs-in/weather-02.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Station: Oak Terrace.', 'Average rainfall in May was 42 millimeters.', 'Prevailing wind came from the southwest.'])),
    afterBytes: buildDocxBuffer(paras(['Station: Oak Terrace.', 'Average rainfall in May was 58 millimeters.', 'Prevailing wind came from the northwest.'])),
    edits: [
      { kind: 'replace', location: 'word/document.xml:p[1]', before: '42', after: '58' },
      { kind: 'replace', location: 'word/document.xml:p[2]', before: 'southwest', after: 'northwest' },
    ],
    mustContainTokens: ['58', 'northwest'],
  })
  add({
    id: 'docx-03', subkind: 'paragraph-insert', description: 'Paragraph inserted into DOCX',
    beforePath: 'docs-in/travel-03.docx', afterPath: 'docs-in/travel-03.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Arrive in Edinburgh by sleeper train.', 'Visit the royal botanic conservatory.'])),
    afterBytes: buildDocxBuffer(paras(['Arrive in Edinburgh by sleeper train.', 'Walk along the water of Leith footpath.', 'Visit the royal botanic conservatory.'])),
    edits: [{ kind: 'insert', location: 'word/document.xml:p[1]', before: null, after: 'Walk along the water of Leith footpath.' }],
    additions: ['Walk along the water of Leith footpath.'],
    mustContainTokens: ['footpath'],
  })
  add({
    id: 'docx-04', subkind: 'paragraph-delete', description: 'Paragraph deleted from DOCX',
    beforePath: 'docs-in/garden-04.docx', afterPath: 'docs-in/garden-04.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Prune apple branches during late winter dormancy.', 'Paint large pruning cuts only if instructed.', 'Collect clean twigs for mulch chipping.'])),
    afterBytes: buildDocxBuffer(paras(['Prune apple branches during late winter dormancy.', 'Collect clean twigs for mulch chipping.'])),
    edits: [{ kind: 'delete', location: 'word/document.xml:p[1]', before: 'Paint large pruning cuts only if instructed.', after: null }],
    removals: ['Paint large pruning cuts only if instructed.'],
    mustContainTokens: ['instructed'],
  })
  add({
    id: 'docx-05', subkind: 'styled-edit', description: 'Styled heading and body paragraph edited in DOCX',
    beforePath: 'docs-in/release-05.docx', afterPath: 'docs-in/release-05.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(wPara('Release 3.1 Summary', { style: 'Heading1' }) + wPara('Includes faster index verification for large catalogs.')),
    afterBytes: buildDocxBuffer(wPara('Release 3.2 Summary', { style: 'Heading1' }) + wPara('Includes faster index verification for nested catalogs.')),
    edits: [
      { kind: 'replace', location: 'word/document.xml:p[0]', before: '3.1', after: '3.2' },
      { kind: 'replace', location: 'word/document.xml:p[1]', before: 'large', after: 'nested' },
    ],
    mustContainTokens: ['3.2', 'nested'],
  })
  add({
    id: 'docx-06', subkind: 'table-edit', description: 'Paragraph inside DOCX table cell edited',
    beforePath: 'docs-in/catalog-06.docx', afterPath: 'docs-in/catalog-06.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(`<w:tbl><w:tr><w:tc>${wPara('Book')}</w:tc><w:tc>${wPara('Shelf')}</w:tc></w:tr><w:tr><w:tc>${wPara('Orchard Care')}</w:tc><w:tc>${wPara('A3')}</w:tc></w:tr></w:tbl>`),
    afterBytes: buildDocxBuffer(`<w:tbl><w:tr><w:tc>${wPara('Book')}</w:tc><w:tc>${wPara('Shelf')}</w:tc></w:tr><w:tr><w:tc>${wPara('Orchard Care')}</w:tc><w:tc>${wPara('D7')}</w:tc></w:tr></w:tbl>`),
    edits: [{ kind: 'replace', location: 'word/document.xml:tbl[0]/r[1]/c[1]', before: 'A3', after: 'D7' }],
    mustContainTokens: ['A3', 'D7'],
  })

  // 4 header/footer edits
  add({
    id: 'docx-07', subkind: 'header-edit', description: 'DOCX header text edited while body unchanged',
    beforePath: 'docs-in/header-07.docx', afterPath: 'docs-in/header-07.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Main reading list body remains unchanged across revisions.']), { header: wPara('Spring Reading List') }),
    afterBytes: buildDocxBuffer(paras(['Main reading list body remains unchanged across revisions.']), { header: wPara('Autumn Reading List') }),
    edits: [{ kind: 'replace', location: 'word/header1.xml:p[0]', before: 'Spring', after: 'Autumn' }],
    mustContainTokens: ['Spring', 'Autumn'],
  })
  add({
    id: 'docx-08', subkind: 'footer-edit', description: 'DOCX footer text edited while body unchanged',
    beforePath: 'docs-in/footer-08.docx', afterPath: 'docs-in/footer-08.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Trail markers are painted blue along the lower ridge.']), { footer: wPara('Edition 1') }),
    afterBytes: buildDocxBuffer(paras(['Trail markers are painted blue along the lower ridge.']), { footer: wPara('Edition 2') }),
    edits: [{ kind: 'replace', location: 'word/footer1.xml:p[0]', before: 'Edition 1', after: 'Edition 2' }],
    mustContainTokens: ['Edition'],
  })
  add({
    id: 'docx-09', subkind: 'header-body-edit', description: 'Both DOCX header and body edited',
    beforePath: 'docs-in/hb-09.docx', afterPath: 'docs-in/hb-09.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Wind sensor sits four meters above ground level.']), { header: wPara('Draft Log') }),
    afterBytes: buildDocxBuffer(paras(['Wind sensor sits six meters above ground level.']), { header: wPara('Verified Log') }),
    edits: [
      { kind: 'replace', location: 'word/header1.xml:p[0]', before: 'Draft', after: 'Verified' },
      { kind: 'replace', location: 'word/document.xml:p[0]', before: 'four', after: 'six' },
    ],
    mustContainTokens: ['Verified', 'six'],
  })
  add({
    id: 'docx-10', subkind: 'footer-added', description: 'Footer part added to DOCX',
    beforePath: 'docs-in/fa-10.docx', afterPath: 'docs-in/fa-10.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Seed packets are alphabetized inside the cedar box.'])),
    afterBytes: buildDocxBuffer(paras(['Seed packets are alphabetized inside the cedar box.']), { footer: wPara('Checked October 2026') }),
    edits: [{ kind: 'insert', location: 'word/footer1.xml', before: null, after: 'Checked October 2026' }],
    additions: ['Checked October 2026'],
    mustContainTokens: ['October'],
  })

  // 4 tracked changes (all modifying accepted text)
  add({
    id: 'docx-11', subkind: 'tracked-insert', description: 'DOCX tracked insertion (w:ins)',
    beforePath: 'docs-in/tc-11.docx', afterPath: 'docs-in/tc-11.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer('<w:p><w:r><w:t xml:space="preserve">Pack a warm sweater for the ferry.</w:t></w:r></w:p>'),
    afterBytes: buildDocxBuffer('<w:p><w:r><w:t xml:space="preserve">Pack a </w:t></w:r><w:ins w:id="1" w:author="Editor" w:date="2026-05-01T00:00:00Z"><w:r><w:t xml:space="preserve">waterproof </w:t></w:r></w:ins><w:r><w:t xml:space="preserve">warm sweater for the ferry.</w:t></w:r></w:p>'),
    edits: [{ kind: 'insert', location: 'word/document.xml:p[0]', before: null, after: 'waterproof' }],
    additions: ['waterproof'],
    mustContainTokens: ['waterproof'],
  })
  add({
    id: 'docx-12', subkind: 'tracked-delete', description: 'DOCX tracked deletion (w:del)',
    beforePath: 'docs-in/tc-12.docx', afterPath: 'docs-in/tc-12.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer('<w:p><w:r><w:t xml:space="preserve">Bring extra paper maps and spare batteries.</w:t></w:r></w:p>'),
    afterBytes: buildDocxBuffer('<w:p><w:r><w:t xml:space="preserve">Bring extra </w:t></w:r><w:del w:id="2" w:author="Editor" w:date="2026-05-02T00:00:00Z"><w:r><w:delText xml:space="preserve">paper maps and </w:delText></w:r></w:del><w:r><w:t xml:space="preserve">spare batteries.</w:t></w:r></w:p>'),
    edits: [{ kind: 'delete', location: 'word/document.xml:p[0]', before: 'paper maps and', after: null }],
    removals: ['paper maps and'],
    mustContainTokens: ['batteries'],
  })
  add({
    id: 'docx-13', subkind: 'tracked-replace', description: 'DOCX combined tracked deletion and insertion',
    beforePath: 'docs-in/tc-13.docx', afterPath: 'docs-in/tc-13.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer('<w:p><w:r><w:t xml:space="preserve">Reading group meets on Tuesday evenings.</w:t></w:r></w:p>'),
    afterBytes: buildDocxBuffer('<w:p><w:r><w:t xml:space="preserve">Reading group meets on </w:t></w:r><w:del w:id="3" w:author="Editor"><w:r><w:delText>Tuesday</w:delText></w:r></w:del><w:ins w:id="4" w:author="Editor"><w:r><w:t>Thursday</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> evenings.</w:t></w:r></w:p>'),
    edits: [{ kind: 'replace', location: 'word/document.xml:p[0]', before: 'Tuesday', after: 'Thursday' }],
    mustContainTokens: ['Thursday'],
  })
  add({
    id: 'docx-14', subkind: 'tracked-multi', description: 'Multiple tracked changes across two paragraphs',
    beforePath: 'docs-in/tc-14.docx', afterPath: 'docs-in/tc-14.docx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Water seedlings every morning.', 'Shade the greenhouse roof at noon.'])),
    afterBytes: buildDocxBuffer(
      '<w:p><w:r><w:t xml:space="preserve">Water seedlings every </w:t></w:r><w:del w:id="5"><w:r><w:delText>morning</w:delText></w:r></w:del><w:ins w:id="6"><w:r><w:t>evening</w:t></w:r></w:ins><w:r><w:t>.</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t xml:space="preserve">Shade the greenhouse roof </w:t></w:r><w:ins w:id="7"><w:r><w:t xml:space="preserve">and south wall </w:t></w:r></w:ins><w:r><w:t>at noon.</w:t></w:r></w:p>',
    ),
    edits: [
      { kind: 'replace', location: 'word/document.xml:p[0]', before: 'morning', after: 'evening' },
      { kind: 'insert', location: 'word/document.xml:p[1]', before: null, after: 'and south wall' },
    ],
    mustContainTokens: ['evening', 'south'],
  })

  // 5 unchanged resaves (volatile attributes / proofErr / zip order / docProps / identical)
  add({
    id: 'docx-15', subkind: 'unchanged-rsid', description: 'DOCX resaved with new rsid attributes only',
    beforePath: 'docs-in/resave-15.docx', afterPath: 'docs-in/resave-15.docx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['River Cartography tracks shifting gravel bars each spring.'], { rsid: '00112233' })),
    afterBytes: buildDocxBuffer(paras(['River Cartography tracks shifting gravel bars each spring.'], { rsid: '00AABBCC' })),
  })
  add({
    id: 'docx-16', subkind: 'unchanged-paraid', description: 'DOCX resaved with new paraId and textId only',
    beforePath: 'docs-in/resave-16.docx', afterPath: 'docs-in/resave-16.docx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Clockwork Basics explains escapement wheels in plain prose.'], { paraId: '11111111', textId: '22222222' })),
    afterBytes: buildDocxBuffer(paras(['Clockwork Basics explains escapement wheels in plain prose.'], { paraId: '99999999', textId: '88888888' })),
  })
  add({
    id: 'docx-17', subkind: 'unchanged-volatile-elements', description: 'DOCX resaved with proofErr and lastRenderedPageBreak only',
    beforePath: 'docs-in/resave-17.docx', afterPath: 'docs-in/resave-17.docx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Alpine Weather lists wind-chill tables for hikers.'])),
    afterBytes: buildDocxBuffer(paras(['Alpine Weather lists wind-chill tables for hikers.'], { proofErr: true, pageBreak: true })),
  })
  add({
    id: 'docx-18', subkind: 'unchanged-zip-order', description: 'DOCX resaved with reversed ZIP entry order only',
    beforePath: 'docs-in/resave-18.docx', afterPath: 'docs-in/resave-18.docx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Paper Folding includes twenty geometric crane patterns.'])),
    afterBytes: buildDocxBuffer(paras(['Paper Folding includes twenty geometric crane patterns.']), { reverseOrder: true }),
  })
  add({
    id: 'docx-19', subkind: 'unchanged-docprops', description: 'DOCX resaved with updated docProps/core.xml timestamp only',
    beforePath: 'docs-in/resave-19.docx', afterPath: 'docs-in/resave-19.docx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildDocxBuffer(paras(['Seed Saving keeps dry beans viable for three winters.']), { extra: { 'docProps/core.xml': '<cp><modified>2026-01-01</modified></cp>' } }),
    afterBytes: buildDocxBuffer(paras(['Seed Saving keeps dry beans viable for three winters.']), { extra: { 'docProps/core.xml': '<cp><modified>2026-06-01</modified></cp>' } }),
    meta: { bundleOnlyUnchanged: true, ignoredPart: 'part:docProps/core.xml' },
  })

  // 4 renames (2 exact, 1 volatile rsid resave, 1 move + rename)
  const renDoc20 = buildDocxBuffer(paras(['Glassblowing Notes describes annealing schedules for clear soda-lime vessels.', 'Kiln temperature cools gradually over fourteen hours to avoid stress fractures.']))
  add({
    id: 'docx-20', subkind: 'rename', description: 'Exact DOCX rename',
    beforePath: 'docs-in/glass-old-20.docx', afterPath: 'docs-in/glassblowing-20.docx',
    expectedStatus: 'renamed', changed: false, renamed: true,
    beforeBytes: renDoc20, afterBytes: renDoc20,
  })
  const renDoc21 = buildDocxBuffer(paras(['Forest Ferns catalogs nineteen native shade species found around Birch Hollow.', 'Illustrations mark spore placement along the underside of mature fronds.']))
  add({
    id: 'docx-21', subkind: 'rename', description: 'Exact DOCX rename (catalog)',
    beforePath: 'docs-in/ferns-draft-21.docx', afterPath: 'docs-in/ferns-guide-21.docx',
    expectedStatus: 'renamed', changed: false, renamed: true,
    beforeBytes: renDoc21, afterBytes: renDoc21,
  })
  add({
    id: 'docx-22', subkind: 'rename-rsid', description: 'DOCX renamed and resaved with new rsid',
    beforePath: 'docs-in/ghent-draft-22.docx', afterPath: 'docs-in/ghent-itinerary-22.docx',
    expectedStatus: 'renamed', changed: false, renamed: true,
    beforeBytes: buildDocxBuffer(paras(['Ghent canal walks pass medieval guildhalls and brick bridges.', 'Book the belfry tower climb early before midday groups gather.']), { rsid: '00001234' }),
    afterBytes: buildDocxBuffer(paras(['Ghent canal walks pass medieval guildhalls and brick bridges.', 'Book the belfry tower climb early before midday groups gather.']), { rsid: '00005678' }),
  })
  const renDoc23 = buildDocxBuffer(paras(['Mountain Trails outlines elevation profiles for seven granite ridge loops.', 'Carry two liters of water when crossing the exposed saddle above timberline.']))
  add({
    id: 'docx-23', subkind: 'move-rename', description: 'DOCX moved to subfolder and renamed',
    beforePath: 'docs-in/inbox/ridge-23.docx', afterPath: 'docs-in/archive/mountain-trails-23.docx',
    expectedStatus: 'renamed', changed: false, renamed: true,
    beforeBytes: renDoc23, afterBytes: renDoc23,
  })

  // 2 rename + edit
  add({
    id: 'docx-24', subkind: 'rename-and-edit', description: 'DOCX renamed and paragraph edited',
    beforePath: 'docs-in/oaxaca-draft-24.docx', afterPath: 'docs-in/oaxaca-final-24.docx',
    expectedStatus: 'renamed_and_changed', changed: true, renamed: true,
    beforeBytes: buildDocxBuffer(paras([
      'Morning walk visits the botanical courtyard lined with tall agave and barrel cactus.',
      'Afternoon bus climbs toward the weaving village in the eastern valley.',
      'Evening note lists three regional cookbooks spotted at the plaza stall.',
    ])),
    afterBytes: buildDocxBuffer(paras([
      'Morning walk visits the botanical courtyard lined with tall agave and barrel cactus.',
      'Afternoon bus climbs toward the pottery village in the eastern valley.',
      'Evening note lists three regional cookbooks spotted at the plaza stall.',
    ])),
    edits: [{ kind: 'replace', location: 'word/document.xml:p[1]', before: 'weaving', after: 'pottery' }],
    mustContainTokens: ['weaving', 'pottery'],
  })
  add({
    id: 'docx-25', subkind: 'rename-and-edit', description: 'DOCX renamed and sentence edited',
    beforePath: 'docs-in/salzburg-old-25.docx', afterPath: 'docs-in/salzburg-notes-25.docx',
    expectedStatus: 'renamed_and_changed', changed: true, renamed: true,
    beforeBytes: buildDocxBuffer(paras([
      'Cross the footbridge early to watch mist rising off the river.',
      'Tour the abbey courtyard garden before the afternoon rain shower.',
      'Return ticket departs platform two at half past six.',
    ])),
    afterBytes: buildDocxBuffer(paras([
      'Cross the footbridge early to watch mist rising off the river.',
      'Tour the abbey courtyard garden before the afternoon rain shower.',
      'Return ticket departs platform five at half past six.',
    ])),
    edits: [{ kind: 'replace', location: 'word/document.xml:p[2]', before: 'two', after: 'five' }],
    mustContainTokens: ['two', 'five'],
  })

  assert.equal(pairs.length, 25)
  return pairs
}

// ---------------------------------------------------------------------------
// 3. XLSX (25 pairs)
// ---------------------------------------------------------------------------
function buildXlsxPairs(includeBytes) {
  const pairs = []
  const add = (s) => pairs.push(makePair({ category: 'xlsx', format: 'xlsx', ...s }, includeBytes))

  // 4 single cell edits
  add({
    id: 'xlsx-01', subkind: 'cell-numeric', description: 'Single numeric cell edit',
    beforePath: 'sheets/temp-01.xlsx', afterPath: 'sheets/temp-01.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Temps', rows: [[sCell('Station'), sCell('TempC')], [sCell('Harbor Point'), nCell(14.2)], [sCell('Pine Valley'), nCell(9.8)]] }], ['Station', 'TempC', 'Harbor Point', 'Pine Valley']),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Temps', rows: [[sCell('Station'), sCell('TempC')], [sCell('Harbor Point'), nCell(16.7)], [sCell('Pine Valley'), nCell(9.8)]] }], ['Station', 'TempC', 'Harbor Point', 'Pine Valley']),
    edits: [{ kind: 'replace', location: 'Temps!B2', before: 14.2, after: 16.7 }],
    mustContainTokens: ['16.7'],
  })
  add({
    id: 'xlsx-02', subkind: 'cell-shared-string', description: 'Single shared-string cell edit',
    beforePath: 'sheets/sky-02.xlsx', afterPath: 'sheets/sky-02.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Sky', rows: [[sCell('Day'), sCell('Condition')], [sCell('Mon'), sCell('clear')], [sCell('Tue'), sCell('breezy')]] }], ['Day', 'Condition', 'Mon', 'clear', 'Tue', 'breezy', 'overcast']),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Sky', rows: [[sCell('Day'), sCell('Condition')], [sCell('Mon'), sCell('clear')], [sCell('Tue'), sCell('overcast')]] }], ['Day', 'Condition', 'Mon', 'clear', 'Tue', 'breezy', 'overcast']),
    edits: [{ kind: 'replace', location: 'Sky!B3', before: 'breezy', after: 'overcast' }],
    mustContainTokens: ['overcast'],
  })
  add({
    id: 'xlsx-03', subkind: 'cell-inline-string', description: 'Single inline-string cell edit',
    beforePath: 'sheets/plants-03.xlsx', afterPath: 'sheets/plants-03.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Plants', rows: [[iCell('Row'), iCell('Herb')], [nCell(1), iCell('basil')], [nCell(2), iCell('thyme')]] }], []),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Plants', rows: [[iCell('Row'), iCell('Herb')], [nCell(1), iCell('parsley')], [nCell(2), iCell('thyme')]] }], []),
    edits: [{ kind: 'replace', location: 'Plants!B2', before: 'basil', after: 'parsley' }],
    mustContainTokens: ['parsley'],
  })
  add({
    id: 'xlsx-04', subkind: 'cell-bool-error', description: 'Boolean and error cell edits',
    beforePath: 'sheets/check-04.xlsx', afterPath: 'sheets/check-04.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Checks', rows: [[iCell('Item'), iCell('Ready'), iCell('Ratio')], [iCell('SensorA'), bCell(true), nCell(2)], [iCell('SensorB'), bCell(false), eCell('#DIV/0!')]] }], []),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Checks', rows: [[iCell('Item'), iCell('Ready'), iCell('Ratio')], [iCell('SensorA'), bCell(false), nCell(2)], [iCell('SensorB'), bCell(false), eCell('#N/A')]] }], []),
    edits: [
      { kind: 'replace', location: 'Checks!B2', before: true, after: false },
      { kind: 'replace', location: 'Checks!C3', before: '#DIV/0!', after: '#N/A' },
    ],
    mustContainTokens: ['#N/A'],
  })

  // 4 row insertions + cell edits
  const mkRows = (list) => list.map((r) => [iCell(r[0]), nCell(r[1]), iCell(r[2])])
  const baseRows = [
    ['id', 0, 'tag'], ['R01', 10, 'alpha'], ['R02', 20, 'beta'], ['R03', 30, 'gamma'],
    ['R04', 40, 'delta'], ['R05', 50, 'epsilon'], ['R06', 60, 'zeta'],
  ]
  add({
    id: 'xlsx-05', subkind: 'row-insert-and-edit', description: 'Row inserted near top plus edit below',
    beforePath: 'sheets/ins-05.xlsx', afterPath: 'sheets/ins-05.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows(baseRows) }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows([baseRows[0], ['R00', 5, 'intro'], ...baseRows.slice(1, 5), ['R05', 55, 'epsilon'], baseRows[6]]) }]),
    edits: [
      { kind: 'rowInsert', location: 'Log!row:2', before: null, after: ['R00', 5, 'intro'] },
      { kind: 'replace', location: 'Log!B6->B7', before: 50, after: 55 },
    ],
    additions: ['Log!row:2'],
    mustContainTokens: ['intro', '55'],
  })
  add({
    id: 'xlsx-06', subkind: 'row-insert-and-edit', description: 'Row inserted in middle plus edits above and below',
    beforePath: 'sheets/ins-06.xlsx', afterPath: 'sheets/ins-06.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows(baseRows) }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows([baseRows[0], ['R01', 11, 'alpha'], baseRows[2], baseRows[3], ['R03b', 35, 'mid'], baseRows[4], baseRows[5], ['R06', 69, 'zeta']]) }]),
    edits: [
      { kind: 'replace', location: 'Log!B2', before: 10, after: 11 },
      { kind: 'rowInsert', location: 'Log!row:5', before: null, after: ['R03b', 35, 'mid'] },
      { kind: 'replace', location: 'Log!B7->B8', before: 60, after: 69 },
    ],
    mustContainTokens: ['11', 'mid', '69'],
  })
  add({
    id: 'xlsx-07', subkind: 'row-multi-insert-edit', description: 'Two rows inserted plus adjacent row edit',
    beforePath: 'sheets/ins-07.xlsx', afterPath: 'sheets/ins-07.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows(baseRows) }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows([...baseRows.slice(0, 3), ['R02a', 21, 'new1'], ['R02b', 22, 'new2'], ['R03', 33, 'gamma'], ...baseRows.slice(4)]) }]),
    edits: [
      { kind: 'rowInsert', location: 'Log!row:4', before: null, after: ['R02a', 21, 'new1'] },
      { kind: 'rowInsert', location: 'Log!row:5', before: null, after: ['R02b', 22, 'new2'] },
      { kind: 'replace', location: 'Log!B4->B6', before: 30, after: 33 },
    ],
    mustContainTokens: ['new1', 'new2', '33'],
  })
  add({
    id: 'xlsx-08', subkind: 'row-delete-insert-edit', description: 'Row deleted, row inserted, and cell edited',
    beforePath: 'sheets/ins-08.xlsx', afterPath: 'sheets/ins-08.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows(baseRows) }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Log', rows: mkRows([baseRows[0], baseRows[1], baseRows[3], ['R04', 44, 'delta'], baseRows[5], baseRows[6], ['R07', 70, 'eta']]) }]),
    edits: [
      { kind: 'rowDelete', location: 'Log!row:3', before: ['R02', 20, 'beta'], after: null },
      { kind: 'replace', location: 'Log!B5->B4', before: 40, after: 44 },
      { kind: 'rowInsert', location: 'Log!row:7', before: null, after: ['R07', 70, 'eta'] },
    ],
    additions: ['Log!row:7'],
    removals: ['Log!row:3'],
    mustContainTokens: ['44', 'eta'],
  })

  // 3 duplicate rows cases
  const dupBase = [
    ['k', 0, 'note'], ['DUP', 1, 'same'], ['DUP', 1, 'same'], ['U1', 10, 'unique'], ['DUP', 1, 'same'], ['DUP', 1, 'same'],
  ]
  add({
    id: 'xlsx-09', subkind: 'duplicate-rows-insert', description: 'Extra duplicate row inserted',
    beforePath: 'sheets/dup-09.xlsx', afterPath: 'sheets/dup-09.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: mkRows(dupBase) }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: mkRows([dupBase[0], dupBase[1], dupBase[2], ['DUP', 1, 'same'], dupBase[3], dupBase[4], dupBase[5]]) }]),
    edits: [{ kind: 'rowInsert', location: 'Dups!dup-block-1', before: null, after: ['DUP', 1, 'same'] }],
    additions: ['DUP'],
  })
  add({
    id: 'xlsx-10', subkind: 'duplicate-rows-delete', description: 'One duplicate row deleted',
    beforePath: 'sheets/dup-10.xlsx', afterPath: 'sheets/dup-10.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: mkRows(dupBase) }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: mkRows([dupBase[0], dupBase[1], dupBase[3], dupBase[4], dupBase[5]]) }]),
    edits: [{ kind: 'rowDelete', location: 'Dups!dup-block-1', before: ['DUP', 1, 'same'], after: null }],
    removals: ['DUP'],
  })
  add({
    id: 'xlsx-11', subkind: 'duplicate-rows-gap-edit', description: 'Unique row edited between duplicate blocks after insert',
    beforePath: 'sheets/dup-11.xlsx', afterPath: 'sheets/dup-11.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: mkRows(dupBase) }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Dups', rows: mkRows([dupBase[0], dupBase[1], dupBase[2], ['NEW', 99, 'added'], ['U1', 15, 'unique'], dupBase[4], dupBase[5]]) }]),
    edits: [
      { kind: 'rowInsert', location: 'Dups!row:4', before: null, after: ['NEW', 99, 'added'] },
      { kind: 'replace', location: 'Dups!B4->B5', before: 10, after: 15 },
    ],
    mustContainTokens: ['added', '15'],
  })

  // 3 reordered shared strings (2 unchanged, 1 with 1 real edit)
  const sst1 = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta']
  const sst1Rev = [...sst1].reverse()
  const sstRows = [[sCell('Alpha'), sCell('Beta')], [sCell('Gamma'), sCell('Delta')], [sCell('Epsilon'), sCell('Zeta')]]
  add({
    id: 'xlsx-12', subkind: 'shared-strings-reordered', description: 'Unchanged workbook with reversed sharedStrings.xml',
    beforePath: 'sheets/sst-12.xlsx', afterPath: 'sheets/sst-12.xlsx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Labels', rows: sstRows }], sst1),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Labels', rows: sstRows }], sst1Rev),
  })
  const sst2 = ['oak', 'pine', 'birch', 'maple', 'cedar', 'alder', 'willow']
  const sst2Perm = ['willow', 'cedar', 'oak', 'alder', 'birch', 'maple', 'pine']
  const sstRows2 = [[sCell('oak'), sCell('pine'), sCell('oak')], [sCell('birch'), sCell('maple'), sCell('cedar')], [sCell('alder'), sCell('willow'), sCell('birch')]]
  add({
    id: 'xlsx-13', subkind: 'shared-strings-reordered', description: 'Unchanged workbook with permuted sharedStrings.xml and duplicates',
    beforePath: 'sheets/sst-13.xlsx', afterPath: 'sheets/sst-13.xlsx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Trees', rows: sstRows2 }], sst2),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Trees', rows: sstRows2 }], sst2Perm),
  })
  const sstRows3After = [[sCell('Alpha'), sCell('Beta')], [sCell('Gamma'), sCell('Epsilon')], [sCell('Epsilon'), sCell('Zeta')]]
  add({
    id: 'xlsx-14', subkind: 'shared-strings-reordered-and-edit', description: 'Permuted sharedStrings.xml plus one real cell edit',
    beforePath: 'sheets/sst-14.xlsx', afterPath: 'sheets/sst-14.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Labels', rows: sstRows }], sst1),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Labels', rows: sstRows3After }], sst1Rev),
    edits: [{ kind: 'replace', location: 'Labels!B2', before: 'Delta', after: 'Epsilon' }],
    mustContainTokens: ['Delta', 'Epsilon'],
  })

  // 4 formula edits
  add({
    id: 'xlsx-15', subkind: 'formula-and-value', description: 'Formula expression and cached value edited',
    beforePath: 'sheets/fm-15.xlsx', afterPath: 'sheets/fm-15.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(10), nCell(5), fCell('A1+B1', 15)]] }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(10), nCell(5), fCell('A1*B1', 50)]] }]),
    edits: [{ kind: 'formulaReplace', location: 'Calc!C1', before: { f: 'A1+B1', v: 15 }, after: { f: 'A1*B1', v: 50 } }],
    mustContainTokens: ['A1*B1', '50'],
  })
  add({
    id: 'xlsx-16', subkind: 'formula-only', description: 'Formula expression changed with identical cached value',
    beforePath: 'sheets/fm-16.xlsx', afterPath: 'sheets/fm-16.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(4), nCell(6), fCell('A1+B1', 10)]] }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(4), nCell(6), fCell('SUM(A1:B1)', 10)]] }]),
    edits: [{ kind: 'formulaOnly', location: 'Calc!C1', before: { f: 'A1+B1', v: 10 }, after: { f: 'SUM(A1:B1)', v: 10 } }],
    mustContainTokens: ['SUM(A1:B1)'],
  })
  add({
    id: 'xlsx-17', subkind: 'formula-to-literal', description: 'Formula replaced with literal value',
    beforePath: 'sheets/fm-17.xlsx', afterPath: 'sheets/fm-17.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(7), nCell(8), fCell('A1+B1', 15)]] }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(7), nCell(8), nCell(15)]] }]),
    edits: [{ kind: 'formulaToLiteral', location: 'Calc!C1', before: { f: 'A1+B1', v: 15 }, after: { v: 15 } }],
  })
  add({
    id: 'xlsx-18', subkind: 'cached-value-only', description: 'Cached value changed while formula expression unchanged',
    beforePath: 'sheets/fm-18.xlsx', afterPath: 'sheets/fm-18.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(3), nCell(9), fCell('SUM(A1:B1)', 12)]] }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Calc', rows: [[nCell(3), nCell(9), fCell('SUM(A1:B1)', 14)]] }]),
    edits: [{ kind: 'cachedValueOnly', location: 'Calc!C1', before: { f: 'SUM(A1:B1)', v: 12 }, after: { f: 'SUM(A1:B1)', v: 14 } }],
    mustContainTokens: ['14'],
  })

  // 3 sheet renames
  add({
    id: 'xlsx-19', subkind: 'sheet-rename', description: 'Sheet renamed with same sheetId and identical cells',
    beforePath: 'sheets/sr-19.xlsx', afterPath: 'sheets/sr-19.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Spring', rows: [[iCell('crop'), iCell('basil')]] }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Spring2026', rows: [[iCell('crop'), iCell('basil')]] }]),
    edits: [{ kind: 'sheetRename', location: 'sheet:1', before: 'Spring', after: 'Spring2026' }],
    meta: { sheetRenamedOnly: true },
  })
  add({
    id: 'xlsx-20', subkind: 'sheet-rename-and-edit', description: 'Sheet renamed and cell edited',
    beforePath: 'sheets/sr-20.xlsx', afterPath: 'sheets/sr-20.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'March', rows: [[iCell('rain'), nCell(12)]] }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'MarchFinal', rows: [[iCell('rain'), nCell(19)]] }]),
    edits: [
      { kind: 'sheetRename', location: 'sheet:1', before: 'March', after: 'MarchFinal' },
      { kind: 'replace', location: 'MarchFinal!B1', before: 12, after: 19 },
    ],
  })
  add({
    id: 'xlsx-21', subkind: 'sheet-rename-multi', description: 'One sheet renamed while second sheet stays unchanged',
    beforePath: 'sheets/sr-21.xlsx', afterPath: 'sheets/sr-21.xlsx',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXlsxBuffer([
      { id: 1, name: 'Books', rows: [[iCell('title'), iCell('Coastal Tides')]] },
      { id: 2, name: 'Maps', rows: [[iCell('region'), iCell('North Pier')]] },
    ]),
    afterBytes: buildXlsxBuffer([
      { id: 1, name: 'LibraryBooks', rows: [[iCell('title'), iCell('Coastal Tides')]] },
      { id: 2, name: 'Maps', rows: [[iCell('region'), iCell('North Pier')]] },
    ]),
    edits: [{ kind: 'sheetRename', location: 'sheet:1', before: 'Books', after: 'LibraryBooks' }],
    meta: { sheetRenamedOnly: true },
  })

  // 2 unchanged sheets
  const multiUnchanged = buildXlsxBuffer([
    { id: 1, name: 'S1', rows: [[iCell('a'), nCell(1)], [iCell('b'), nCell(2)]] },
    { id: 2, name: 'S2', rows: [[iCell('c'), nCell(3)], [iCell('d'), nCell(4)]] },
  ])
  add({
    id: 'xlsx-22', subkind: 'unchanged', description: 'Multi-sheet identical workbook',
    beforePath: 'sheets/ok-22.xlsx', afterPath: 'sheets/ok-22.xlsx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: multiUnchanged, afterBytes: multiUnchanged,
  })
  add({
    id: 'xlsx-23', subkind: 'unchanged-volatile-view', description: 'Workbook unchanged apart from tabSelected and selection view state',
    beforePath: 'sheets/ok-23.xlsx', afterPath: 'sheets/ok-23.xlsx',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'View', rows: [[iCell('x'), nCell(7)]], sheetViews: '<sheetView workbookViewId="0" tabSelected="1" topLeftCell="A1"><selection activeCell="A1" sqref="A1"/></sheetView>' }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'View', rows: [[iCell('x'), nCell(7)]], sheetViews: '<sheetView workbookViewId="0" tabSelected="0" topLeftCell="B4"><selection activeCell="C9" sqref="C9"/></sheetView>' }]),
  })

  // 2 file renames (xlsx-25 has 12 rows so text-based rename+edit matching has plenty of shingles)
  const renXlsx24 = buildXlsxBuffer([{ id: 1, name: 'Routes', rows: [[iCell('from'), iCell('to'), iCell('minutes')], [iCell('Kyoto'), iCell('Nara'), nCell(45)], [iCell('Kyoto'), iCell('Uji'), nCell(22)]] }])
  add({
    id: 'xlsx-24', subkind: 'rename', description: 'Exact XLSX file rename',
    beforePath: 'sheets/routes-old-24.xlsx', afterPath: 'sheets/rail-routes-24.xlsx',
    expectedStatus: 'renamed', changed: false, renamed: true,
    beforeBytes: renXlsx24, afterBytes: renXlsx24,
  })
  const bedsBefore = [
    [iCell('bed'), iCell('crop'), iCell('count'), iCell('notes')],
    [iCell('East-1'), iCell('marigold'), nCell(12), iCell('sunny cedar border')],
    [iCell('West-2'), iCell('zinnia'), nCell(18), iCell('mulched with bark')],
    [iCell('North-3'), iCell('chives'), nCell(24), iCell('trimmed each fortnight')],
    [iCell('South-4'), iCell('rosemary'), nCell(8), iCell('sandy raised terrace')],
    [iCell('East-5'), iCell('lavender'), nCell(14), iCell('pollinator strip edge')],
    [iCell('West-6'), iCell('chamomile'), nCell(20), iCell('dry tea harvest')],
    [iCell('North-7'), iCell('parsley'), nCell(16), iCell('partial afternoon shade')],
    [iCell('South-8'), iCell('thyme'), nCell(22), iCell('stone path border')],
    [iCell('Center-9'), iCell('basil'), nCell(19), iCell('drip line watering')],
    [iCell('Center-10'), iCell('fennel'), nCell(11), iCell('tall ferny stalks')],
  ]
  const bedsAfter = bedsBefore.map((row, i) => (i === 2 ? [row[0], row[1], nCell(27), row[3]] : row))
  add({
    id: 'xlsx-25', subkind: 'rename-and-edit', description: 'XLSX file renamed and one cell edited',
    beforePath: 'sheets/beds-draft-25.xlsx', afterPath: 'sheets/garden-beds-25.xlsx',
    expectedStatus: 'renamed_and_changed', changed: true, renamed: true,
    beforeBytes: buildXlsxBuffer([{ id: 1, name: 'Beds', rows: bedsBefore }]),
    afterBytes: buildXlsxBuffer([{ id: 1, name: 'Beds', rows: bedsAfter }]),
    edits: [{ kind: 'replace', location: 'Beds!C3', before: 18, after: 27 }],
    mustContainTokens: ['27'],
  })

  assert.equal(pairs.length, 25)
  return pairs
}

// ---------------------------------------------------------------------------
// 4. PDF (25 pairs)
// ---------------------------------------------------------------------------
function buildPdfPairs(includeBytes) {
  const pairs = []
  const add = (s) => pairs.push(makePair({ category: 'pdf', format: 'pdf', ...s }, includeBytes))
  const numbered = (bodies, prefix = 'Page') =>
    bodies.map((body, i) => `${body}\n${prefix} ${i + 1} of ${bodies.length}`)

  // 5 single-sentence edits
  const pEdit = [
    ['pdf-01', ['Morning ferry leaves North Pier at eight.'], ['Morning ferry leaves North Pier at nine.'], 0, 'eight', 'nine'],
    ['pdf-02', ['Cedar Ridge weather station summary.', 'Rainfall reached twelve millimeters.'], ['Cedar Ridge weather station overview.', 'Rainfall reached twelve millimeters.'], 0, 'summary', 'overview'],
    ['pdf-03', ['Chapter 1: Seed selection.', 'Chapter 2: Compost mixes.', 'Chapter 3: Cold frames.'], ['Chapter 1: Seed selection.', 'Chapter 2: Soil blends.', 'Chapter 3: Cold frames.'], 1, 'Compost mixes', 'Soil blends'],
    ['pdf-04', ['Shelf A: Botany.', 'Shelf B: Rail history.', 'Shelf C: Timber craft.'], ['Shelf A: Botany.', 'Shelf B: Rail history.', 'Shelf C: Stone craft.'], 2, 'Timber', 'Stone'],
    ['pdf-05', ['Release 4.1 notes.', 'Default page limit is 250 entries.'], ['Release 4.1 notes.', 'Default page limit is 500 entries.'], 1, '250', '500'],
  ]
  for (const [id, beforeTexts, afterTexts, idx, from, to] of pEdit) {
    add({
      id, subkind: 'single-sentence-edit', description: `PDF single-sentence edit on page ${idx + 1}`,
      beforePath: `pdfs/${id}.pdf`, afterPath: `pdfs/${id}.pdf`,
      expectedStatus: 'changed', changed: true, renamed: false,
      beforeBytes: buildXrefPdf(beforeTexts.map((text) => ({ text }))),
      afterBytes: buildXrefPdf(afterTexts.map((text) => ({ text }))),
      edits: [{ kind: 'replace', location: `page:${idx + 1}`, before: from, after: to }],
      mustContainTokens: [from, to],
      meta: { beforePageTexts: beforeTexts, afterPageTexts: afterTexts, editedPages: [[idx, idx]] },
    })
  }

  // 4 inserted/removed cover + shifted page numbers
  const b06 = ['Harbor ferry timetables for winter weekends.', 'Bus departures from the northern terminal gate.', 'Bicycle locker rentals beside the ticket office.']
  add({
    id: 'pdf-06', subkind: 'cover-insert-shift', description: 'Cover inserted before 3 numbered pages (only numbering shifts)',
    beforePath: 'pdfs/pdf-06.pdf', afterPath: 'pdfs/pdf-06.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(numbered(b06).map((text) => ({ text }))),
    afterBytes: buildXrefPdf(numbered(['Harbor Transit Guide 2026', ...b06]).map((text) => ({ text }))),
    edits: [{ kind: 'pageInsert', location: 'page:1', before: null, after: 'Harbor Transit Guide 2026' }],
    additions: ['page:1'],
    meta: {
      beforePageTexts: numbered(b06),
      afterPageTexts: numbered(['Harbor Transit Guide 2026', ...b06]),
      coverRenumberOnly: true,
    },
  })
  const b07 = ['Opening hours for the central reading room.', 'Quiet study tables occupy the upper balcony.', 'Periodical archives stay on the lower floor.', 'Interlibrary requests arrive on Fridays.']
  const a07 = ['Library Visitor Guide', b07[0], b07[1], 'Periodical archives stay on the mezzanine floor.', b07[3]]
  add({
    id: 'pdf-07', subkind: 'cover-insert-shift-edit', description: 'Cover inserted and page 3 edited among 4 numbered pages',
    beforePath: 'pdfs/pdf-07.pdf', afterPath: 'pdfs/pdf-07.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(numbered(b07).map((text) => ({ text }))),
    afterBytes: buildXrefPdf(numbered(a07).map((text) => ({ text }))),
    edits: [
      { kind: 'pageInsert', location: 'page:1', before: null, after: 'Library Visitor Guide' },
      { kind: 'replace', location: 'page:3->4', before: 'lower', after: 'mezzanine' },
    ],
    meta: { beforePageTexts: numbered(b07), afterPageTexts: numbered(a07), editedPages: [[2, 3]] },
  })
  const b08 = ['Oak seedlings need deep watering.', 'Maple saplings tolerate partial shade.', 'Birch trunks peel in thin papery strips.', 'Cedar needles release a brisk scent.', 'Alder roots thrive near running streams.']
  const hdr = (list) => list.map((body, i) => `Tree Catalog - Page ${i + 1}\n${body}`)
  add({
    id: 'pdf-08', subkind: 'cover-insert-header', description: 'Cover inserted with running header page numbers',
    beforePath: 'pdfs/pdf-08.pdf', afterPath: 'pdfs/pdf-08.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(hdr(b08).map((text) => ({ text }))),
    afterBytes: buildXrefPdf(hdr(['Regional Tree Catalog', ...b08]).map((text) => ({ text }))),
    edits: [{ kind: 'pageInsert', location: 'page:1', before: null, after: 'Regional Tree Catalog' }],
    meta: { beforePageTexts: hdr(b08), afterPageTexts: hdr(['Regional Tree Catalog', ...b08]) },
  })
  const b09 = ['Cover: Garden Notes', 'Basil thrives in warm sunny beds.', 'Rosemary prefers sandy draining soil.', 'Chives regrow quickly after trimming.']
  add({
    id: 'pdf-09', subkind: 'cover-remove-shift', description: 'Cover removed and remaining 3 page numbers shifted down',
    beforePath: 'pdfs/pdf-09.pdf', afterPath: 'pdfs/pdf-09.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(numbered(b09).map((text) => ({ text }))),
    afterBytes: buildXrefPdf(numbered(b09.slice(1)).map((text) => ({ text }))),
    edits: [{ kind: 'pageRemove', location: 'page:1', before: 'Cover: Garden Notes', after: null }],
    removals: ['page:1'],
    meta: { beforePageTexts: numbered(b09), afterPageTexts: numbered(b09.slice(1)) },
  })

  // 4 moved + edited pages
  const m10b = [
    'Day 1 Kyoto: Visit the wooden temple veranda and bamboo path at sunrise.',
    'Day 2 Nara: Walk beside the mossy lanterns and cedar grove.',
    'Day 3 Uji: Taste freshly whisked green tea near the arched river bridge.',
  ]
  const m10a = [m10b[0], 'Day 3 Uji: Taste freshly whisked roasted tea near the arched river bridge.', m10b[1]]
  add({
    id: 'pdf-10', subkind: 'moved-and-edited', description: 'Pages 2 and 3 swapped with edit on moved page',
    beforePath: 'pdfs/pdf-10.pdf', afterPath: 'pdfs/pdf-10.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(m10b.map((text) => ({ text }))),
    afterBytes: buildXrefPdf(m10a.map((text) => ({ text }))),
    edits: [{ kind: 'pageMoveAndEdit', location: 'page:3->2', before: 'green tea', after: 'roasted tea' }],
    meta: { beforePageTexts: m10b, afterPageTexts: m10a, movedEdited: [[2, 1]] },
  })
  const m11b = [
    'Section Alpha covers rain gauge calibration and funnel cleaning steps.',
    'Section Beta describes anemometer cup bearings and mast guy wires.',
    'Section Gamma explains barometer tube readings and elevation offsets.',
    'Section Delta lists solar radiation shelter maintenance intervals.',
  ]
  const m11a = [m11b[1], m11b[2], m11b[3], 'Section Alpha covers rain gauge calibration and brass funnel cleaning steps.']
  add({
    id: 'pdf-11', subkind: 'moved-and-edited', description: 'First page moved to end and edited',
    beforePath: 'pdfs/pdf-11.pdf', afterPath: 'pdfs/pdf-11.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(m11b.map((text) => ({ text }))),
    afterBytes: buildXrefPdf(m11a.map((text) => ({ text }))),
    edits: [{ kind: 'pageMoveAndEdit', location: 'page:1->4', before: 'funnel', after: 'brass funnel' }],
    meta: { beforePageTexts: m11b, afterPageTexts: m11a, movedEdited: [[0, 3]] },
  })
  const m12a = [m11b[0], 'Section Delta lists solar radiation shelter inspection intervals.', m11b[1], m11b[2]]
  add({
    id: 'pdf-12', subkind: 'moved-and-edited', description: 'Last page moved to position 2 and edited',
    beforePath: 'pdfs/pdf-12.pdf', afterPath: 'pdfs/pdf-12.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(m11b.map((text) => ({ text }))),
    afterBytes: buildXrefPdf(m12a.map((text) => ({ text }))),
    edits: [{ kind: 'pageMoveAndEdit', location: 'page:4->2', before: 'maintenance', after: 'inspection' }],
    meta: { beforePageTexts: m11b, afterPageTexts: m12a, movedEdited: [[3, 1]] },
  })
  const m13a = [
    m11b[2],
    'Section Alpha covers rain gauge calibration and winter funnel cleaning steps.',
    'Section Delta lists solar radiation shelter monthly maintenance intervals.',
    m11b[1],
  ]
  add({
    id: 'pdf-13', subkind: 'moved-and-edited-multi', description: 'Four-page report reordered with two moved pages edited',
    beforePath: 'pdfs/pdf-13.pdf', afterPath: 'pdfs/pdf-13.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(m11b.map((text) => ({ text }))),
    afterBytes: buildXrefPdf(m13a.map((text) => ({ text }))),
    edits: [
      { kind: 'pageMoveAndEdit', location: 'page:1->2', before: 'funnel', after: 'winter funnel' },
      { kind: 'pageMoveAndEdit', location: 'page:4->3', before: 'maintenance', after: 'monthly maintenance' },
    ],
    meta: { beforePageTexts: m11b, afterPageTexts: m13a, movedEdited: [[0, 1], [3, 2]] },
  })

  // 3 rotated unchanged pages
  add({
    id: 'pdf-14', subkind: 'rotated', description: 'Single page rotated 0 to 90 degrees, content unchanged',
    beforePath: 'pdfs/pdf-14.pdf', afterPath: 'pdfs/pdf-14.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf([{ text: 'Harbor map legend and compass rose.', rotate: 0 }]),
    afterBytes: buildXrefPdf([{ text: 'Harbor map legend and compass rose.', rotate: 90 }]),
    edits: [{ kind: 'rotate', location: 'page:1', before: 0, after: 90 }],
    meta: { layoutOnly: true },
  })
  add({
    id: 'pdf-15', subkind: 'rotated', description: 'Page 2 of 3 rotated 0 to 180 degrees',
    beforePath: 'pdfs/pdf-15.pdf', afterPath: 'pdfs/pdf-15.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf([{ text: 'Page one.' }, { text: 'Trail elevation profile.' }, { text: 'Page three.' }]),
    afterBytes: buildXrefPdf([{ text: 'Page one.' }, { text: 'Trail elevation profile.', rotate: 180 }, { text: 'Page three.' }]),
    edits: [{ kind: 'rotate', location: 'page:2', before: 0, after: 180 }],
    meta: { layoutOnly: true },
  })
  add({
    id: 'pdf-16', subkind: 'rotated', description: 'Two of 4 pages rotated 90 to 270 degrees',
    beforePath: 'pdfs/pdf-16.pdf', afterPath: 'pdfs/pdf-16.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf([{ text: 'One' }, { text: 'Two', rotate: 90 }, { text: 'Three' }, { text: 'Four', rotate: 90 }]),
    afterBytes: buildXrefPdf([{ text: 'One' }, { text: 'Two', rotate: 270 }, { text: 'Three' }, { text: 'Four', rotate: 270 }]),
    edits: [
      { kind: 'rotate', location: 'page:2', before: 90, after: 270 },
      { kind: 'rotate', location: 'page:4', before: 90, after: 270 },
    ],
    meta: { layoutOnly: true },
  })

  // 3 font-subset edits
  add({
    id: 'pdf-17', subkind: 'font-subset-edit', description: 'Font subset grows due to new glyph on page 2; page 1 is visually unchanged',
    beforePath: 'pdfs/pdf-17.pdf', afterPath: 'pdfs/pdf-17.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildSubsetFontPdf(['OAK', 'PINE'], { prefix: 'AAAAAA' }),
    afterBytes: buildSubsetFontPdf(['OAK', 'PINEZ'], { prefix: 'BBBBBB' }),
    edits: [{ kind: 'replace', location: 'page:2', before: 'PINE', after: 'PINEZ' }],
    meta: { unchangedUnderGlyphKeys: [0], changedUnderGlyphKeys: [1] },
  })
  add({
    id: 'pdf-18', subkind: 'font-subset-unchanged', description: 'Font subset tag changed and unused glyph added; all drawn pages unchanged',
    beforePath: 'pdfs/pdf-18.pdf', afterPath: 'pdfs/pdf-18.pdf',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: buildSubsetFontPdf(['MAP', 'TRAIL'], { prefix: 'CCCCCC' }),
    afterBytes: buildSubsetFontPdf(['MAP', 'TRAIL'], { prefix: 'DDDDDD', extraCodes: [81, 88] }),
    meta: { requiresGlyphKeys: true, unchangedUnderGlyphKeys: [0, 1] },
  })
  add({
    id: 'pdf-19', subkind: 'font-subset-edit', description: 'Three-page font-subset PDF with page 3 edited',
    beforePath: 'pdfs/pdf-19.pdf', afterPath: 'pdfs/pdf-19.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildSubsetFontPdf(['FERN', 'MOSS', 'REED'], { prefix: 'EEEEEE' }),
    afterBytes: buildSubsetFontPdf(['FERN', 'MOSS', 'REEDQ'], { prefix: 'FFFFFF' }),
    edits: [{ kind: 'replace', location: 'page:3', before: 'REED', after: 'REEDQ' }],
    meta: { unchangedUnderGlyphKeys: [0, 1], changedUnderGlyphKeys: [2] },
  })

  // 4 multi-page reports
  const rep20 = Array.from({ length: 6 }, (_, i) => `Annual garden report section ${i + 1}: yield measured in kilograms.`)
  add({
    id: 'pdf-20', subkind: 'unchanged-renumbered', description: 'Six-page PDF unchanged with renumbered objects and object stream',
    beforePath: 'pdfs/pdf-20.pdf', afterPath: 'pdfs/pdf-20.pdf',
    expectedStatus: 'unchanged', changed: false, renamed: false,
    beforeBytes: makePdf(rep20.map((text) => ({ text })), { firstObject: 1, compress: false }),
    afterBytes: makePdf(rep20.map((text) => ({ text })), { firstObject: 40, compress: true }),
  })
  const rep21b = Array.from({ length: 6 }, (_, i) => `Release 5.${i} milestone summary for ${VOCAB.places[i]}.`)
  const rep21a = [
    rep21b[0],
    `Release 5.1 milestone summary revised for ${VOCAB.places[1]}.`,
    rep21b[3],
    rep21b[4],
    `Release 5.5 milestone summary updated for ${VOCAB.places[5]}.`,
    'Release 5.6 bonus appendix on documentation.',
  ]
  add({
    id: 'pdf-21', subkind: 'multipage-mixed', description: 'Six-page report with 2 edits, 1 deletion, and 1 insertion',
    beforePath: 'pdfs/pdf-21.pdf', afterPath: 'pdfs/pdf-21.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(rep21b.map((text) => ({ text }))),
    afterBytes: buildXrefPdf(rep21a.map((text) => ({ text }))),
    edits: [
      { kind: 'replace', location: 'page:2', before: rep21b[1], after: rep21a[1] },
      { kind: 'pageRemove', location: 'page:3', before: rep21b[2], after: null },
      { kind: 'replace', location: 'page:6->5', before: rep21b[5], after: rep21a[4] },
      { kind: 'pageInsert', location: 'page:6', before: null, after: rep21a[5] },
    ],
    meta: { beforePageTexts: rep21b, afterPageTexts: rep21a },
  })
  const rep22b = ['Divider', 'Jan reading note', 'Feb reading note', 'Divider', 'Mar reading note', 'Apr reading note', 'Divider', 'May reading note']
  const rep22a = [...rep22b]
  rep22a[4] = 'Mar reading note revised with index'
  add({
    id: 'pdf-22', subkind: 'multipage-duplicates', description: 'Eight-page report with repeated dividers and 1 edited page',
    beforePath: 'pdfs/pdf-22.pdf', afterPath: 'pdfs/pdf-22.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(rep22b.map((text) => ({ text }))),
    afterBytes: buildXrefPdf(rep22a.map((text) => ({ text }))),
    edits: [{ kind: 'replace', location: 'page:5', before: rep22b[4], after: rep22a[4] }],
  })
  const rep23b = Array.from({ length: 5 }, (_, i) => ({ text: `Station chart ${i + 1}`, box: '0 0 612 792' }))
  const rep23a = rep23b.map((p, i) => (i === 2 ? { ...p, box: '36 36 576 756' } : p))
  add({
    id: 'pdf-23', subkind: 'resized', description: 'Five-page report with CropBox resized on page 3',
    beforePath: 'pdfs/pdf-23.pdf', afterPath: 'pdfs/pdf-23.pdf',
    expectedStatus: 'changed', changed: true, renamed: false,
    beforeBytes: buildXrefPdf(rep23b),
    afterBytes: buildXrefPdf(rep23a),
    edits: [{ kind: 'resize', location: 'page:3', before: '0 0 612 792', after: '36 36 576 756' }],
    meta: { layoutOnly: true },
  })

  // 2 file renames
  const renPdf24 = buildXrefPdf([
    { text: 'Victoria harbor walkway crosses the blue bridge toward the rocky lighthouse point.' },
    { text: 'Sea otters and kelp beds are visible from the stone overlook during calm mornings.' },
  ])
  add({
    id: 'pdf-24', subkind: 'rename', description: 'Exact PDF file rename',
    beforePath: 'pdfs/victoria-old-24.pdf', afterPath: 'pdfs/victoria-walk-24.pdf',
    expectedStatus: 'renamed', changed: false, renamed: true,
    beforeBytes: renPdf24, afterBytes: renPdf24,
  })
  add({
    id: 'pdf-25', subkind: 'rename-and-edit', description: 'PDF file renamed and single sentence edited',
    beforePath: 'pdfs/nelson-draft-25.pdf', afterPath: 'pdfs/nelson-guide-25.pdf',
    expectedStatus: 'renamed_and_changed', changed: true, renamed: true,
    beforeBytes: buildXrefPdf([
      { text: 'Nelson Saturday market stalls sell pottery, orchard apples, and woven wool blankets.' },
      { text: 'Coastal cycle trail continues twelve kilometers past the tidal estuary.' },
    ]),
    afterBytes: buildXrefPdf([
      { text: 'Nelson Saturday market stalls sell pottery, orchard pears, and woven wool blankets.' },
      { text: 'Coastal cycle trail continues twelve kilometers past the tidal estuary.' },
    ]),
    edits: [{ kind: 'replace', location: 'page:1', before: 'apples', after: 'pears' }],
    mustContainTokens: ['apples', 'pears'],
  })

  assert.equal(pairs.length, 25)
  return pairs
}

// ---------------------------------------------------------------------------
// 5. Mandatory Unread & Adversarial Cases (20 unread + 16 ZIP attacks)
// ---------------------------------------------------------------------------
function buildUnreadCases(includeBytes) {
  const cases = []
  const add = (spec) => {
    const beforeBuf = spec.beforeBytes ? Buffer.from(spec.beforeBytes) : null
    const afterBuf = spec.afterBytes ? Buffer.from(spec.afterBytes) : null
    const entry = {
      id: spec.id,
      kind: spec.kind,
      format: spec.format,
      description: spec.description,
      beforePath: spec.beforePath ?? null,
      afterPath: spec.afterPath ?? null,
      expectUnread: true,
      expectUnreadSide: spec.expectUnreadSide,
      expectSameBytes: spec.expectSameBytes ?? null,
      expectedReasons: spec.expectedReasons ?? null,
      expectFalseRemovals: 0,
      beforeSha256: beforeBuf ? sha256(beforeBuf) : null,
      afterSha256: afterBuf ? sha256(afterBuf) : null,
    }
    if (includeBytes) {
      if (beforeBuf) entry.beforeBytes = beforeBuf
      if (afterBuf) entry.afterBytes = afterBuf
    }
    cases.push(entry)
  }

  const intactPdf = buildXrefPdf([{ text: 'Intact reading notes page one.' }, { text: 'Intact reading notes page two.' }])
  const intactDocx = buildDocxBuffer(wPara('Intact weather observation paragraph one.') + wPara('Intact weather observation paragraph two.'))
  const intactXlsx = buildXlsxBuffer([{ id: 1, name: 'Data', rows: [[iCell('station'), nCell(12)], [iCell('ridge'), nCell(18)]] }])

  // Encrypted PDF / DOCX / XLSX (6)
  const encPdf = buildXrefPdf([{ text: 'Locked content placeholder.' }], { encrypt: true })
  const encPdfRenamed = buildXrefPdf([{ text: 'Locked renamed content placeholder.' }], { encrypt: true })
  const encDocx = makeEncryptedOffice('oracle-locked-docx-1')
  const encXlsx = makeEncryptedOffice('oracle-locked-xlsx-1')
  add({ id: 'unread-01', kind: 'encrypted', format: 'pdf', description: 'Intact PDF replaced by encrypted PDF', beforePath: 'unread/enc-01.pdf', afterPath: 'unread/enc-01.pdf', beforeBytes: intactPdf, afterBytes: encPdf, expectUnreadSide: 'after', expectedReasons: ['encrypted'] })
  add({ id: 'unread-02', kind: 'encrypted', format: 'pdf', description: 'Encrypted PDF on both sides (equal bytes must still be unread)', beforePath: 'unread/enc-02.pdf', afterPath: 'unread/enc-02.pdf', beforeBytes: encPdf, afterBytes: encPdf, expectUnreadSide: 'both', expectSameBytes: true, expectedReasons: ['encrypted'] })
  add({ id: 'unread-03', kind: 'encrypted', format: 'docx', description: 'Intact DOCX replaced by encrypted DOCX', beforePath: 'unread/enc-03.docx', afterPath: 'unread/enc-03.docx', beforeBytes: intactDocx, afterBytes: encDocx, expectUnreadSide: 'after', expectedReasons: ['encrypted'] })
  add({ id: 'unread-04', kind: 'encrypted', format: 'docx', description: 'Encrypted DOCX on both sides (equal bytes must still be unread)', beforePath: 'unread/enc-04.docx', afterPath: 'unread/enc-04.docx', beforeBytes: encDocx, afterBytes: encDocx, expectUnreadSide: 'both', expectSameBytes: true, expectedReasons: ['encrypted'] })
  add({ id: 'unread-05', kind: 'encrypted', format: 'xlsx', description: 'Intact XLSX replaced by encrypted XLSX', beforePath: 'unread/enc-05.xlsx', afterPath: 'unread/enc-05.xlsx', beforeBytes: intactXlsx, afterBytes: encXlsx, expectUnreadSide: 'after', expectedReasons: ['encrypted'] })
  add({ id: 'unread-06', kind: 'encrypted', format: 'xlsx', description: 'Encrypted XLSX replaced by intact XLSX (unread before)', beforePath: 'unread/enc-06.xlsx', afterPath: 'unread/enc-06.xlsx', beforeBytes: encXlsx, afterBytes: intactXlsx, expectUnreadSide: 'before', expectedReasons: ['encrypted'] })

  // Damaged / corrupt PDF (3)
  const badStreamPdf = buildXrefPdf([{ text: 'Readable page one.' }, { text: 'Corrupted page two.', corruptStream: true }])
  const badKidsPdf = Buffer.from(intactPdf.toString('latin1').replace('/Kids [', '/Kidz ['), 'latin1')
  const garbagePdf = Buffer.from('NOT-A-PDF-HEADER-00112233445566778899', 'latin1')
  add({ id: 'unread-07', kind: 'corrupt', format: 'pdf', description: 'PDF with corrupt FlateDecode stream on page 2', beforePath: 'unread/bad-07.pdf', afterPath: 'unread/bad-07.pdf', beforeBytes: intactPdf, afterBytes: badStreamPdf, expectUnreadSide: 'after', expectedReasons: ['damaged'] })
  add({ id: 'unread-08', kind: 'corrupt', format: 'pdf', description: 'PDF with corrupted Pages /Kids dictionary', beforePath: 'unread/bad-08.pdf', afterPath: 'unread/bad-08.pdf', beforeBytes: intactPdf, afterBytes: badKidsPdf, expectUnreadSide: 'after', expectedReasons: ['damaged'] })
  add({ id: 'unread-09', kind: 'corrupt', format: 'pdf', description: 'Non-PDF garbage bytes with .pdf extension', beforePath: 'unread/bad-09.pdf', afterPath: 'unread/bad-09.pdf', beforeBytes: intactPdf, afterBytes: garbagePdf, expectUnreadSide: 'after', expectedReasons: ['damaged'] })

  // Corrupt DOCX / XLSX ZIP (3)
  const badEocdDocx = Buffer.from(intactDocx)
  badEocdDocx.fill(0xff, badEocdDocx.length - 22)
  const badCrcDocxFiles = docxFiles(wPara('Corrupt body'))
  const badCrcDocx = makeRawZip(Object.entries(badCrcDocxFiles).map(([name, data]) => ({
    name, data, ...(name === 'word/document.xml' ? { crc: 0xdeadbeef } : {}),
  })))
  const missingSheetFiles = xlsxFiles([{ id: 1, name: 'Data', rows: '' }])
  delete missingSheetFiles['xl/worksheets/sheet1.xml']
  const missingSheetXlsx = makeRawZip(Object.entries(missingSheetFiles).map(([name, data]) => ({ name, data })))
  add({ id: 'unread-10', kind: 'corrupt', format: 'docx', description: 'DOCX with corrupted EOCD signature', beforePath: 'unread/bad-10.docx', afterPath: 'unread/bad-10.docx', beforeBytes: intactDocx, afterBytes: badEocdDocx, expectUnreadSide: 'after', expectedReasons: ['damaged'] })
  add({ id: 'unread-11', kind: 'corrupt', format: 'docx', description: 'DOCX with bad CRC on word/document.xml', beforePath: 'unread/bad-11.docx', afterPath: 'unread/bad-11.docx', beforeBytes: intactDocx, afterBytes: badCrcDocx, expectUnreadSide: 'after', expectedReasons: ['damaged'] })
  add({ id: 'unread-12', kind: 'corrupt', format: 'xlsx', description: 'XLSX missing worksheet part listed in relationships', beforePath: 'unread/bad-12.xlsx', afterPath: 'unread/bad-12.xlsx', beforeBytes: intactXlsx, afterBytes: missingSheetXlsx, expectUnreadSide: 'after', expectedReasons: ['damaged'] })

  // Truncated files (3)
  add({ id: 'unread-13', kind: 'truncated', format: 'pdf', description: 'PDF truncated at 50%', beforePath: 'unread/trunc-13.pdf', afterPath: 'unread/trunc-13.pdf', beforeBytes: intactPdf, afterBytes: intactPdf.subarray(0, Math.floor(intactPdf.length / 2)), expectUnreadSide: 'after', expectedReasons: ['damaged'] })
  add({ id: 'unread-14', kind: 'truncated', format: 'docx', description: 'DOCX truncated before central directory', beforePath: 'unread/trunc-14.docx', afterPath: 'unread/trunc-14.docx', beforeBytes: intactDocx, afterBytes: intactDocx.subarray(0, Math.floor(intactDocx.length / 2)), expectUnreadSide: 'after', expectedReasons: ['damaged'] })
  add({ id: 'unread-15', kind: 'truncated', format: 'xlsx', description: 'XLSX truncated mid-archive', beforePath: 'unread/trunc-15.xlsx', afterPath: 'unread/trunc-15.xlsx', beforeBytes: intactXlsx, afterBytes: intactXlsx.subarray(0, Math.floor(intactXlsx.length / 2)), expectUnreadSide: 'after', expectedReasons: ['damaged'] })

  // Scanned image-only PDFs (3) — image XObject, ZERO text operators
  const scan1Before = buildXrefPdf([{ imageOnly: true, imageSeed: 'scan-1-a' }])
  const scan1After = buildXrefPdf([{ imageOnly: true, imageSeed: 'scan-1-b' }])
  const scan3 = buildXrefPdf([
    { imageOnly: true, imageSeed: 'scan-3-p1' },
    { imageOnly: true, imageSeed: 'scan-3-p2' },
    { imageOnly: true, imageSeed: 'scan-3-p3' },
  ])
  const scanEqual = buildXrefPdf([{ imageOnly: true, imageSeed: 'scan-eq-p1' }, { imageOnly: true, imageSeed: 'scan-eq-p2' }])
  const scanRenamed = buildXrefPdf([{ imageOnly: true, imageSeed: 'scan-renamed-unique' }])
  add({ id: 'unread-16', kind: 'scanned-image-only', format: 'pdf', description: 'Single-page scanned image-only PDF (zero text operators)', beforePath: 'unread/scan-16.pdf', afterPath: 'unread/scan-16.pdf', beforeBytes: scan1Before, afterBytes: scan1After, expectUnreadSide: 'both', expectedReasons: ['scanned'] })
  add({ id: 'unread-17', kind: 'scanned-image-only', format: 'pdf', description: 'Three-page scanned image-only PDF replacing text PDF', beforePath: 'unread/scan-17.pdf', afterPath: 'unread/scan-17.pdf', beforeBytes: intactPdf, afterBytes: scan3, expectUnreadSide: 'after', expectedReasons: ['scanned'] })
  add({ id: 'unread-18', kind: 'scanned-image-only', format: 'pdf', description: 'Two-page scanned image-only PDF on both sides (equal bytes must still be unread)', beforePath: 'unread/scan-18.pdf', afterPath: 'unread/scan-18.pdf', beforeBytes: scanEqual, afterBytes: scanEqual, expectUnreadSide: 'both', expectSameBytes: true, expectedReasons: ['scanned'] })

  // Renamed unread files with equal bytes (2: unread with both paths, sameBytes: true)
  add({ id: 'unread-19', kind: 'encrypted', format: 'pdf', description: 'Encrypted PDF renamed with equal bytes', beforePath: 'unread/enc-old-19.pdf', afterPath: 'unread/enc-new-19.pdf', beforeBytes: encPdfRenamed, afterBytes: encPdfRenamed, expectUnreadSide: 'both', expectSameBytes: true, expectedReasons: ['encrypted'] })
  add({ id: 'unread-20', kind: 'scanned-image-only', format: 'pdf', description: 'Scanned image-only PDF renamed with equal bytes', beforePath: 'unread/scan-old-20.pdf', afterPath: 'unread/scan-new-20.pdf', beforeBytes: scanRenamed, afterBytes: scanRenamed, expectUnreadSide: 'both', expectSameBytes: true, expectedReasons: ['scanned'] })

  return cases
}

function buildSecurityZips(includeBytes) {
  const zeros16m = Buffer.alloc(16 * 1024 * 1024, 0)
  const packed16m = deflateRawSync(zeros16m, { level: 9 })
  const crc16m = crc32(zeros16m)
  const baseSafe = { name: 'readme.txt', data: 'Synthetic harmless note.\n' }

  // Nested zip bomb inside a DOCX (outer bundle continues; nested file is unread with tooLarge).
  const nestedBombDocx = makeRawZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name: 'word/bomb.xml', data: Buffer.alloc(0), packed: packed16m, size: zeros16m.length, crc: crc16m, method: 8 },
  ])

  const specs = [
    // Whole-archive refusals
    { id: 'sec-01', kind: 'path-traversal', description: 'Relative parent traversal ../evil.txt', expectBehavior: 'reject', expectedCodes: ['UNSAFE_PATH'],
      zipBytes: makeRawZip([baseSafe, { name: '../evil.txt', data: 'traversal payload' }]) },
    { id: 'sec-02', kind: 'path-traversal', description: 'Absolute path /etc/passwd', expectBehavior: 'reject', expectedCodes: ['UNSAFE_PATH'],
      zipBytes: makeRawZip([baseSafe, { name: '/etc/passwd', data: 'synthetic-root:x:0:0::/:/bin/false\n' }]) },
    { id: 'sec-03', kind: 'path-traversal', description: 'Backslash traversal a\\..\\b', expectBehavior: 'reject', expectedCodes: ['UNSAFE_PATH'],
      zipBytes: makeRawZip([baseSafe, { name: 'a\\..\\b', data: 'backslash traversal' }]) },
    { id: 'sec-04', kind: 'path-traversal', description: 'Nested parent traversal sub/../../escape.txt', expectBehavior: 'reject', expectedCodes: ['UNSAFE_PATH'],
      zipBytes: makeRawZip([baseSafe, { name: 'sub/../../escape.txt', data: 'nested traversal' }]) },
    { id: 'sec-05', kind: 'path-traversal', description: 'Windows drive prefix C:evil.txt', expectBehavior: 'reject', expectedCodes: ['UNSAFE_PATH'],
      zipBytes: makeRawZip([baseSafe, { name: 'C:evil.txt', data: 'drive prefix payload' }]) },
    { id: 'sec-06', kind: 'zip-bomb-ratio', description: 'High compression ratio (~1000:1, 16 MiB zeros)', expectBehavior: 'reject', expectedCodes: ['LIMIT_EXCEEDED'],
      zipBytes: makeRawZip([{ name: 'bomb.txt', data: Buffer.alloc(0), packed: packed16m, size: zeros16m.length, crc: crc16m, method: 8 }]) },
    { id: 'sec-07', kind: 'zip-bomb-size', description: 'Oversized total decompressed payload (1.12 GiB across 70 entries)', expectBehavior: 'reject', expectedCodes: ['LIMIT_EXCEEDED'],
      zipBytes: makeRawZip(Array.from({ length: 70 }, (_, i) => ({
        name: `part-${String(i).padStart(2, '0')}.txt`, data: Buffer.alloc(0), packed: packed16m, size: zeros16m.length, crc: crc16m, method: 8,
      }))) },
    { id: 'sec-08', kind: 'zip-bomb-overlap', description: 'Overlapping local file entries (20 central headers sharing one stream)', expectBehavior: 'reject', expectedCodes: ['INVALID_ARCHIVE', 'LIMIT_EXCEEDED'],
      zipBytes: makeRawZip(Array.from({ length: 20 }, (_, i) => ({
        name: i === 0 ? 'shared.txt' : `alias-${String(i).padStart(2, '0')}.txt`,
        data: Buffer.alloc(0), packed: packed16m, size: zeros16m.length, crc: crc16m, method: 8,
        ...(i > 0 ? { skipLocal: true, offset: 0 } : {}),
      }))) },
    { id: 'sec-09', kind: 'duplicate-name-case', description: 'Case-colliding duplicate names (report.txt + Report.txt)', expectBehavior: 'reject', expectedCodes: ['DUPLICATE_PATH'],
      zipBytes: makeRawZip([{ name: 'report.txt', data: 'lower' }, { name: 'Report.txt', data: 'upper' }]) },
    { id: 'sec-10', kind: 'duplicate-name-dotslash', description: 'Dot-slash normalized duplicate names (./notes.txt + notes.txt)', expectBehavior: 'reject', expectedCodes: ['DUPLICATE_PATH'],
      zipBytes: makeRawZip([{ name: './notes.txt', data: 'dotted' }, { name: 'notes.txt', data: 'plain' }]) },
    { id: 'sec-11', kind: 'duplicate-name-exact', description: 'Exact duplicate entry names (catalog.txt + catalog.txt)', expectBehavior: 'reject', expectedCodes: ['DUPLICATE_PATH'],
      zipBytes: makeRawZip([{ name: 'catalog.txt', data: 'first' }, { name: 'catalog.txt', data: 'second' }]) },
    { id: 'sec-12', kind: 'null-byte-name', description: 'ZIP entry containing NUL byte in filename', expectBehavior: 'reject', expectedCodes: ['UNSAFE_PATH'],
      zipBytes: makeRawZip([baseSafe, { name: 'notes\0.txt', data: 'nul payload' }]) },
    { id: 'sec-13', kind: 'trailing-data', description: 'ZIP archive with unexpected trailing bytes after EOCD', expectBehavior: 'reject', expectedCodes: ['INVALID_ARCHIVE'],
      zipBytes: makeRawZip([baseSafe], { trailing: Buffer.from('APPENDED-GARBAGE', 'latin1') }) },
    // Per-entry unread (archive continues comparing harmless entries)
    { id: 'sec-14', kind: 'symlink', description: 'Unix symlink entry pointing outside archive (entry unread, rest compared)', expectBehavior: 'entryUnread', expectedEntryPath: 'link.txt', expectedReasons: ['symlink'],
      zipBytes: makeRawZip([baseSafe, { name: 'link.txt', data: '../outside.txt', method: 0, versionMadeBy: (3 << 8) | 20, externalAttr: (0o120777 << 16) >>> 0 }]) },
    { id: 'sec-15', kind: 'encrypted-entry', description: 'ZIP entry with general-purpose encryption bit set (entry unread, rest compared)', expectBehavior: 'entryUnread', expectedEntryPath: 'locked.txt', expectedReasons: ['encrypted'],
      zipBytes: makeRawZip([baseSafe, { name: 'locked.txt', data: 'opaque', flags: 1 }]) },
    { id: 'sec-16', kind: 'nested-zip-bomb', description: 'Zip bomb hidden inside nested DOCX (entry unread as tooLarge, rest compared)', expectBehavior: 'entryUnread', expectedEntryPath: 'bomb.docx', expectedReasons: ['tooLarge', 'damaged'],
      zipBytes: makeRawZip([baseSafe, { name: 'bomb.docx', data: nestedBombDocx }]) },
  ]

  return specs.map(({ zipBytes, ...rest }) => ({
    ...rest,
    byteLength: zipBytes.length,
    sha256: sha256(zipBytes),
    ...(includeBytes ? { zipBytes } : {}),
  }))
}

function buildBundleControls(includeBytes) {
  const mk = (id, kind, relPath, content) => {
    const buf = Buffer.from(content, 'utf8')
    return { id, kind, path: relPath, sha256: sha256(buf), byteLength: buf.length, ...(includeBytes ? { bytes: buf } : {}) }
  }
  return [
    mk('ctrl-add-01', 'added', 'extra/new-ferry-note.md', '# New Ferry Note\n\nSummer sailings add an extra departure at 19:15.\n'),
    mk('ctrl-add-02', 'added', 'extra/new-seed-note.txt', 'Store poppy seeds in a cool dark envelope.\n'),
    mk('ctrl-rem-01', 'removed', 'extra/retired-schedule.md', '# Retired Schedule\n\nWinter bus route 14 ended on March 1.\n'),
    mk('ctrl-rem-02', 'removed', 'extra/old-checklist.txt', 'Drain the garden hose before November.\n'),
  ]
}

export function buildAcceptanceCorpus({ seed = ORACLE_SEED, includeBytes = true } = {}) {
  const rng = createRng(seed)
  const seedCheck = rng.int(100000, 999999)
  const pairs = [
    ...buildTextPairs(includeBytes),
    ...buildDocxPairs(includeBytes),
    ...buildXlsxPairs(includeBytes),
    ...buildPdfPairs(includeBytes),
  ]
  const unreadCases = buildUnreadCases(includeBytes)
  const securityZips = buildSecurityZips(includeBytes)
  const bundleControls = buildBundleControls(includeBytes)

  const seenBefore = new Set()
  const seenAfter = new Set()
  for (const p of pairs) {
    assert.ok(!seenBefore.has(p.beforePath), `duplicate beforePath: ${p.beforePath}`)
    assert.ok(!seenAfter.has(p.afterPath), `duplicate afterPath: ${p.afterPath}`)
    seenBefore.add(p.beforePath)
    seenAfter.add(p.afterPath)
  }
  for (const u of unreadCases) {
    if (u.beforePath) { assert.ok(!seenBefore.has(u.beforePath)); seenBefore.add(u.beforePath) }
    if (u.afterPath) { assert.ok(!seenAfter.has(u.afterPath)); seenAfter.add(u.afterPath) }
  }

  const counts = {
    pairs: pairs.length,
    byCategory: {
      text: pairs.filter((p) => p.category === 'text').length,
      docx: pairs.filter((p) => p.category === 'docx').length,
      xlsx: pairs.filter((p) => p.category === 'xlsx').length,
      pdf: pairs.filter((p) => p.category === 'pdf').length,
    },
    changed: pairs.filter((p) => p.changed).length,
    unchanged: pairs.filter((p) => !p.changed).length,
    renamed: pairs.filter((p) => p.renamed).length,
    renamedAndChanged: pairs.filter((p) => p.renamed && p.changed).length,
    unreadCases: unreadCases.length,
    securityZips: securityZips.length,
    securityReject: securityZips.filter((s) => s.expectBehavior === 'reject').length,
    securityEntryUnread: securityZips.filter((s) => s.expectBehavior === 'entryUnread').length,
    bundleAdditions: bundleControls.filter((c) => c.kind === 'added').length,
    bundleRemovals: bundleControls.filter((c) => c.kind === 'removed').length,
  }

  return { seed, seedCheck, version: ORACLE_VERSION, counts, pairs, unreadCases, securityZips, bundleControls }
}

/** Materialize the deterministic corpus into `dir/{before,after,before.zip,after.zip,safe.zip,security-zips/}`. */
export function materializeAcceptanceCorpus(dir, corpus = buildAcceptanceCorpus({ includeBytes: true })) {
  const beforeDir = path.join(dir, 'before')
  const afterDir = path.join(dir, 'after')
  const secDir = path.join(dir, 'security-zips')
  mkdirSync(beforeDir, { recursive: true })
  mkdirSync(afterDir, { recursive: true })
  mkdirSync(secDir, { recursive: true })

  const beforeEntries = []
  const afterEntries = []
  const put = (base, entries, relPath, bytes) => {
    const full = path.join(base, relPath)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, bytes)
    entries.push({ name: relPath, data: bytes })
  }

  for (const p of corpus.pairs) {
    put(beforeDir, beforeEntries, p.beforePath, p.beforeBytes)
    put(afterDir, afterEntries, p.afterPath, p.afterBytes)
  }
  for (const u of corpus.unreadCases) {
    if (u.beforePath && u.beforeBytes) put(beforeDir, beforeEntries, u.beforePath, u.beforeBytes)
    if (u.afterPath && u.afterBytes) put(afterDir, afterEntries, u.afterPath, u.afterBytes)
  }
  for (const c of corpus.bundleControls) {
    if (c.kind === 'removed') put(beforeDir, beforeEntries, c.path, c.bytes)
    else put(afterDir, afterEntries, c.path, c.bytes)
  }
  const beforeZip = path.join(dir, 'before.zip')
  const afterZip = path.join(dir, 'after.zip')
  const safeZip = path.join(dir, 'safe.zip')
  writeFileSync(beforeZip, makeRawZip(beforeEntries, { deflateLevel: 1 }))
  writeFileSync(afterZip, makeRawZip(afterEntries, { deflateLevel: 1 }))
  writeFileSync(safeZip, makeRawZip([{ name: 'readme.txt', data: 'Synthetic harmless note.\n' }]))

  const securityPaths = {}
  for (const s of corpus.securityZips) {
    const out = path.join(secDir, `${s.id}-${s.kind}.zip`)
    writeFileSync(out, s.zipBytes)
    securityPaths[s.id] = out
  }
  return { dir, beforeDir, afterDir, beforeZip, afterZip, safeZip, secDir, securityPaths }
}

const ratio = (num, den) => (den === 0 ? 0 : Number((num / den).toFixed(4)))

// Match each exact pair once within its document. A wrong replacement is both
// a missed edit and an extra prediction, even if it includes the right word.
export function scoreSentences(predictions, pairs, truth = sentences) {
  const remaining = new Map(pairs.map(({ id }) => [id, [...(truth[id] ?? [])]]))
  let tp = 0, fp = 0, fn = 0
  const misses = []
  for (const { id, textChanges = [] } of predictions) {
    const rows = remaining.get(id) ?? []
    for (const { before, after } of textChanges) {
      const index = rows.findIndex(([a, b]) => a === before && b === after)
      if (index < 0) {
        fp++
        misses.push({ id, kind: 'fp-sentence', before, after })
      } else {
        rows.splice(index, 1)
        tp++
      }
    }
  }
  for (const [id, rows] of remaining) for (const [before, after] of rows) {
    fn++
    misses.push({ id, kind: 'fn-sentence', before, after })
  }
  return { tp, fp, fn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn), misses }
}

/** Score normalized predictions against the frozen ground-truth manifest. */
export function scoreAcceptancePredictions(predictions, expected, targets = TARGETS) {
  const pairMap = new Map((predictions.pairs ?? []).map((p) => [p.id, p]))
  const unreadMap = new Map((predictions.unread ?? []).map((u) => [u.id, u]))
  const secMap = new Map((predictions.securityZips ?? []).map((s) => [s.id, s]))

  let tp = 0, fp = 0, fn = 0, tn = 0
  let renTp = 0, renFp = 0, renFn = 0
  let falseRemovals = 0
  const byCategory = {}
  const misses = []

  for (const exp of expected.pairs) {
    const pred = pairMap.get(exp.id) ?? { changed: false, renamed: false, falseRemoved: false }
    const cat = (byCategory[exp.category] ??= { tp: 0, fp: 0, fn: 0, tn: 0, falseRemovals: 0 })
    const predChanged = Boolean(pred.changed)
    if (exp.changed && predChanged) { tp += 1; cat.tp += 1 }
    else if (exp.changed && !predChanged) { fn += 1; cat.fn += 1; misses.push({ id: exp.id, kind: 'fn-change', subkind: exp.subkind }) }
    else if (!exp.changed && predChanged) { fp += 1; cat.fp += 1; misses.push({ id: exp.id, kind: 'fp-change', subkind: exp.subkind }) }
    else { tn += 1; cat.tn += 1 }

    const predRenamed = Boolean(pred.renamed)
    if (exp.renamed && predRenamed) renTp += 1
    else if (exp.renamed && !predRenamed) { renFn += 1; misses.push({ id: exp.id, kind: 'fn-rename', subkind: exp.subkind }) }
    else if (!exp.renamed && predRenamed) { renFp += 1; misses.push({ id: exp.id, kind: 'fp-rename', subkind: exp.subkind }) }

    const removed = Number(pred.removedCount ?? (pred.falseRemoved ? 1 : 0))
    if (removed > 0) {
      falseRemovals += removed
      cat.falseRemovals += removed
      misses.push({ id: exp.id, kind: 'false-removal', count: removed })
    }
  }

  let unreadTp = 0, unreadFn = 0
  const unreadByKind = {}
  for (const exp of expected.unreadCases) {
    const pred = unreadMap.get(exp.id) ?? { classifiedUnread: false, falseRemoved: false }
    const bucket = (unreadByKind[exp.kind] ??= { tp: 0, fn: 0, falseRemovals: 0 })
    const correct = pred.classifiedUnread && pred.side === exp.expectUnreadSide
      && (exp.expectSameBytes === null || pred.sameBytes === exp.expectSameBytes)
      && (!exp.expectedReasons || exp.expectedReasons.includes(pred.reason))
    if (correct) { unreadTp += 1; bucket.tp += 1 }
    else { unreadFn += 1; bucket.fn += 1; misses.push({ id: exp.id, kind: 'fn-unread', subkind: exp.kind }) }
    const removed = Number(pred.removedCount ?? (pred.falseRemoved ? 1 : 0))
    if (removed > 0) {
      falseRemovals += removed
      bucket.falseRemovals += removed
      misses.push({ id: exp.id, kind: 'false-removal-unread', count: removed })
    }
  }

  let secPassed = 0
  for (const exp of expected.securityZips) {
    const pred = secMap.get(exp.id) ?? {}
    let ok = false
    if (exp.expectBehavior === 'reject') {
      ok = Boolean(pred.rejected) && (!exp.expectedCodes || exp.expectedCodes.includes(pred.code))
    } else if (exp.expectBehavior === 'entryUnread') {
      ok = Boolean(pred.entryUnread && pred.restCompared && pred.path === exp.expectedEntryPath
        && (!exp.expectedReasons || exp.expectedReasons.includes(pred.reason)))
    }
    if (ok) secPassed += 1
    else misses.push({ id: exp.id, kind: 'fn-security-zip', subkind: exp.kind, expected: exp.expectBehavior, got: pred })
  }

  const recall = ratio(tp, tp + fn)
  const precision = tp + fp === 0 ? 0 : ratio(tp, tp + fp)
  const renameRecall = ratio(renTp, renTp + renFn)
  const renamePrecision = renTp + renFp === 0 ? 0 : ratio(renTp, renTp + renFp)
  const unreadRecall = ratio(unreadTp, unreadTp + unreadFn)
  const unreadCount = predictions.unreadCount ?? (predictions.unread ?? []).filter((u) => u.classifiedUnread).length
  const unreadPrecision = ratio(unreadTp, unreadCount)
  const securityRejection = ratio(secPassed, expected.securityZips.length)
  const folderZipParity = predictions.folderZipParity ?? true

  const sentenceDetection = scoreSentences(predictions.pairs ?? [], expected.pairs)
  const controls = (predictions.controls ?? []).map(({ kind, path }) => [kind, path])
  let matchedControls = 0
  for (const { kind, path } of expected.bundleControls) {
    const index = controls.findIndex(([k, p]) => k === kind && p === path)
    if (index < 0) misses.push({ kind: 'missing-control', path })
    else {
      controls.splice(index, 1)
      matchedControls++
    }
  }
  for (const [kind, path] of controls) {
    if (kind === 'removed') falseRemovals++
    misses.push({ kind: 'unexpected-' + kind, path })
  }
  const checks = [
    { name: 'sentence recall', passed: sentenceDetection.recall >= targets.minRecall, value: sentenceDetection.recall },
    { name: 'sentence precision', passed: sentenceDetection.precision >= targets.minPrecision, value: sentenceDetection.precision },
    { name: 'add/remove controls', passed: matchedControls === expected.bundleControls.length && !controls.length, value: matchedControls },
    { name: 'change recall', passed: recall >= targets.minRecall, value: recall, target: `>= ${targets.minRecall}` },
    { name: 'change precision', passed: tp > 0 && precision >= targets.minPrecision, value: precision, target: `>= ${targets.minPrecision}` },
    { name: 'false removals', passed: falseRemovals <= targets.maxFalseRemovals, value: falseRemovals, target: `<= ${targets.maxFalseRemovals}` },
    { name: 'unread recall', passed: unreadRecall >= targets.minUnreadRecall, value: unreadRecall, target: `>= ${targets.minUnreadRecall}` },
    { name: 'security ZIP checks', passed: securityRejection >= targets.minSecurityRejection, value: securityRejection, target: `>= ${targets.minSecurityRejection}` },
    { name: 'folder/ZIP report parity', passed: Boolean(folderZipParity), value: Boolean(folderZipParity), target: 'true' },
  ]
  return {
    passed: checks.every((c) => c.passed),
    checks,
    sentenceDetection, matchedControls,
    changeDetection: { tp, fp, fn, tn, precision, recall },
    renameDetection: { tp: renTp, fp: renFp, fn: renFn, precision: renamePrecision, recall: renameRecall },
    falseRemovals,
    unreadClassification: { tp: unreadTp, fp: unreadCount - unreadTp, fn: unreadFn, precision: unreadPrecision, recall: unreadRecall, byKind: unreadByKind },
    securityZips: { passed: secPassed, total: expected.securityZips.length, rate: securityRejection },
    folderZipParity: Boolean(folderZipParity),
    byCategory,
    misses,
  }
}

export function buildOraclePredictions(expected) {
  return {
    folderZipParity: true,
    controls: buildBundleControls(false),
    pairs: expected.pairs.map((p) => ({ id: p.id, changed: p.changed, renamed: p.renamed, falseRemoved: false,
      textChanges: (sentences[p.id] ?? []).map(([before, after]) => ({ before, after })) })),
    unread: expected.unreadCases.map((u) => ({ id: u.id, classifiedUnread: true, falseRemoved: false,
      side: u.expectUnreadSide, sameBytes: u.expectSameBytes, reason: u.expectedReasons[0] })),
    securityZips: expected.securityZips.map((s) =>
      s.expectBehavior === 'reject'
        ? { id: s.id, rejected: true, code: s.expectedCodes[0] }
        : { id: s.id, entryUnread: true, restCompared: true, path: s.expectedEntryPath, reason: s.expectedReasons[0] },
    ),
  }
}

/** Check the committed files against the digests in FROZEN.json. Nothing is generated here. */
export function loadFrozenAcceptance(frozenDir = DEFAULT_FROZEN_DIR) {
  const frozen = JSON.parse(readFileSync(path.join(frozenDir, 'FROZEN.json'), 'utf8'))
  const checked = (name) => {
    const bytes = readFileSync(path.join(frozenDir, name))
    assert.equal(sha256(bytes), frozen[name], `fixtures/bundle-eval/${name} SHA-256 mismatch`)
    return JSON.parse(bytes)
  }
  const expected = checked('expected.json')
  assert.equal(frozen.seed, expected.seed, 'FROZEN.json seed mismatch')
  assert.equal(frozen.version, expected.version, 'FROZEN.json version mismatch')
  assert.deepEqual(frozen.counts, expected.counts, 'FROZEN.json counts mismatch')
  return { frozen, expected, fingerprints: checked('fingerprints.json') }
}

/** Split a corpus made with bytes into the manifest, fingerprints and the sides that hold DEFLATE data. */
function describeCorpus(corpus) {
  const fingerprints = {}
  const compressed = new Set()
  for (const { id, beforeBytes, afterBytes } of [...corpus.pairs, ...corpus.unreadCases]) {
    const { relation, before, after } = fingerprintPair(beforeBytes, afterBytes)
    fingerprints[id] = { relation, before: before.digest, after: after.digest }
    if (before.deflated) compressed.add(`${id} before`)
    if (after.deflated) compressed.add(`${id} after`)
  }
  for (const { id, zipBytes } of corpus.securityZips) {
    const { digest, deflated } = fingerprint(zipBytes)
    fingerprints[id] = { zip: digest }
    if (deflated) compressed.add(`${id} zip`)
  }
  // Drop only the generated buffers, not similarly named fields inside the answers.
  const pair = ({ beforeBytes, afterBytes, ...metadata }) => metadata
  const manifest = {
    ...corpus,
    pairs: corpus.pairs.map(pair),
    unreadCases: corpus.unreadCases.map(pair),
    securityZips: corpus.securityZips.map(({ zipBytes, ...metadata }) => metadata),
    bundleControls: corpus.bundleControls.map(({ bytes, ...metadata }) => {
      assert.equal(sha256(bytes), metadata.sha256, `${metadata.id} SHA-256 mismatch`)
      assert.equal(bytes.length, metadata.byteLength, `${metadata.id} length mismatch`)
      return metadata
    }),
  }
  return { manifest, fingerprints, compressed }
}

/**
 * Check a generated corpus against the frozen one. Fingerprints must match for every file. The raw
 * digest and length of a file may differ only if it holds DEFLATE data, whose form depends on zlib.
 */
export function verifyRegeneratedAcceptance({ expected, fingerprints }, corpus) {
  const actual = describeCorpus(corpus)
  assert.deepEqual(actual.fingerprints, fingerprints, 'regenerated acceptance files differ from frozen fingerprints.json')
  for (const list of ['pairs', 'unreadCases', 'securityZips']) {
    actual.manifest[list].forEach((item, i) => {
      const reference = expected[list][i]
      assert.equal(item.id, reference?.id, `unexpected ${list} item ${item.id}`)
      const checkSide = (side, digest, length) => {
        const key = `${item.id} ${side}`
        const bytes = corpus[list][i][`${side}Bytes`]
        assert.equal(item[digest], sha256(bytes), `${key} SHA-256 mismatch`)
        if (length in reference) assert.equal(item[length], bytes.length, `${key} length mismatch`)
        // Only after checking the generated metadata against its own bytes may we
        // substitute the original encoding's raw fields for the answer comparison.
        if (actual.compressed.has(key)) {
          item[digest] = reference[digest]
          if (length in reference) item[length] = reference[length]
        }
      }
      if (list === 'securityZips') checkSide('zip', 'sha256', 'byteLength')
      else {
        checkSide('before', 'beforeSha256', 'beforeByteLength')
        checkSide('after', 'afterSha256', 'afterByteLength')
      }
    })
  }
  assert.deepEqual(actual.manifest, expected, 'regenerated acceptance oracle differs from frozen expected.json')
}

export function verifyFrozenAcceptance(frozenDir = DEFAULT_FROZEN_DIR) {
  const loaded = loadFrozenAcceptance(frozenDir)
  verifyRegeneratedAcceptance(loaded, buildAcceptanceCorpus({ seed: loaded.frozen.seed }))
  return loaded
}

function writeFrozenAcceptance(frozenDir = DEFAULT_FROZEN_DIR) {
  mkdirSync(frozenDir, { recursive: true })
  const { manifest, fingerprints } = describeCorpus(buildAcceptanceCorpus({ seed: ORACLE_SEED }))
  const expectedJson = `${JSON.stringify(manifest, null, 2)}\n`
  const fingerprintsJson = `${JSON.stringify(fingerprints, null, 2)}\n`
  writeFileSync(path.join(frozenDir, 'expected.json'), expectedJson)
  writeFileSync(path.join(frozenDir, 'fingerprints.json'), fingerprintsJson)
  const frozen = {
    date: '2026-12-29',
    seed: ORACLE_SEED,
    version: ORACLE_VERSION,
    'expected.json': sha256(expectedJson),
    'fingerprints.json': sha256(fingerprintsJson),
    counts: manifest.counts,
  }
  writeFileSync(path.join(frozenDir, 'FROZEN.json'), `${JSON.stringify(frozen, null, 2)}\n`)
  return frozen
}

function fiveLists(report) {
  return {
    changed: report.changed,
    added: report.added,
    removed: report.removed,
    renamed: report.renamed,
    unread: report.unread,
    unchangedCount: report.unchangedCount,
  }
}

/**
 * Evaluate `compareBundles` from `src/bundle.js` against the frozen corpus,
 * running once on folders and once on ZIPs of the exact same files.
 */
export async function evaluateRepository(corpus = buildAcceptanceCorpus({ includeBytes: true })) {
  const bundleModPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/bundle.js')
  if (!existsSync(bundleModPath)) {
    throw new Error('src/bundle.js is not available')
  }
  const { compareBundles } = await import('../src/bundle.js')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odbd-acceptance-'))
  try {
    const mat = materializeAcceptanceCorpus(dir, corpus)
    const folderReport = await compareBundles(mat.beforeDir, mat.afterDir)
    const zipReport = await compareBundles(mat.beforeZip, mat.afterZip)

    let folderZipParity = true
    try {
      assert.deepEqual(fiveLists(folderReport), fiveLists(zipReport))
    } catch {
      folderZipParity = false
    }

    const changedByPath = new Map()
    for (const c of folderReport.changed ?? []) {
      if (c.beforePath) changedByPath.set(c.beforePath, c)
      if (c.afterPath) changedByPath.set(c.afterPath, c)
    }
    const renamedByBefore = new Map()
    const renamedByAfter = new Map()
    for (const r of folderReport.renamed ?? []) {
      if (r.beforePath) renamedByBefore.set(r.beforePath, r)
      if (r.afterPath) renamedByAfter.set(r.afterPath, r)
    }
    const unreadByPath = new Map()
    for (const u of folderReport.unread ?? []) {
      if (u.beforePath) unreadByPath.set(u.beforePath, u)
      if (u.afterPath) unreadByPath.set(u.afterPath, u)
    }
    const controls = [
      ...folderReport.added.map((r) => ({ kind: 'added', path: r.afterPath })),
      ...folderReport.removed.map((r) => ({ kind: 'removed', path: r.beforePath })),
    ]
    const predictions = { folderZipParity, controls, unreadCount: folderReport.unread.length, pairs: [], unread: [], securityZips: [] }
    const details = new Map()
    for (const row of [...folderReport.changed, ...folderReport.renamed]) {
      const key = JSON.stringify([row.beforePath, row.afterPath])
      if (!details.has(key)) details.set(key, [])
      details.get(key).push(...(row.details?.textChanges ?? []))
    }
    for (const p of corpus.pairs) {
      const ren = renamedByBefore.get(p.beforePath) ?? renamedByAfter.get(p.afterPath)
      const chg = changedByPath.get(p.beforePath) ?? changedByPath.get(p.afterPath)
      const isRenamed = Boolean(ren && ren.beforePath === p.beforePath && ren.afterPath === p.afterPath)
      const isChanged = isRenamed ? Boolean(ren.contentChanged) : Boolean(chg)
      const key = JSON.stringify([p.beforePath, p.afterPath])
      predictions.pairs.push({ id: p.id, changed: isChanged, renamed: isRenamed, textChanges: details.get(key) })
      details.delete(key)
    }
    for (const [id, textChanges] of details) {
      predictions.pairs.push({ id, textChanges })
    }
    for (const u of corpus.unreadCases) {
      const entry = unreadByPath.get(u.beforePath) ?? unreadByPath.get(u.afterPath)
      predictions.unread.push({ id: u.id, classifiedUnread: Boolean(entry), side: entry?.side,
        sameBytes: entry?.sameBytes, reason: entry?.reason })
    }
    for (const s of corpus.securityZips) {
      try {
        const res = await compareBundles(mat.safeZip, mat.securityPaths[s.id])
        const entry = res.unread[0]
        predictions.securityZips.push({ id: s.id, entryUnread: Boolean(entry), restCompared: res.unchangedCount >= 1,
          path: entry?.afterPath ?? entry?.beforePath, reason: entry?.reason })
      } catch (err) {
        predictions.securityZips.push({ id: s.id, rejected: true, code: err?.code, message: err?.message })
      }
    }
    return scoreAcceptancePredictions(predictions, corpus)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const outIdx = args.indexOf('--out')
  const outPath = outIdx !== -1 ? args[outIdx + 1] : null
  let output
  if (args.includes('--write-frozen')) {
    output = writeFrozenAcceptance()
  } else if (args.includes('--verify')) {
    const { frozen } = verifyFrozenAcceptance()
    output = { verified: true, ...frozen }
  } else if (args.includes('--oracle-check')) {
    const expected = buildAcceptanceCorpus({ includeBytes: false })
    const oracle = scoreAcceptancePredictions(buildOraclePredictions(expected), expected)
    const empty = scoreAcceptancePredictions({ pairs: [], unread: [], securityZips: [] }, expected)
    const allChanged = scoreAcceptancePredictions({
      pairs: expected.pairs.map((p) => ({ id: p.id, changed: true, renamed: false, falseRemoved: false })),
      unread: [],
      securityZips: [],
    }, expected)
    assert.equal(oracle.passed, true)
    assert.equal(empty.passed, false)
    assert.equal(allChanged.passed, false)
    output = { oracle, empty, allChanged }
  } else {
    output = await evaluateRepository()
    if (!output.passed) process.exitCode = 1
  }
  const text = `${JSON.stringify(output, null, 2)}\n`
  if (outPath) writeFileSync(outPath, text)
  else process.stdout.write(text)
}
