// Deterministic generator for the public synthetic reorganization corpus (fixtures/reorg/).
// Uses only Node.js built-ins. All text is strictly synthetic, generic, and licensed under MIT.
//
// Usage:
//   node fixtures/reorg/generate.mjs          Generate cases/, expected.json, and FROZEN.json
//   node fixtures/reorg/generate.mjs --check  Verify committed files, and that they match freshly generated ones
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'
import { fingerprint } from '../../test/container-fingerprint.js'

export const REORG_SEED = 20261231
export const REORG_DATE = '2026-12-29'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const CASES_DIR = path.join(ROOT, 'cases')

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const escXml = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const escPdf = (s) => String(s).replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')

function tinyZip(files) {
  const locals = []
  const central = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const packed = deflateRawSync(data)
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(packed.length, 18); lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10)
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(packed.length, 20); ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42)
    locals.push(lh, nameBuf, packed)
    central.push(ch, nameBuf)
    offset += 30 + nameBuf.length + packed.length
  }
  const body = Buffer.concat(locals)
  const dir = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  const count = Object.keys(files).length
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(count, 8); eocd.writeUInt16LE(count, 10)
  eocd.writeUInt32LE(dir.length, 12); eocd.writeUInt32LE(body.length, 16)
  return Buffer.concat([body, dir, eocd])
}

