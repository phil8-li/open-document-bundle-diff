import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import {
  compare,
  comparePartitions,
  importManifestJsonl,
  importManifestJsonlStream,
  isPartitionedManifest,
} from '../index.js'

function toJsonl(rows) {
  return rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffleDeterministic(array, seed) {
  const out = array.slice()
  const rand = mulberry32(seed)
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1))
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

function splitBytesIntoIrregularChunks(bytes, seed) {
  const rand = mulberry32(seed)
  const chunks = []
  let offset = 0
  while (offset < bytes.length) {
    const size = 1 + Math.floor(rand() * 4096)
    chunks.push(bytes.subarray(offset, Math.min(bytes.length, offset + size)))
    offset += size
  }
  return chunks
}

test('BD-06: manifest.schema.json is valid Draft 2020-12 JSON Schema covering all row and manifest types', () => {
  const schemaPath = new URL('../manifest.schema.json', import.meta.url)
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'))
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema')
  assert.match(schema.$id, /^https:\/\/raw\.githubusercontent\.com\/.*\/manifest\.schema\.json$/)
  assert.ok(schema.$defs)
  for (const defName of [
    'nonEmptyString',
    'item',
    'partition',
    'manifest',
    'partitionedManifest',
    'jsonlHeaderRow',
    'jsonlPageRow',
    'jsonlPartitionRow',
    'jsonlItemRow',
    'jsonlEndRow',
    'jsonlRow',
  ]) {
    assert.ok(schema.$defs[defName], `missing $defs.${defName}`)
  }
  assert.equal(schema.$defs.manifest.additionalProperties, false)
  assert.equal(schema.$defs.partitionedManifest.additionalProperties, false)
  assert.ok(schema.$defs.partitionedManifest.required.includes('complete'))
  assert.ok(schema.$defs.jsonlPageRow.required.includes('itemCount'))
  assert.deepEqual(schema.$defs.jsonlEndRow.then.required, ['totalItems'])
  assert.equal(schema.$defs.jsonlItemRow.additionalProperties, false)
})

test('BD-06: import flat manifest with lineage, CRLF, and split UTF-8 byte chunks', async () => {
  const rows = [
    {
      type: 'header',
      scope: 'demo',
      bundle: 'release',
      version: '2',
      revision: 'rev-2',
      parentRevision: 'rev-1',
      expectedPages: 2,
    },
    { type: 'page', revision: 'rev-2', pageIndex: 1, itemCount: 1, complete: true },
    {
      type: 'item',
      revision: 'rev-2',
      pageIndex: 1,
      id: 'item-β',
      label: 'Manual — résumé 📄.pdf',
      content: 'sha-2',
    },
    { type: 'page', revision: 'rev-2', pageIndex: 0, itemCount: 1, complete: true },
    {
      type: 'item',
      revision: 'rev-2',
      pageIndex: 0,
      id: '__proto__',
      label: 'Proto.txt',
      content: 'sha-1',
    },
    {
      type: 'end',
      revision: 'rev-2',
      complete: true,
      totalPages: 2,
      totalItems: 2,
    },
  ]

  const crlfText = rows.map((r) => JSON.stringify(r)).join('\r\n') + '\r\n'
  const rawBytes = new TextEncoder().encode(crlfText)

  // Split every 3 bytes to guarantee splitting multi-byte UTF-8 and \r\n boundaries
  const tinyChunks = []
  for (let i = 0; i < rawBytes.length; i += 3) {
    tinyChunks.push(rawBytes.subarray(i, Math.min(rawBytes.length, i + 3)))
  }
  Object.freeze(tinyChunks)

  const syncResult = importManifestJsonl(tinyChunks)
  assert.equal(isPartitionedManifest(syncResult), false)
  assert.deepEqual(syncResult, {
    scope: 'demo',
    bundle: 'release',
    version: '2',
    revision: 'rev-2',
    parentRevision: 'rev-1',
    complete: true,
    items: [
      { id: '__proto__', label: 'Proto.txt', content: 'sha-1' },
      { id: 'item-β', label: 'Manual — résumé 📄.pdf', content: 'sha-2' },
    ],
  })

  async function* asyncChunks() {
    for (const chunk of tinyChunks) yield chunk
  }
  const asyncResult = await importManifestJsonlStream(asyncChunks())
  assert.deepEqual(asyncResult, syncResult)
})

test('BD-06 regression: maxRowBytes counts split surrogate pairs once at every string boundary', async () => {
  const end = '{"type":"end","revision":"r1","complete":true,"totalItems":0}'
  // Insert the actual code units, since JSON.stringify escapes lone surrogates.
  for (const scope of ['📄', 'é📄📄中', '\ud800', '\udc00', '\ud800x\udc00', '\ud800📄\udc00']) {
    const header = '{"type":"header","scope":"' + scope + '","bundle":"b","version":"1","revision":"r1","parentRevision":null}'
    const bytes = Buffer.byteLength(header)
    const expected = importManifestJsonl([header, '\n', end], { maxRowBytes: bytes })
    assert.equal(expected.scope, scope)
    const tinyChunks = [...header.split(''), '\n', end]
    assert.deepEqual(importManifestJsonl(tinyChunks, { maxRowBytes: bytes }), expected)
    assert.deepEqual(await importManifestJsonlStream(tinyChunks, { maxRowBytes: bytes }), expected)
    for (const newline of ['\n', '\r\n']) {
      const text = header + newline + end
      const gap = newline === '\n' ? [] : ['', new Uint8Array(), '']
      for (let i = 0; i <= text.length; i += 1) {
        const chunks = [text.slice(0, i), ...gap, text.slice(i)]
        for (const maxRowBytes of [bytes, bytes + 1]) {
          assert.deepEqual(importManifestJsonl(chunks, { maxRowBytes }), expected)
          assert.deepEqual(await importManifestJsonlStream(chunks, { maxRowBytes }), expected)
        }
        const tooSmall = { maxRowBytes: bytes - 1 }
        const error = { message: 'row exceeds maxRowBytes' }
        assert.throws(() => importManifestJsonl(chunks, tooSmall), error)
        await assert.rejects(importManifestJsonlStream(chunks, tooSmall), error)
      }
    }
  }
})

test('BD-06: import partitioned manifest with sealed partition and compare with comparePartitions', () => {
  const beforeJsonl = toJsonl([
    {
      type: 'header',
      scope: 'demo',
      bundle: 'release',
      version: '1',
      revision: 'rev-1',
      parentRevision: null,
      partitioned: true,
    },
    { type: 'partition', revision: 'rev-1', id: 'folder-b', complete: true, sealed: true },
    { type: 'partition', revision: 'rev-1', id: 'folder-a', complete: true },
    {
      type: 'item',
      revision: 'rev-1',
      partition: 'folder-b',
      id: 'b1',
      label: 'B1.pdf',
      content: 'c-b1',
    },
    {
      type: 'item',
      revision: 'rev-1',
      partition: 'folder-a',
      id: 'a1',
      label: 'A1.pdf',
      content: 'c-a1',
    },
    { type: 'end', revision: 'rev-1', complete: true, totalItems: 2 },
  ])

  const afterJsonl = toJsonl([
    {
      type: 'header',
      scope: 'demo',
      bundle: 'release',
      version: '2',
      revision: 'rev-2',
      parentRevision: 'rev-1',
      partitioned: true,
    },
    { type: 'partition', revision: 'rev-2', id: 'folder-a', complete: false },
    { type: 'partition', revision: 'rev-2', id: 'folder-b', complete: true, sealed: true },
    { type: 'end', revision: 'rev-2', complete: false, totalItems: 0 },
  ])

  const before = importManifestJsonl(beforeJsonl, { partitioned: true })
  const after = importManifestJsonl(afterJsonl, { partitioned: true })
  assert.equal(isPartitionedManifest(before), true)
  assert.equal(isPartitionedManifest(after), true)

  const diff = comparePartitions(before, after)
  assert.deepEqual(diff.changes, [
    { id: 'a1', kind: 'unknownAfter', partition: 'folder-a', reason: 'partitionIncomplete' },
    { id: 'b1', kind: 'removed', partition: 'folder-b' },
  ])
})