function tinyDocx(paragraphs) {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${escXml(p)}</w:t></w:r></w:p>`).join('')
  return tinyZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
  })
}

export function tinyPdf(pageTexts) {
  const objs = []
  objs.push([1, '<< /Type /Catalog /Pages 2 0 R >>', null])
  const kids = pageTexts.map((_, i) => `${4 + i * 2} 0 R`).join(' ')
  objs.push([2, `<< /Type /Pages /Count ${pageTexts.length} /Kids [${kids}] >>`, null])
  objs.push([3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', null])
  pageTexts.forEach((text, i) => {
    const pid = 4 + i * 2
    const cid = 5 + i * 2
    objs.push([pid, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${cid} 0 R >>`, null])
    const lines = text.split('\n').map((l) => `(${escPdf(l)}) Tj T*`).join('\n')
    objs.push([cid, '<< >>', deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td 16 TL\n${lines}\nET`, 'latin1'))])
  })
  const out = [Buffer.from('%PDF-1.7\n', 'latin1')]
  const offsets = new Map()
  let pos = out[0].length
  const push = (b) => { const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1'); out.push(buf); pos += buf.length }
  for (const [id, dict, stream] of objs) {
    offsets.set(id, pos)
    if (!stream) push(`${id} 0 obj\n${dict}\nendobj\n`)
    else {
      push(`${id} 0 obj\n${dict.replace(/>>$/, ` /Length ${stream.length} /Filter /FlateDecode >>`)}\nstream\n`)
      push(stream)
      push('\nendstream\nendobj\n')
    }
  }
  const size = objs.length + 1
  const xref = pos
  push(`xref\n0 ${size}\n0000000000 65535 f \n`)
  for (let id = 1; id < size; id += 1) push(`${String(offsets.get(id)).padStart(10, '0')} 00000 n \n`)
  push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return Buffer.concat(out)
}

const toBuf = (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8'))

function buildCorpusSpec() {
  const cases = []
  const addCase = (c) => cases.push(c)

  // -------------------------------------------------------------------------
  // Case 01: Exact renames (6 events + 2 unchanged)
  // -------------------------------------------------------------------------
  const r1 = '# Spring Reading Notes\n\nBotanical Sketchbook explains how to draw compound fern fronds using fine graphite pencils.\nThe appendix shows dried leaf pressing weights made from birch boards.\n'
  const r2 = '# Autumn Weather Summary\n\nCedar Ridge recorded 186 millimeters of rain across September and October.\nEarly frost appeared on the northern meadow on October 22 after three clear nights.\n'
  const r3 = 'Kanazawa walk begins at the stone gate beside the cedar avenue.\nCross the arched wooden footbridge toward the old pottery lane before noon.\n'
  const r4 = 'Release 1.3.0 added deterministic sorting to the catalog export command.\nUpdated usage notes describe how to filter entries by shelf code.\n'
  const r5 = 'date,station,temp_c,wind_kph\n2026-06-01,Harbor Point,16.4,12\n2026-06-02,Harbor Point,17.1,9\n2026-06-03,Harbor Point,15.8,15\n'
  const r6 = tinyDocx([
    'Orchard Care describes winter pruning cuts on pear and apple saplings.',
    'Keep outward-facing buds to encourage open sunlight across the canopy.',
  ])
  const u1 = 'Unchanged reference: Harbor Signals covers flag codes used on calm mornings.\n'
  const u2 = 'Unchanged reference: Seed Saving stores dried beans inside labeled glass jars.\n'
  addCase({
    id: '01-exact-renames',
    description: 'Six exact renames across Markdown, plain text, CSV, and DOCX, plus two unchanged files.',
    before: {
      'spring-reading.md': r1, 'autumn-wx.md': r2, 'walk-plan.txt': r3,
      'rel-13.txt': r4, 'june-wx.csv': r5, 'orchard-draft.docx': r6,
      'harbor-ref.txt': u1, 'seed-ref.txt': u2,
    },
    after: {
      'reading-notes-spring.md': r1, 'weather-summary-autumn.md': r2, 'kanazawa-walk-itinerary.txt': r3,
      'release-notes-1-3-0.txt': r4, 'harbor-point-june.csv': r5, 'orchard-pruning-guide.docx': r6,
      'harbor-ref.txt': u1, 'seed-ref.txt': u2,
    },
    unchanged: ['harbor-ref.txt', 'seed-ref.txt'],
    events: [
      { id: 'ev-01', kind: 'rename', before: ['spring-reading.md'], after: ['reading-notes-spring.md'], ambiguous: false },
      { id: 'ev-02', kind: 'rename', before: ['autumn-wx.md'], after: ['weather-summary-autumn.md'], ambiguous: false },
      { id: 'ev-03', kind: 'rename', before: ['walk-plan.txt'], after: ['kanazawa-walk-itinerary.txt'], ambiguous: false },
      { id: 'ev-04', kind: 'rename', before: ['rel-13.txt'], after: ['release-notes-1-3-0.txt'], ambiguous: false },
      { id: 'ev-05', kind: 'rename', before: ['june-wx.csv'], after: ['harbor-point-june.csv'], ambiguous: false },
      { id: 'ev-06', kind: 'rename', before: ['orchard-draft.docx'], after: ['orchard-pruning-guide.docx'], ambiguous: false },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 02: Rename + modify with NO stable IDs (6 events + 1 unchanged)
  // -------------------------------------------------------------------------
  const rm1b = '# Timber Bridges\n\nChapter one introduces covered wooden truss spans built over narrow mountain rivers.\nEach diagram lists mortise dimensions, oak peg diameters, and seasonal humidity shrinkage.\nChapter two compares shingled roofs against standing-seam metal roofs in snowy valleys.\nFinal notes outline annual bridge inspection routines performed after spring thaw.\n'
  const rm1a = rm1b.replace('oak peg diameters', 'white oak peg diameters').replace('annual bridge inspection', 'biannual bridge inspection')
  const rm2b = '# Lisbon Tram Guide\n\nBoard the morning tram near the tiled square before narrow uphill streets fill with visitors.\nPause at the sunlit terrace overlook to sketch the red terracotta rooftops and river estuary.\nContinue downhill past the iron elevator toward the maritime bookshop beside the quay.\nCatch the afternoon ferry across the wide bay and walk along the stone promenade at dusk.\n'
  const rm2a = rm2b.replace('red terracotta rooftops', 'ochre terracotta rooftops').replace('stone promenade at dusk', 'riverfront promenade at sunset')
  const rm3b = '# Release 2.4 Notes\n\nAdded color-free terminal summary tables for automated archive checks.\nImproved date parsing for station logs that mix leading zeros and single-digit months.\nReduced temporary buffer allocations when reading large comma-separated plant inventories.\nFixed a rounding discrepancy in average weekly rainfall totals.\n'
  const rm3a = rm3b + 'Added a concise flag reference at the end of the README.\n'
  const rm4b = 'Pine Valley station sits at 640 meters elevation on a sheltered limestone bench.\nTemperature probes are housed inside louvered white radiation shields facing north.\nRain gauges are leveled each April using a brass spirit bubble and three thumbscrews.\nWeekly readings are copied from the waterproof field notebook into the archive spreadsheet.\n'
  const rm4a = rm4b.replace('640 meters', '645 meters').replace('each April', 'each March')
  const rm5b = 'Raised herb bed north receives seven hours of direct sunlight during midsummer.\nPlant sweet basil beside climbing snap peas to share the drip irrigation line.\nPinch back flower buds on rosemary and thyme stems to encourage dense leafy shoots.\nSpread two centimeters of shredded bark mulch once soil warms above fifteen degrees.\n'
  const rm5a = rm5b.replace('seven hours', 'eight hours').replace('shredded bark mulch', 'aged leaf mulch')
  const rm6b = tinyDocx([
    'River Cartography traces how braided gravel channels shift after winter floods.',
    'Surveyors record bank erosion angles with simple sighting poles and knotted linen lines.',
    'Historical sketches from 1890 help readers spot abandoned oxbow ponds across the plain.',
  ])
  const rm6a = tinyDocx([
    'River Cartography traces how braided gravel channels shift after winter floods.',
    'Surveyors record bank erosion angles with brass sighting poles and knotted linen lines.',
    'Historical sketches from 1894 help readers spot abandoned oxbow ponds across the plain.',
  ])
  addCase({
    id: '02-rename-and-modify',
    description: 'Six files where both filename and content change without stable IDs.',
    before: {
      'doc-a.md': rm1b, 'doc-b.md': rm2b, 'doc-c.md': rm3b,
      'note-1.txt': rm4b, 'note-2.txt': rm5b, 'map-old.docx': rm6b,
      'stable.txt': 'Unchanged short catalog entry for Clockwork Basics on shelf D2.\n',
    },
    after: {
      'timber-bridges-review.md': rm1a, 'lisbon-tram-walk.md': rm2a, 'changelog-2-4-0.md': rm3a,
      'pine-valley-station.txt': rm4a, 'north-herb-bed.txt': rm5a, 'river-cartography-notes.docx': rm6a,
      'stable.txt': 'Unchanged short catalog entry for Clockwork Basics on shelf D2.\n',
    },
    unchanged: ['stable.txt'],
    events: [
      { id: 'ev-07', kind: 'renameAndModify', before: ['doc-a.md'], after: ['timber-bridges-review.md'], ambiguous: false },
      { id: 'ev-08', kind: 'renameAndModify', before: ['doc-b.md'], after: ['lisbon-tram-walk.md'], ambiguous: false },
      { id: 'ev-09', kind: 'renameAndModify', before: ['doc-c.md'], after: ['changelog-2-4-0.md'], ambiguous: false },
      { id: 'ev-10', kind: 'renameAndModify', before: ['note-1.txt'], after: ['pine-valley-station.txt'], ambiguous: false },
      { id: 'ev-11', kind: 'renameAndModify', before: ['note-2.txt'], after: ['north-herb-bed.txt'], ambiguous: false },
      { id: 'ev-12', kind: 'renameAndModify', before: ['map-old.docx'], after: ['river-cartography-notes.docx'], ambiguous: false },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 03: Splits (6 split events: 4 one-to-two, 2 one-to-three)
  // -------------------------------------------------------------------------
  const sp1p1 = '## First Half Weather\n\nJanuary brought steady coastal drizzle and mild afternoon temperatures around nine degrees.\nFebruary cleared with brisk northerly winds sweeping across Granite Bluff every morning.\nMarch mixed sudden hail showers with bright sunshine over the budding willow branches.\n'
  const sp1p2 = '## Second Half Weather\n\nJuly stayed remarkably dry with warm evenings suited to watching meteors from Clover Field.\nAugust mornings opened with low sea fog that lifted cleanly before ten o clock.\nSeptember delivered the first deep autumn storms rolling inward from Pebble Cove.\n'
  const sp2p1 = '## Day 1 Temples\n\nStart early along the moss-lined stone stairway climbing into the quiet cedar hillside.\nObserve the carved wooden eaves and raked white gravel courtyard before tour buses arrive.\nStop at a small tea counter near the eastern pond for roasted barley tea.\n'
  const sp2p2 = '## Day 2 Gardens\n\nCross town by bicycle to tour three walled strolling gardens designed around carp streams.\nNotice how clipped azalea hedges frame the distant misty mountain ridge behind the wall.\nBring a soft pencil to sketch the arched stepping stones across the shallow iris bed.\n'
  const sp3p1 = '## Parser Changes\n\nStreaming XML reader now skips optional whitespace tokens without allocating arrays.\nHeader validation reports the exact line number when an unexpected quote appears.\n'
  const sp3p2 = '## Formatter Changes\n\nMarkdown tables align numeric columns cleanly to the right by default.\nLong section headings are preserved verbatim without forcing line wraps.\n'
  const sp4p1 = '## Seed Sowing\n\nFill shallow cedar flats with damp sieved coco coir and coarse horticultural perlite.\nPress tiny chamomile seeds gently onto the surface without burying them underground.\nMist lightly twice daily until pale green cotyledons unfold.\n'
  const sp4p2 = '## Transplanting\n\nHarden young marigold seedlings outdoors on a shaded sheltered bench for five mornings.\nDig narrow planting holes spaced twenty-five centimeters apart along the sunny border.\nWater generously around each root ball immediately after firming the soil.\n'
  const sp5p1 = '## Shelf A Botany\n\nCoastal Tides catalog code A-101 focuses on intertidal seaweeds and rock pools.\nForest Ferns catalog code A-102 illustrates nineteen woodland fern varieties.\n'
  const sp5p2 = '## Shelf B Railways\n\nNorthern Railways catalog code B-201 chronicles narrow-gauge alpine freight routes.\nTimber Bridges catalog code B-202 documents covered wooden spans across steep valleys.\n'
  const sp5p3 = '## Shelf C Crafts\n\nPottery Glazes catalog code C-301 catalogs ash and iron stoneware glaze recipes.\nGlassblowing Notes catalog code C-302 describes annealing curves for clear vessels.\n'
  const sp6p1 = '## Leg 1 Bergen\n\nBoard the wooden fjord boat departing the south quay under crisp silver skies.\nWatch waterfalls plunge down dark granite cliffs directly beside the narrow channel.\n'
  const sp6p2 = '## Leg 2 Flam\n\nSwitch onto the steep mountain railway climbing twenty hairpin tunnels toward the plateau.\nPause beside the roaring gorge overlook while the conductor rings the departure bell.\n'
  const sp6p3 = '## Leg 3 Myrdal\n\nConnect onto the highland express heading east past frozen lakes and bright red huts.\nKeep warm wool mittens in an outer pack pocket for the breezy platform transfer.\n'
  addCase({
    id: '03-splits',
    description: 'Six split events (four 1-to-2 and two 1-to-3, mixing clean and lightly edited splits).',
    before: {
      'annual-weather.md': `${sp1p1}\n${sp1p2}`,
      'kyoto-two-days.md': `${sp2p1}\n${sp2p2}`,
      'release-3-0.md': `${sp3p1}\n${sp3p2}`,
      'garden-guide.md': `${sp4p1}\n${sp4p2}`,
      'library-all.md': `${sp5p1}\n${sp5p2}\n${sp5p3}`,
      'norway-loop.md': `${sp6p1}\n${sp6p2}\n${sp6p3}`,
    },
    after: {
      'weather-h1.md': sp1p1,
      'weather-h2.md': sp1p2,
      'kyoto-day-1.md': sp2p1,
      'kyoto-day-2.md': sp2p2.replace('soft pencil', 'charcoal pencil'),
      'release-3-0-parser.md': sp3p1,
      'release-3-0-formatter.md': sp3p2.replace('by default', 'automatically'),
      'garden-sowing.md': sp4p1,
      'garden-transplanting.md': sp4p2,
      'shelf-a-botany.md': sp5p1,
      'shelf-b-railways.md': sp5p2,
      'shelf-c-crafts.md': sp5p3,
      'leg-1-bergen.md': sp6p1,
      'leg-2-flam.md': sp6p2,
      'leg-3-myrdal.md': sp6p3.replace('wool mittens', 'knitted wool mittens'),
    },
    events: [
      { id: 'ev-13', kind: 'split', before: ['annual-weather.md'], after: ['weather-h1.md', 'weather-h2.md'], ambiguous: false, edited: false },
      { id: 'ev-14', kind: 'split', before: ['kyoto-two-days.md'], after: ['kyoto-day-1.md', 'kyoto-day-2.md'], ambiguous: false, edited: true },
      { id: 'ev-15', kind: 'split', before: ['release-3-0.md'], after: ['release-3-0-parser.md', 'release-3-0-formatter.md'], ambiguous: false, edited: true },
      { id: 'ev-16', kind: 'split', before: ['garden-guide.md'], after: ['garden-sowing.md', 'garden-transplanting.md'], ambiguous: false, edited: false },
      { id: 'ev-17', kind: 'split', before: ['library-all.md'], after: ['shelf-a-botany.md', 'shelf-b-railways.md', 'shelf-c-crafts.md'], ambiguous: false, edited: false },
      { id: 'ev-18', kind: 'split', before: ['norway-loop.md'], after: ['leg-1-bergen.md', 'leg-2-flam.md', 'leg-3-myrdal.md'], ambiguous: false, edited: true },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 04: Merges (6 merge events: 4 two-to-one, 2 three-to-one)
  // -------------------------------------------------------------------------
  const mg1a = '# Release 1.1\n\nIntroduced CSV cell quoting for titles containing embedded commas and apostrophes.\nAdded a quiet flag to suppress progress lines during scheduled archive checks.\n'
  const mg1b = '# Release 1.2\n\nExpanded shelf index lookup to support three-digit numeric suffixes cleanly.\nFixed an edge case where empty trailing rows incremented the item count.\n'
  const mg2a = '## Meadow Brook Rainfall\n\nApril rainfall totaled 64 millimeters across eleven separate overcast afternoons.\nThe brook gauge peaked twenty centimeters above its winter baseline after the storm.\n'
  const mg2b = '## Alder Creek Rainfall\n\nApril rainfall totaled 58 millimeters with lighter showers concentrated near dusk.\nThe wooden footbridge stayed completely clear of floating alder twigs all month.\n'
  const mg3a = '## Edinburgh Morning\n\nClimb the grassy hillside behind the stone pavilion for sweeping views over the firth.\nWarm up afterward inside the quiet reading gallery beside the portrait hall.\n'
  const mg3b = '## Edinburgh Afternoon\n\nStroll along the cobbled lane following the curving river toward the glasshouse.\nBrowse second-hand field guides covering highland birds, lichens, and coastal shells.\n'
  const mg4a = '## Compost Greens\n\nCollect coffee grounds, crushed radish leaves, and fresh kitchen vegetable trimmings.\nKeep the lid clipped tight so neighborhood sparrows stay out of the bucket.\n'
  const mg4b = '## Compost Browns\n\nShred dry autumn maple leaves, plain cardboard tubes, and clean sawdust shavings.\nLayer browns twice as thick as greens to maintain steady airflow inside the bin.\n'
  const mg5a = '### Chapter 1 Maps\n\nContour lines connect points of equal elevation above the mean coastal tide mark.\nClosely spaced rings reveal steep rocky slopes requiring sturdy ankle-support boots.\n'
  const mg5b = '### Chapter 2 Compass\n\nHold the clear plastic baseplate flat and rotate the bezel until north aligns.\nAdjust for local magnetic declination listed along the bottom margin of the sheet.\n'
  const mg5c = '### Chapter 3 Pacing\n\nMeasure how many double paces cover one hundred meters across flat gravel ground.\nRecalculate pace counts when climbing steep switchbacks with a heavy weekend pack.\n'
  const mg6a = '### Station East\n\nEast anemometer logged peak gust of 48 kilometers per hour from the northeast.\nSolar panel tilt angle remains locked at thirty-five degrees for winter charging.\n'
  const mg6b = '### Station West\n\nWest anemometer logged peak gust of 41 kilometers per hour from the northwest.\nBattery enclosure seals passed inspection with no trace of condensation inside.\n'
  const mg6c = '### Station South\n\nSouth anemometer logged peak gust of 36 kilometers per hour from the southeast.\nFresh desiccant pack was placed beside the barometer sensor before closing.\n'
  addCase({
    id: '04-merges',
    description: 'Six merge events (four 2-to-1 and two 3-to-1, mixing clean and lightly edited merges).',
    before: {
      'rel-1-1.md': mg1a, 'rel-1-2.md': mg1b,
      'rain-meadow.md': mg2a, 'rain-alder.md': mg2b,
      'edinburgh-am.md': mg3a, 'edinburgh-pm.md': mg3b,
      'compost-greens.md': mg4a, 'compost-browns.md': mg4b,
      'nav-1.md': mg5a, 'nav-2.md': mg5b, 'nav-3.md': mg5c,
      'st-east.md': mg6a, 'st-west.md': mg6b, 'st-south.md': mg6c,
    },
    after: {
      'releases-1x.md': `${mg1a}\n${mg1b}`,
      'april-rainfall-combined.md': `${mg2a}\n${mg2b.replace('all month', 'throughout April')}`,
      'edinburgh-full-day.md': `${mg3a}\n${mg3b}`,
      'compost-handbook.md': `${mg4a}\n${mg4b.replace('steady airflow', 'brisk airflow')}`,
      'navigation-manual.md': `${mg5a}\n${mg5b}\n${mg5c}`,
      'stations-wind-summary.md': `${mg6a}\n${mg6b}\n${mg6c.replace('before closing', 'before latching')}`,
    },
    events: [
      { id: 'ev-19', kind: 'merge', before: ['rel-1-1.md', 'rel-1-2.md'], after: ['releases-1x.md'], ambiguous: false, edited: false },
      { id: 'ev-20', kind: 'merge', before: ['rain-meadow.md', 'rain-alder.md'], after: ['april-rainfall-combined.md'], ambiguous: false, edited: true },
      { id: 'ev-21', kind: 'merge', before: ['edinburgh-am.md', 'edinburgh-pm.md'], after: ['edinburgh-full-day.md'], ambiguous: false, edited: false },
      { id: 'ev-22', kind: 'merge', before: ['compost-greens.md', 'compost-browns.md'], after: ['compost-handbook.md'], ambiguous: false, edited: true },
      { id: 'ev-23', kind: 'merge', before: ['nav-1.md', 'nav-2.md', 'nav-3.md'], after: ['navigation-manual.md'], ambiguous: false, edited: false },
      { id: 'ev-24', kind: 'merge', before: ['st-east.md', 'st-west.md', 'st-south.md'], after: ['stations-wind-summary.md'], ambiguous: false, edited: true },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 05: Moves across folders (6 events: 2 pure move, 2 move+rename, 2 move+edit)
  // -------------------------------------------------------------------------
  const mv1 = 'Herbs dried upside down in small linen-tied bundles inside the airy attic.\nLabel each bundle with harvest week and cultivar name.\n'
  const mv2 = 'Alpine Weather appendix lists cloud genus abbreviations for field notebooks.\nCumulus, stratus, cirrus, and nimbus sketches appear on foldout plate four.\n'
  const mv3 = 'Catch the morning regional train from Ljubljana toward the emerald lake valley.\nRent a wooden rowboat near the willow pier and carry binoculars for herons.\n'
  const mv4 = 'Release 4.0 removes the deprecated flat-summary alias and cleans up error wording.\nMigration takes under five minutes using the updated sample script.\n'
  const mv5b = 'March rainfall at Lantern Hill reached 71 millimeters across nine wet days.\nMaximum daily total occurred on March 18 with 19 millimeters recorded at dawn.\n'
  const mv5a = mv5b.replace('71 millimeters', '74 millimeters').replace('19 millimeters', '22 millimeters')
  const mv6b = 'Catalog audit verified 312 volumes across shelves E1 through E8 without gaps.\nThree paperback field guides require fresh linen tape along their outer spines.\n'
  const mv6a = mv6b.replace('312 volumes', '315 volumes').replace('Three paperback', 'Four paperback')
  addCase({
    id: '05-folder-moves',
    description: 'Six cross-folder moves: 2 pure moves, 2 move+rename, 2 move+edit.',
    before: {
      'drafts/herb-notes.md': mv1,
      'inbox/cloud-codes.txt': mv2,
      'inbox/train-plan.txt': mv3,
      'staging/rel4.md': mv4,
      'notes/rain-march.txt': mv5b,
      'notes/audit-e.txt': mv6b,
    },
    after: {
      'archive/herb-notes.md': mv1,
      'reference/weather/cloud-codes.txt': mv2,
      'trips/autumn/bled-rail-itinerary.txt': mv3,
      'releases/2026/release-4-0-0.md': mv4,
      'weather/2026/rain-march.txt': mv5a,
      'catalog/audits/audit-e.txt': mv6a,
    },
    events: [
      { id: 'ev-25', kind: 'move', before: ['drafts/herb-notes.md'], after: ['archive/herb-notes.md'], ambiguous: false },
      { id: 'ev-26', kind: 'move', before: ['inbox/cloud-codes.txt'], after: ['reference/weather/cloud-codes.txt'], ambiguous: false },
      { id: 'ev-27', kind: 'moveAndRename', before: ['inbox/train-plan.txt'], after: ['trips/autumn/bled-rail-itinerary.txt'], ambiguous: false },
      { id: 'ev-28', kind: 'moveAndRename', before: ['staging/rel4.md'], after: ['releases/2026/release-4-0-0.md'], ambiguous: false },
      { id: 'ev-29', kind: 'moveAndEdit', before: ['notes/rain-march.txt'], after: ['weather/2026/rain-march.txt'], ambiguous: false },
      { id: 'ev-30', kind: 'moveAndEdit', before: ['notes/audit-e.txt'], after: ['catalog/audits/audit-e.txt'], ambiguous: false },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 06: Moved + edited PDF pages (8 moved+edited page events across 4 PDFs)
  // -------------------------------------------------------------------------
  const mkNum = (pages) => pages.map((p, i) => `${p}\nPage ${i + 1} of ${pages.length}`)
  const fgB = mkNum([
    'Field Guide Introduction: Coastal birds and tidal habitats along northern rocky shores.',
    'Chapter 1 Oystercatcher: Bold black and white plumage with bright orange bill probing mussel beds.',
    'Chapter 2 Curlew: Long downward curving bill sweeping across mudflats during receding low tide.',
    'Chapter 3 Puffin: Compact seabird nesting in grassy cliff burrows and carrying small silver sandeels.',
    'Field Guide Appendix: Binocular magnification chart and tide table glossary.',
  ])
  const fgA = mkNum([
    'Field Guide Introduction: Coastal birds and tidal habitats along northern rocky shores.',
    'Chapter 3 Puffin: Compact seabird nesting in steep grassy cliff burrows and carrying bright silver sandeels.',
    'Chapter 2 Curlew: Long downward curving bill sweeping across mudflats during receding low tide.',
    'Chapter 1 Oystercatcher: Bold black and white plumage with bright orange bill probing tidal mussel beds.',
    'Field Guide Appendix: Binocular magnification chart and tide table glossary.',
  ])

  const rhB = mkNum([
    'Handbook Overview: Steps for tagging and publishing a library release cleanly.',
    'Step 1 Versioning: Bump semantic version digits matching added features or bug fixes.',
    'Step 2 Changelog: Summarize every visible behavior change with short plain sentences.',
    'Step 3 Verification: Run the automated unit tests and offline packaging smoke check.',
    'Step 4 Tagging: Create an annotated tag pointing at the verified merge commit.',
    'Step 5 Notes: Publish release notes listing supported runtime versions and SHA digests.',
  ])
  const rhA = mkNum([
    'Release Handbook Cover: Second Edition 2026.',
    'Handbook Overview: Steps for tagging and publishing a library release cleanly.',
    'Step 4 Tagging: Create a signed annotated tag pointing at the verified release commit.',
    'Step 1 Versioning: Bump semantic version digits matching added features or bug fixes.',
    'Step 3 Verification: Run the automated unit tests and offline packaging smoke check.',
    'Step 5 Notes: Publish release notes listing supported runtime versions and SHA digests.',
    'Step 2 Changelog: Summarize every visible behavior change with crisp plain sentences and examples.',
  ])

  const taB = [
    'North Ridge Loop climbs steadily through old cedar forest toward a wide granite summit overlook.',
    'South Valley Trail follows a gentle gravel bank beside clear shallow pools and mossy boulders.',
    'East Meadow Walk crosses wildflower fields lined with wooden split-rail fences and benches.',
    'West Cove Path descends timber steps to a sheltered pebble beach visible at low tide.',
    'Center Loop Connector links the visitor trailhead kiosk with all four seasonal loops.',
  ]
  const taA = [
    taB[1],
    taB[3],
    'East Meadow Walk crosses sunny wildflower fields lined with wooden split-rail fences and benches.',
    taB[4],
    'North Ridge Loop climbs steadily through old cedar forest toward a wide granite summit tower overlook.',
  ]

  const scB = [
    'Tomato Crimson: Indeterminate garden vine yielding ribbed dark fruit with rich flavor.',
    'Basil Sweet Leaf: Aromatic sweet green leaves ideal for warm sunny garden borders and pots.',
    'Radish Scarlet Globe: Crisp round crimson roots ready to harvest twenty-four days after sowing.',
    'Carrot Amber Core: Sweet cylindrical orange roots growing best in loose stone-free sandy loam.',
    'Pea Garden Snap: Crisp climbing pods harvested plump before inner seeds turn starchy and firm.',
    'Marigold Golden: Compact golden blossoms planted along vegetable rows to attract pollinators.',
  ]
  const scA = [
    scB[1],
    'Carrot Amber Core: Sweet cylindrical orange roots growing best in deep loose stone-free sandy loam.',
    scB[5],
    'Tomato Crimson: Indeterminate garden vine yielding heavy ribbed dark fruit with rich flavor.',
    'Pepper Red Horn: Sweet elongated red heirloom frying pepper maturing in late summer.',
    'Pea Garden Snap: Crisp climbing edible pods harvested plump before inner seeds turn starchy and firm.',
  ]

  const toPageSet = (doc, version, texts) => ({
    document: doc,
    version,
    complete: true,
    pages: texts.map((text, index) => ({
      index,
      content: `sha256:${sha256(Buffer.from(text, 'utf8'))}`,
      rotation: 0,
      width: 612,
      height: 792,
      text,
      extractor: 'synthetic-oracle/1.0',
    })),
  })

  const pdfPageSets = {
    'field-guide.pdf': { before: toPageSet('field-guide.pdf', '1', fgB), after: toPageSet('field-guide.pdf', '2', fgA) },
    'release-handbook.pdf': { before: toPageSet('release-handbook.pdf', '1', rhB), after: toPageSet('release-handbook.pdf', '2', rhA) },
    'trail-almanac.pdf': { before: toPageSet('trail-almanac.pdf', '1', taB), after: toPageSet('trail-almanac.pdf', '2', taA) },
    'seed-catalog.pdf': { before: toPageSet('seed-catalog.pdf', '1', scB), after: toPageSet('seed-catalog.pdf', '2', scA) },
  }

  addCase({
    id: '06-moved-edited-pdf-pages',
    description: 'Four multi-page PDFs with eight moved-and-edited page events (plus real PDF bytes and extracted PdfPageSet JSON).',
    isPdfPageCase: true,
    pdfPageSets,
    before: {
      'field-guide.pdf': tinyPdf(fgB),
      'release-handbook.pdf': tinyPdf(rhB),
      'trail-almanac.pdf': tinyPdf(taB),
      'seed-catalog.pdf': tinyPdf(scB),
    },
    after: {
      'field-guide.pdf': tinyPdf(fgA),
      'release-handbook.pdf': tinyPdf(rhA),
      'trail-almanac.pdf': tinyPdf(taA),
      'seed-catalog.pdf': tinyPdf(scA),
    },
    extraFiles: {
      'pdf-page-sets.json': `${JSON.stringify(pdfPageSets, null, 2)}\n`,
    },
    events: [
      { id: 'ev-31', kind: 'pdfPageMoveAndEdit', document: 'field-guide.pdf', beforePage: 1, afterPage: 3, ambiguous: false },
      { id: 'ev-32', kind: 'pdfPageMoveAndEdit', document: 'field-guide.pdf', beforePage: 3, afterPage: 1, ambiguous: false },
      { id: 'ev-33', kind: 'pdfPageMoveAndEdit', document: 'release-handbook.pdf', beforePage: 4, afterPage: 2, ambiguous: false },
      { id: 'ev-34', kind: 'pdfPageMoveAndEdit', document: 'release-handbook.pdf', beforePage: 2, afterPage: 6, ambiguous: false },
      { id: 'ev-35', kind: 'pdfPageMoveAndEdit', document: 'trail-almanac.pdf', beforePage: 0, afterPage: 4, ambiguous: false },
      { id: 'ev-36', kind: 'pdfPageMoveAndEdit', document: 'seed-catalog.pdf', beforePage: 3, afterPage: 1, ambiguous: false },
      { id: 'ev-37', kind: 'pdfPageMoveAndEdit', document: 'seed-catalog.pdf', beforePage: 0, afterPage: 3, ambiguous: false },
      { id: 'ev-38', kind: 'pdfPageMoveAndEdit', document: 'seed-catalog.pdf', beforePage: 4, afterPage: 5, ambiguous: false },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 07: Ambiguous identical / tied near-identical templates (6 groups)
  // -------------------------------------------------------------------------
  const tplReading = '# Reading Log Template\n\nTitle:\nShelf:\nPages Read:\nKey Takeaway:\nDate Finished:\n'
  const tplWeather = 'Weather Observation Form\nStation: ________\nTemperature (C): ____\nRainfall (mm): ____\nSky Condition: ________\n'
  const tplGardenBody = '\n\n- [ ] Check soil moisture\n- [ ] Remove stray weeds\n- [ ] Inspect leaves for pests\n- [ ] Record water volume\n- [ ] Rinse trowel and gloves\n'
  const tplClone = 'Blank Field Note\nTopic: ________\nLocation: ________\nNotes:\n- \n- \n'
  const tplPack = '# Packing Checklist\n\n- [ ] Rain jacket\n- [ ] Refillable bottle\n- [ ] Notebook and pen\n- [ ] Map and compass\n- [ ] Spare socks\n'
  const tplCsv = 'timestamp,station_id,temp_c,humidity_pct,pressure_hpa\n'
  addCase({
    id: '07-ambiguous-templates',
    description: 'Six identical or strictly symmetric template groups where the matcher MUST report ambiguous: true.',
    before: {
      'reading-a.md': tplReading,
      'reading-b.md': tplReading,
      'form-1.txt': tplWeather,
      'form-2.txt': tplWeather,
      'form-3.txt': tplWeather,
      'garden-north.md': `# Plot North${tplGardenBody}`,
      'garden-south.md': `# Plot South${tplGardenBody}`,
      'template.txt': tplClone,
      'pack-1.md': tplPack,
      'pack-2.md': tplPack,
      'station-a.csv': tplCsv,
      'station-b.csv': tplCsv,
    },
    after: {
      'log-01.md': tplReading,
      'log-02.md': tplReading,
      'archive/w-a.txt': tplWeather,
      'archive/w-b.txt': tplWeather,
      'archive/w-c.txt': tplWeather,
      'plot-x.md': `# Plot X${tplGardenBody}`,
      'plot-y.md': `# Plot Y${tplGardenBody}`,
      'copy-alpha.txt': tplClone,
      'copy-beta.txt': tplClone,
      'bag-east.md': tplPack,
      'bag-west.md': tplPack,
      'sensor-1.csv': tplCsv,
      'sensor-2.csv': tplCsv,
    },
    events: [
      { id: 'ev-39', kind: 'ambiguous', subtype: 'identical', before: ['reading-a.md', 'reading-b.md'], after: ['log-01.md', 'log-02.md'], ambiguous: true },
      { id: 'ev-40', kind: 'ambiguous', subtype: 'identical', before: ['form-1.txt', 'form-2.txt', 'form-3.txt'], after: ['archive/w-a.txt', 'archive/w-b.txt', 'archive/w-c.txt'], ambiguous: true },
      { id: 'ev-41', kind: 'ambiguous', subtype: 'nearIdenticalTied', before: ['garden-north.md', 'garden-south.md'], after: ['plot-x.md', 'plot-y.md'], ambiguous: true },
      { id: 'ev-42', kind: 'ambiguous', subtype: 'identical', before: ['template.txt'], after: ['copy-alpha.txt', 'copy-beta.txt'], ambiguous: true },
      { id: 'ev-43', kind: 'ambiguous', subtype: 'identical', before: ['pack-1.md', 'pack-2.md'], after: ['bag-east.md', 'bag-west.md'], ambiguous: true },
      { id: 'ev-44', kind: 'ambiguous', subtype: 'identical', before: ['station-a.csv', 'station-b.csv'], after: ['sensor-1.csv', 'sensor-2.csv'], ambiguous: true },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 08: True unrelated deletions & additions (10 negative-control events,
  //          including one pair of distinct monthly weather forms sharing template wording)
  // -------------------------------------------------------------------------
  addCase({
    id: '08-unrelated-add-delete',
    description: 'Five true unrelated deletions and five true unrelated additions, including two distinct monthly form instances with different numbers.',
    before: {
      'sourdough-starter.md': '# Sourdough Starter\n\nStir equal weights of unbleached rye flour and lukewarm filtered water inside a wide jar.\nFeed daily until lively bubbles double the batter height within four hours.\n',
      'bicycle-tuneup.txt': 'Inflate touring tires to sixty-five pounds per square inch and wipe chain links clean.\nCheck brake pad alignment against the aluminum rim before descending steep hills.\n',
      'origami-crane.md': '# Paper Crane\n\nCrease a square sheet diagonally both ways, collapse into a diamond base, and fold narrow wings.\nGently pull the neck and tail tips outward until the body puffs open.\n',
      'telescope-notes.txt': 'Align the refractor finder scope on a distant chimney spire before twilight fades.\nStart with the twenty-five millimeter eyepiece to frame lunar craters along the terminator.\n',
      'weather-march.txt': 'Monthly Weather Summary\nStation: Harbor Point\nMonth: March 2025\nMean Temp: 7.4 C\nTotal Rain: 112 mm\nPeak Gust: 54 kph\nClear Days: 9\nFrost Nights: 6\n',
    },
    after: {
      'ferry-schedule.md': '# Island Ferry Timetable\n\nMorning vessels depart pier three at 07:10, 09:40, and 11:55 carrying foot passengers and kayaks.\nWeekend evening crossings conclude promptly at 20:30 during autumn months.\n',
      'knitting-gauge.txt': 'Cast on twenty-eight stitches using worsted wool yarn and four millimeter bamboo needles.\nBlock the knitted swatch flat on a towel before measuring stitches per ten centimeters.\n',
      'chess-openings.md': '# Endgame Basics\n\nActivate the king early once queens leave the board and create an outside passed pawn.\nRemember that opposite-colored bishops frequently steer simplified positions toward a draw.\n',
      'bird-feeder.txt': 'Suspend the cedar hopper feeder two meters away from low shrubs to keep perches calm.\nRefill with black-oil sunflower seeds and scrub the tray with warm soapy water every fortnight.\n',
      'weather-april.txt': 'Monthly Weather Summary\nStation: Cedar Ridge\nMonth: April 2026\nMean Temp: 14.8 C\nTotal Rain: 38 mm\nPeak Gust: 29 kph\nClear Days: 19\nFrost Nights: 0\n',
    },
    events: [
      { id: 'ev-45', kind: 'deleted', before: ['sourdough-starter.md'], after: [], ambiguous: false },
      { id: 'ev-46', kind: 'deleted', before: ['bicycle-tuneup.txt'], after: [], ambiguous: false },
      { id: 'ev-47', kind: 'deleted', before: ['origami-crane.md'], after: [], ambiguous: false },
      { id: 'ev-48', kind: 'deleted', before: ['telescope-notes.txt'], after: [], ambiguous: false },
      { id: 'ev-49', kind: 'deleted', before: ['weather-march.txt'], after: [], ambiguous: false, subtype: 'distinctFormInstance' },
      { id: 'ev-50', kind: 'added', before: [], after: ['ferry-schedule.md'], ambiguous: false },
      { id: 'ev-51', kind: 'added', before: [], after: ['knitting-gauge.txt'], ambiguous: false },
      { id: 'ev-52', kind: 'added', before: [], after: ['chess-openings.md'], ambiguous: false },
      { id: 'ev-53', kind: 'added', before: [], after: ['bird-feeder.txt'], ambiguous: false },
      { id: 'ev-54', kind: 'added', before: [], after: ['weather-april.txt'], ambiguous: false, subtype: 'distinctFormInstance' },
    ],
  })

  // -------------------------------------------------------------------------
  // Case 09: Mixed realistic bundle reorganization (8 events + 3 unchanged)
  // -------------------------------------------------------------------------
  const mxRen = 'Victoria botanical park surrounds a duck pond crossed by narrow arched stone bridges.\nEarly cherry blossoms open beside the gravel conservatory walkway in mid-March.\n'
  const mxModB = 'Release 5.2 expands the JSONL importer to display clear row numbers on syntax errors.\nDocumentation adds a compact walkthrough showing how to inspect two archive folders.\nDefault memory limit stays unchanged at sixteen megabytes per sorted run.\n'
  const mxModA = mxModB.replace('Release 5.2', 'Release 5.3').replace('sixteen megabytes', 'twenty-four megabytes')
  const mxSpA = '## Winter Pruning\n\nTrim dead crossing branches from dormant apple trees using clean sharp bypass shears.\nLeave a neat angled cut just above an outward-facing bud to shed winter rain.\n'
  const mxSpB = '## Spring Mulching\n\nSpread composted wood chips in a wide ring stopping ten centimeters away from bare bark.\nWater deeply once a week whenever spring rainfall dips below twenty millimeters.\n'
  const mxMgA = '### Ghent Morning\n\nWalk beside the brick guildhouses reflecting in the calm dark canal at sunrise.\nClimb the narrow stone staircase inside the medieval belfry for wide rooftop views.\n'
  const mxMgB = '### Ghent Evening\n\nExplore the lantern-lit castle courtyard and pause along the cobbled grain wharf.\nBoard the quiet tram returning toward the main railway hall after dinner.\n'
  const mxMv = 'Willow Bend rain gauge sits twelve meters clear of the nearest alder tree canopy.\nRecord millimeter totals at eight o clock each morning following overnight storms.\n'
  const mxTpl = 'Weekly Shelf Audit Form\nAisle: ____\nMissing Count: ____\nDamaged Count: ____\n'
  const mxU1 = 'Index note: Stone Lanterns is shelved under F1.\n'
  const mxU2 = 'Index note: Glassblowing Notes is shelved under F2.\n'
  const mxU3 = 'Index note: Paper Folding is shelved under F3.\n'
  addCase({
    id: '09-mixed-bundle-reorg',
    description: 'Realistic combined reorganization mixing rename, rename+modify, split, merge, move+rename, ambiguity, add/delete, and unchanged files.',
    before: {
      'victoria-old.txt': mxRen,
      'rel-5-2.txt': mxModB,
      'orchard-tasks.md': `${mxSpA}\n${mxSpB}`,
      'ghent-am.md': mxMgA,
      'ghent-pm.md': mxMgB,
      'inbox/willow-gauge.txt': mxMv,
      'audit-1.txt': mxTpl,
      'audit-2.txt': mxTpl,
      'old-kite-plan.txt': 'Cut ripstop nylon diamonds and lash two flexible bamboo spars with waxed twine for breezy coastal beaches.\n',
      'ref/u1.txt': mxU1,
      'ref/u2.txt': mxU2,
      'ref/u3.txt': mxU3,
    },
    after: {
      'victoria-park-guide.txt': mxRen,
      'release-5-3-notes.txt': mxModA,
      'orchard-winter-pruning.md': mxSpA,
      'orchard-spring-mulching.md': mxSpB,
      'ghent-day-trip.md': `${mxMgA}\n${mxMgB}`,
      'weather/stations/willow-bend-gauge.txt': mxMv,
      'forms/audit-alpha.txt': mxTpl,
      'forms/audit-beta.txt': mxTpl,
      'new-lantern-care.txt': 'Trim braided cotton lamp wicks flat and polish the frosted glass chimney before lighting on camping porches.\n',
      'ref/u1.txt': mxU1,
      'ref/u2.txt': mxU2,
      'ref/u3.txt': mxU3,
    },
    unchanged: ['ref/u1.txt', 'ref/u2.txt', 'ref/u3.txt'],
    events: [
      { id: 'ev-55', kind: 'rename', before: ['victoria-old.txt'], after: ['victoria-park-guide.txt'], ambiguous: false },
      { id: 'ev-56', kind: 'renameAndModify', before: ['rel-5-2.txt'], after: ['release-5-3-notes.txt'], ambiguous: false },
      { id: 'ev-57', kind: 'split', before: ['orchard-tasks.md'], after: ['orchard-winter-pruning.md', 'orchard-spring-mulching.md'], ambiguous: false, edited: false },
      { id: 'ev-58', kind: 'merge', before: ['ghent-am.md', 'ghent-pm.md'], after: ['ghent-day-trip.md'], ambiguous: false, edited: false },
      { id: 'ev-59', kind: 'moveAndRename', before: ['inbox/willow-gauge.txt'], after: ['weather/stations/willow-bend-gauge.txt'], ambiguous: false },
      { id: 'ev-60', kind: 'ambiguous', subtype: 'identical', before: ['audit-1.txt', 'audit-2.txt'], after: ['forms/audit-alpha.txt', 'forms/audit-beta.txt'], ambiguous: true },
      { id: 'ev-61', kind: 'deleted', before: ['old-kite-plan.txt'], after: [], ambiguous: false },
      { id: 'ev-62', kind: 'added', before: [], after: ['new-lantern-care.txt'], ambiguous: false },
    ],
  })

  return cases
}

export function buildAllArtifacts() {
  const cases = buildCorpusSpec()
  const files = new Map()
  const expectedCases = []
  let totalEvents = 0
  const byKind = {}

  for (const c of cases) {
    const putSide = (side, map) => {
      for (const [rel, val] of Object.entries(map)) {
        const key = `cases/${c.id}/${side}/${rel}`
        files.set(key, toBuf(val))
      }
    }
    putSide('before', c.before)
    putSide('after', c.after)
    for (const [rel, val] of Object.entries(c.extraFiles ?? {})) {
      files.set(`cases/${c.id}/${rel}`, toBuf(val))
    }
    for (const ev of c.events) {
      totalEvents += 1
      byKind[ev.kind] = (byKind[ev.kind] ?? 0) + 1
    }
    expectedCases.push({
      id: c.id,
      description: c.description,
      isPdfPageCase: Boolean(c.isPdfPageCase),
      beforeFiles: Object.keys(c.before).sort(),
      afterFiles: Object.keys(c.after).sort(),
      unchanged: (c.unchanged ?? []).sort(),
      events: c.events,
    })
  }

  const expected = {
    schemaVersion: 1,
    seed: REORG_SEED,
    license: 'MIT',
    provenance: 'Purely synthetic generic documents generated deterministically by fixtures/reorg/generate.mjs.',
    counts: {
      cases: expectedCases.length,
      totalEvents,
      byKind,
    },
    cases: expectedCases,
  }
  const expectedBuf = Buffer.from(`${JSON.stringify(expected, null, 2)}\n`, 'utf8')
  const frozenFiles = {}
  for (const key of [...files.keys()].sort()) {
    frozenFiles[key] = sha256(files.get(key))
  }
  const frozen = {
    date: REORG_DATE,
    seed: REORG_SEED,
    'expected.json': sha256(expectedBuf),
    files: frozenFiles,
  }
  const frozenBuf = Buffer.from(`${JSON.stringify(frozen, null, 2)}\n`, 'utf8')
  return { files, expected, expectedBuf, frozen, frozenBuf }
}

/** For each file, the first file with the same bytes. Exact renames and identical templates rely on this. */
function sameBytes(files) {
  const first = new Map()
  return [...files].map(([rel, buf]) => {
    const digest = sha256(buf)
    if (!first.has(digest)) first.set(digest, rel)
    return [rel, first.get(digest)]
  })
}

/**
 * Check committed files against FROZEN.json, then generated files against the committed ones.
 * Only DOCX and PDF files may differ in raw bytes, and only in how zlib compressed the same content.
 */
export function checkArtifacts(root = ROOT, built = buildAllArtifacts()) {
  const { files, expected, expectedBuf, frozen, frozenBuf } = built
  const read = (rel) => {
    assert.ok(existsSync(path.join(root, rel)), `missing ${rel}`)
    return readFileSync(path.join(root, rel))
  }
  const committed = JSON.parse(read('FROZEN.json'))
  const answers = read('expected.json')
  assert.equal(sha256(answers), committed['expected.json'], 'expected.json SHA-256 mismatch')
  assert.ok(answers.equals(expectedBuf), 'expected.json mismatch')
  assert.deepEqual(Object.keys(committed.files), [...files.keys()].sort(), 'case file list mismatch')
  assert.deepEqual(JSON.parse(expectedBuf), expected, 'generated expected.json mismatch')
  const disk = new Map([...files.keys()].map((rel) => [rel, read(rel)]))
  for (const [rel, buf] of files) {
    const saved = disk.get(rel)
    assert.equal(sha256(saved), committed.files[rel], `${rel} SHA-256 mismatch`)
    if (/\.(docx|pdf)$/.test(rel)) {
      assert.equal(fingerprint(buf).digest, fingerprint(saved).digest, `content mismatch: ${rel}`)
    } else assert.ok(saved.equals(buf), `content mismatch: ${rel}`)
  }
  assert.deepEqual(sameBytes(files), sameBytes(disk), 'files with equal bytes mismatch')
  // Compare the complete generated manifest, using hashes of the fresh encodings.
  const generated = {
    ...committed,
    'expected.json': sha256(expectedBuf),
    files: Object.fromEntries([...files].map(([rel, buf]) => [rel, sha256(buf)])),
  }
  assert.deepEqual(frozen, generated, 'generated FROZEN.json mismatch')
  assert.equal(frozenBuf.toString(), `${JSON.stringify(frozen, null, 2)}\n`, 'generated FROZEN.json bytes mismatch')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const built = buildAllArtifacts()
  const { files, expectedBuf, frozenBuf, expected } = built
  if (check) {
    checkArtifacts(ROOT, built)
    console.log(`Verified ${files.size} files across ${expected.counts.cases} cases (${expected.counts.totalEvents} events).`)
  } else {
    rmSync(CASES_DIR, { recursive: true, force: true })
    for (const [rel, buf] of files) {
      const full = path.join(ROOT, rel)
      mkdirSync(path.dirname(full), { recursive: true })
      writeFileSync(full, buf)
    }
    writeFileSync(path.join(ROOT, 'expected.json'), expectedBuf)
    writeFileSync(path.join(ROOT, 'FROZEN.json'), frozenBuf)
    console.log(`Generated ${files.size} files across ${expected.counts.cases} cases (${expected.counts.totalEvents} events).`)
  }
}