test('BD-06 acceptance: shuffled 10,000-row paginated JSONL fixture matches batch manifest and batch compare', async () => {
  const N = 10000
  const PAGES = 10

  const batchItemsV1 = []
  const batchItemsV2 = []
  for (let i = 0; i < N; i += 1) {
    const id = `item-${String(i).padStart(5, '0')}`
    batchItemsV1.push({ id, label: `Doc-${i}.pdf`, content: `sha-v1-${i}` })
    if (i % 500 === 0) {
      // Removed in v2
      continue
    }
    if (i % 333 === 0) {
      // Replaced + renamed in v2
      batchItemsV2.push({ id, label: `Doc-${i}-v2.pdf`, content: `sha-v2-${i}` })
      continue
    }
    batchItemsV2.push({ id, label: `Doc-${i}.pdf`, content: `sha-v1-${i}` })
  }
  batchItemsV2.push({ id: 'item-99999', label: 'Extra.pdf', content: 'sha-extra' })

  const batchV1 = {
    scope: 'bench',
    bundle: 'archive',
    version: '1',
    revision: 'rev-1',
    parentRevision: null,
    complete: true,
    items: batchItemsV1,
  }
  const batchV2 = {
    scope: 'bench',
    bundle: 'archive',
    version: '2',
    revision: 'rev-2',
    parentRevision: 'rev-1',
    complete: true,
    items: batchItemsV2,
  }

  const buildShuffledJsonl = (manifest, seed) => {
    const counts = new Array(PAGES).fill(0)
    const itemRows = manifest.items.map((item, idx) => {
      const pageIndex = idx % PAGES
      counts[pageIndex] += 1
      return {
        type: 'item',
        revision: manifest.revision,
        pageIndex,
        id: item.id,
        label: item.label,
        content: item.content,
      }
    })
    const pageRows = Array.from({ length: PAGES }, (_, p) => ({
      type: 'page',
      revision: manifest.revision,
      pageIndex: p,
      itemCount: counts[p],
      complete: true,
    }))
    const body = shuffleDeterministic([...pageRows, ...itemRows], seed)
    return toJsonl([
      {
        type: 'header',
        scope: manifest.scope,
        bundle: manifest.bundle,
        version: manifest.version,
        revision: manifest.revision,
        parentRevision: manifest.parentRevision,
        expectedPages: PAGES,
      },
      ...body,
      {
        type: 'end',
        revision: manifest.revision,
        complete: manifest.complete,
        totalPages: PAGES,
        totalItems: manifest.items.length,
      },
    ])
  }

  const jsonlV1 = buildShuffledJsonl(batchV1, 101)
  const jsonlV2 = buildShuffledJsonl(batchV2, 202)

  const chunksV1 = splitBytesIntoIrregularChunks(new TextEncoder().encode(jsonlV1), 303)
  const chunksV2 = splitBytesIntoIrregularChunks(new TextEncoder().encode(jsonlV2), 404)

  const importedV1 = importManifestJsonl(chunksV1, { partitioned: false })
  const importedV2 = await importManifestJsonlStream(
    (async function* () {
      for (const c of chunksV2) yield c
    })(),
    { partitioned: false },
  )

  assert.deepEqual(importedV1, batchV1)
  assert.deepEqual(importedV2, batchV2)
  assert.deepEqual(compare(importedV1, importedV2), compare(batchV1, batchV2))
})

test('BD-06 negative: reject duplicates, interrupted pagination, mixed revisions/scopes/bundles, oversized rows, malformed JSON atomically without leaking source text', async () => {
  const secret = 'TOP-SECRET-TOKEN-XYZ'
  const header = {
    type: 'header',
    scope: secret,
    bundle: 'b1',
    version: '1',
    revision: 'rev-1',
    parentRevision: null,
  }
  const item1 = { type: 'item', revision: 'rev-1', id: 'a', label: 'A', content: 'c1' }
  const end1 = { type: 'end', revision: 'rev-1', complete: true, totalItems: 1 }
  const end0 = { type: 'end', revision: 'rev-1', complete: true, totalItems: 0 }

  const assertSafeError = (fn) => {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof Error)
      assert.equal(err.message.includes(secret), false)
      return true
    })
  }

  // 1. Duplicate ID across chunks
  assertSafeError(() =>
    importManifestJsonl([
      toJsonl([header, item1]),
      toJsonl([{ ...item1, label: 'Other' }, end1]),
    ]),
  )

  // 2. Interrupted pagination: missing end marker (truncated stream)
  assertSafeError(() => importManifestJsonl(toJsonl([header, item1])))

  // 3. Interrupted pagination: missing page index (0 and 2 without 1)
  assertSafeError(() =>
    importManifestJsonl(
      toJsonl([
        { ...header, expectedPages: 3 },
        { type: 'page', revision: 'rev-1', pageIndex: 0, itemCount: 0, complete: true },
        { type: 'page', revision: 'rev-1', pageIndex: 2, itemCount: 0, complete: true },
        { ...end0, totalPages: 3 },
      ]),
    ),
  )

  // 4. Interrupted pagination: page rows without termination count
  assertSafeError(() =>
    importManifestJsonl(
      toJsonl([
        header,
        { type: 'page', revision: 'rev-1', pageIndex: 0, itemCount: 0, complete: true },
        end0,
      ]),
    ),
  )

  // 5. Duplicate page index
  assertSafeError(() =>
    importManifestJsonl(
      toJsonl([
        { ...header, expectedPages: 2 },
        { type: 'page', revision: 'rev-1', pageIndex: 0, itemCount: 0, complete: true },
        { type: 'page', revision: 'rev-1', pageIndex: 0, itemCount: 0, complete: true },
        { ...end0, totalPages: 2 },
      ]),
    ),
  )

  // 6. Mismatched expectedPages vs totalPages
  assertSafeError(() =>
    importManifestJsonl(
      toJsonl([
        { ...header, expectedPages: 2 },
        { type: 'page', revision: 'rev-1', pageIndex: 0, itemCount: 0, complete: true },
        { ...end0, totalPages: 1 },
      ]),
    ),
  )

  // 7. Inconsistent completeness (incomplete page but end.complete === true)
  assertSafeError(() =>
    importManifestJsonl(
      toJsonl([
        { ...header, expectedPages: 1 },
        { type: 'page', revision: 'rev-1', pageIndex: 0, itemCount: 0, complete: false },
        { ...end0, totalPages: 1, complete: true },
      ]),
    ),
  )

  // 8. totalItems mismatch
  assertSafeError(() =>
    importManifestJsonl(toJsonl([header, item1, { ...end1, totalItems: 2 }])),
  )

  // 9. Mixed revisions
  assertSafeError(() =>
    importManifestJsonl(toJsonl([header, { ...item1, revision: 'rev-2' }, end1])),
  )

  // 10. Mixed scope / bundle / version
  assertSafeError(() =>
    importManifestJsonl(toJsonl([header, { ...item1, scope: 'other-scope' }, end1])),
  )
  assertSafeError(() =>
    importManifestJsonl(toJsonl([header, { ...item1, bundle: 'other-bundle' }, end1])),
  )
  assertSafeError(() =>
    importManifestJsonl(toJsonl([header, { ...item1, version: '99' }, end1])),
  )

  // 11. Self-parent revision lineage
  assertSafeError(() =>
    importManifestJsonl(toJsonl([{ ...header, parentRevision: 'rev-1' }, end0])),
  )

  // 12. Oversized row (UTF-8 multi-byte characters exceeding maxRowBytes)
  const wideItem = { type: 'item', revision: 'rev-1', id: 'w', label: '€'.repeat(30), content: 'c' }
  assertSafeError(() =>
    importManifestJsonl(toJsonl([header, wideItem, end1]), { maxRowBytes: 100 }),
  )
  // Unterminated oversized chunk without newline fails immediately
  assertSafeError(() =>
    importManifestJsonl([JSON.stringify(header) + '\n', 'x'.repeat(200)], { maxRowBytes: 120 }),
  )

  // 13. Bounded item count (maxItems)
  assertSafeError(() =>
    importManifestJsonl(
      toJsonl([header, item1, { ...item1, id: 'b' }, { ...end1, totalItems: 2 }]),
      { maxItems: 1 },
    ),
  )

  // 14. Malformed JSON (must not leak secret string from SyntaxError!)
  assertSafeError(() =>
    importManifestJsonl(`${JSON.stringify(header)}\n{"type":"item","id":"${secret}" broken\n`),
  )
  // Blank line mid-stream
  assertSafeError(() =>
    importManifestJsonl(`${JSON.stringify(header)}\n\n${JSON.stringify(end0)}\n`),
  )
  // Trailing row after end
  assertSafeError(() => importManifestJsonl(toJsonl([header, end0, item1])))
  // Extra unknown property including __proto__
  assertSafeError(() =>
    importManifestJsonl(
      `${JSON.stringify(header)}\n{"type":"item","revision":"rev-1","id":"a","label":"A","content":"c","__proto__":{"x":1}}\n${JSON.stringify(end1)}\n`,
    ),
  )
  // Invalid UTF-8 bytes
  assertSafeError(() => importManifestJsonl(new Uint8Array([0xff, 0xfe, 0x0a])))

  // Async rejection check
  await assert.rejects(
    async () =>
      importManifestJsonlStream(
        (async function* () {
          yield toJsonl([header, item1])
        })(),
      ),
    (err) => err instanceof Error && !err.message.includes(secret),
  )
})

test('BD-06 regression: interrupted page with lost items, missing page itemCount, missing item pageIndex, or missing end.totalItems on complete manifest all fail atomically', () => {
  const header = {
    type: 'header',
    scope: 's',
    bundle: 'b',
    version: '1',
    revision: 'r1',
    parentRevision: null,
    expectedPages: 2,
  }

  // Page 1 declared itemCount: 1 but its item was lost in transit
  assert.throws(
    () =>
      importManifestJsonl(
        toJsonl([
          header,
          { type: 'page', revision: 'r1', pageIndex: 0, itemCount: 1, complete: true },
          { type: 'item', revision: 'r1', pageIndex: 0, id: 'a', label: 'A', content: 'c' },
          { type: 'page', revision: 'r1', pageIndex: 1, itemCount: 1, complete: true },
          { type: 'end', revision: 'r1', complete: true, totalPages: 2, totalItems: 1 },
        ]),
      ),
    { message: 'page item count mismatch' },
  )

  // Page row omits itemCount
  assert.throws(
    () =>
      importManifestJsonl(
        toJsonl([
          header,
          { type: 'page', revision: 'r1', pageIndex: 0, complete: true },
          { type: 'page', revision: 'r1', pageIndex: 1, complete: true },
          { type: 'end', revision: 'r1', complete: true, totalPages: 2, totalItems: 0 },
        ]),
      ),
    { message: 'invalid page row' },
  )

  // Item omits pageIndex while pagination is active
  assert.throws(
    () =>
      importManifestJsonl(
        toJsonl([
          { ...header, expectedPages: 1 },
          { type: 'page', revision: 'r1', pageIndex: 0, itemCount: 1, complete: true },
          { type: 'item', revision: 'r1', id: 'a', label: 'A', content: 'c' },
          { type: 'end', revision: 'r1', complete: true, totalPages: 1, totalItems: 1 },
        ]),
      ),
    { message: 'missing item page index' },
  )

  // Complete end marker omits totalItems
  assert.throws(
    () =>
      importManifestJsonl(
        toJsonl([
          { type: 'header', scope: 's', bundle: 'b', version: '1', revision: 'r1', parentRevision: null },
          { type: 'item', revision: 'r1', id: 'a', label: 'A', content: 'c' },
          { type: 'end', revision: 'r1', complete: true },
        ]),
      ),
    { message: 'missing totalItems on complete manifest' },
  )

  // Incomplete end marker MAY omit totalItems
  const partial = importManifestJsonl(
    toJsonl([
      { type: 'header', scope: 's', bundle: 'b', version: '1', revision: 'r1', parentRevision: null },
      { type: 'item', revision: 'r1', id: 'a', label: 'A', content: 'c' },
      { type: 'end', revision: 'r1', complete: false },
    ]),
  )
  assert.equal(partial.complete, false)
  assert.equal(partial.items.length, 1)
})

test('BD-06 regression: maxPartitions bounds partition memory and validates option', () => {
  const rows = [
    {
      type: 'header',
      scope: 's',
      bundle: 'b',
      version: '1',
      revision: 'r1',
      parentRevision: null,
      partitioned: true,
    },
    { type: 'partition', revision: 'r1', id: 'p0', complete: true },
    { type: 'partition', revision: 'r1', id: 'p1', complete: true },
    { type: 'end', revision: 'r1', complete: true, totalItems: 0 },
  ]

  assert.throws(() => importManifestJsonl(toJsonl(rows), { maxPartitions: 1 }), {
    message: 'manifest exceeds maxPartitions',
  })
  assert.throws(() => importManifestJsonl(toJsonl(rows), { maxPartitions: 0 }), {
    message: 'manifest exceeds maxPartitions',
  })
  assert.throws(() => importManifestJsonl(toJsonl(rows), { maxPartitions: -1 }), {
    message: 'invalid import options',
  })
  const ok = importManifestJsonl(toJsonl(rows), { maxPartitions: 2 })
  assert.equal(ok.partitions.length, 2)
})

test('BD-06 regression: partitioned option verifies header format at runtime', () => {
  const flatText = toJsonl([
    { type: 'header', scope: 's', bundle: 'b', version: '1', revision: 'r1', parentRevision: null },
    { type: 'end', revision: 'r1', complete: true, totalItems: 0 },
  ])
  const partText = toJsonl([
    {
      type: 'header',
      scope: 's',
      bundle: 'b',
      version: '1',
      revision: 'r1',
      parentRevision: null,
      partitioned: true,
    },
    { type: 'end', revision: 'r1', complete: true, totalItems: 0 },
  ])

  assert.throws(() => importManifestJsonl(flatText, { partitioned: true }), {
    message: 'unexpected manifest format',
  })
  assert.throws(() => importManifestJsonl(partText, { partitioned: false }), {
    message: 'unexpected manifest format',
  })
  assert.throws(() => importManifestJsonl(flatText, { partitioned: 'yes' }), {
    message: 'invalid import options',
  })
  assert.equal(importManifestJsonl(flatText, { partitioned: false }).items.length, 0)
  assert.equal(importManifestJsonl(partText, { partitioned: true }).partitions.length, 0)
})

test('BD-06 regression: mixed string and Uint8Array chunks never reorder text; cross-realm Uint8Array accepted', () => {
  const enc = new TextEncoder()
  const prefix = `${JSON.stringify({
    type: 'header',
    scope: 's',
    bundle: 'b',
    version: '1',
    revision: 'r1',
    parentRevision: null,
  })}\n{"type":"item","revision":"r1","id":"a","label":"`
  const euroBytes = enc.encode('€') // 3 bytes: 0xe2, 0x82, 0xac
  const suffix = `","content":"c"}\n${JSON.stringify({
    type: 'end',
    revision: 'r1',
    complete: true,
    totalItems: 1,
  })}\n`

  // Split '€' across byte chunk + string chunk must throw rather than reorder into 'X€'
  assert.throws(
    () =>
      importManifestJsonl([
        enc.encode(prefix),
        euroBytes.subarray(0, 2),
        'X',
        euroBytes.subarray(2),
        suffix,
      ]),
    { message: 'invalid utf-8 sequence' },
  )

  // Clean UTF-8 boundary between Uint8Array and string chunks preserves exact order
  const mixed = importManifestJsonl([enc.encode(prefix), euroBytes, 'X', suffix])
  assert.equal(mixed.items[0].label, '€X')

  // Cross-realm Uint8Array from node:vm is accepted
  const fullBytes = enc.encode(`${prefix}€X${suffix}`)
  const realmBytes = vm.runInNewContext('new Uint8Array(buf)', { buf: fullBytes })
  const realmImported = importManifestJsonl(realmBytes)
  assert.deepEqual(realmImported, mixed)
})

test('BD-06 regression: UTF-8 BOM rejected consistently for both byte and string inputs', () => {
  const valid = toJsonl([
    { type: 'header', scope: 's', bundle: 'b', version: '1', revision: 'r1', parentRevision: null },
    { type: 'end', revision: 'r1', complete: true, totalItems: 0 },
  ])
  const withBomString = `\uFEFF${valid}`
  const withBomBytes = new TextEncoder().encode(withBomString)

  assert.throws(() => importManifestJsonl(withBomString), { message: 'malformed jsonl row' })
  assert.throws(() => importManifestJsonl(withBomBytes), { message: 'malformed jsonl row' })
})

test('BD-06 regression: manifest.schema.json key contracts match runtime importer outputs', () => {
  const schemaPath = new URL('../manifest.schema.json', import.meta.url)
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'))

  const flat = importManifestJsonl(
    toJsonl([
      {
        type: 'header',
        scope: 's',
        bundle: 'b',
        version: '1',
        revision: 'r1',
        parentRevision: null,
        expectedPages: 1,
      },
      { type: 'page', revision: 'r1', pageIndex: 0, itemCount: 1, complete: true },
      { type: 'item', revision: 'r1', pageIndex: 0, id: 'a', label: 'A', content: 'c' },
      { type: 'end', revision: 'r1', complete: true, totalPages: 1, totalItems: 1 },
    ]),
  )
  const flatAllowed = new Set(Object.keys(schema.$defs.manifest.properties))
  for (const k of Object.keys(flat)) assert.ok(flatAllowed.has(k), `unexpected flat key ${k}`)
  for (const req of schema.$defs.manifest.required) {
    assert.ok(Object.hasOwn(flat, req), `missing required flat key ${req}`)
  }

  const part = importManifestJsonl(
    toJsonl([
      {
        type: 'header',
        scope: 's',
        bundle: 'b',
        version: '1',
        revision: 'r1',
        parentRevision: null,
        partitioned: true,
      },
      { type: 'partition', revision: 'r1', id: 'p', complete: true, sealed: true },
      { type: 'item', revision: 'r1', partition: 'p', id: 'a', label: 'A', content: 'c' },
      { type: 'end', revision: 'r1', complete: true, totalItems: 1 },
    ]),
  )
  const partAllowed = new Set(Object.keys(schema.$defs.partitionedManifest.properties))
  for (const k of Object.keys(part)) assert.ok(partAllowed.has(k), `unexpected partitioned key ${k}`)
  for (const req of schema.$defs.partitionedManifest.required) {
    assert.ok(Object.hasOwn(part, req), `missing required partitioned key ${req}`)
  }
})
