import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { compare } from './index.js'

import './test/partitions.test.js'
import './test/transitions.test.js'
import './test/jsonl.test.js'
import './test/external.test.js'
import './test/version-chain.test.js'
import './test/properties.test.js'
import './test/pdf-pages.test.js'
import './test/compare-text.test.js'
import './test/edited-pages.test.js'
import './test/identity.test.js'
import './test/adapters.test.js'
import './test/real-files.test.js'
import './test/unread.test.js'
import './test/font-subsets.test.js'
import './test/page-match.test.js'
import './test/performance.test.js'
import './test/package.test.js'

const item = { id: 'a', label: 'x', content: 'v1' }
const a = { scope: 's', bundle: 'b', version: '1', complete: true, items: [item] }
const b = { ...a, version: '2', items: [] }

test('inaccessible is not removed', () =>
  assert.deepEqual(compare(a, { ...b, complete: false }), {
    complete: false,
    changes: [{ id: 'a', kind: 'unknownAfter' }],
  }))
test('old coverage unknown', () =>
  assert.equal(compare({ ...b, complete: false }, a).changes[0].kind, 'unknownBefore'))
test('identical bytes do not merge IDs', () =>
  assert.deepEqual(compare(a, { ...b, items: [{ ...item, id: 'b' }] }).changes, [
    { id: 'a', kind: 'removed' },
    { id: 'b', kind: 'added' },
  ]))
test('same ID can change both content and label', () =>
  assert.deepEqual(
    compare(a, { ...b, items: [{ ...item, content: 'v2', label: 'y' }] }).changes.map((c) => c.kind),
    ['replaced', 'renamed'],
  ))
test('order has no meaning', () => {
  const items = [item, { ...item, id: '__proto__' }]
  assert.deepEqual(compare({ ...a, items }, { ...b, items: items.slice().reverse() }).changes, [])
})
test('reject duplicates, same revision and wrong scope', () => {
  for (const patch of [{ items: [item, item] }, { version: '1' }, { scope: 'z' }, { bundle: 'q' }])
    assert.throws(() => compare(a, { ...b, ...patch }))
})

test('BD-01..BD-04 hardening: frozen inputs, incomplete coverage with zero changes, empty/null rejections without leaking IDs', () => {
  const secret = 'SECRET-FLAT-ID'
  const frozenBefore = Object.freeze({
    scope: 's',
    bundle: 'b',
    version: '1',
    complete: false,
    items: Object.freeze([Object.freeze({ id: 'a', label: 'x', content: 'v1' })]),
  })
  const frozenAfter = Object.freeze({
    scope: 's',
    bundle: 'b',
    version: '2',
    complete: true,
    items: Object.freeze([Object.freeze({ id: 'a', label: 'x', content: 'v1' })]),
  })

  // Incomplete coverage exposed even when changes are empty
  assert.deepEqual(compare(frozenBefore, frozenAfter), { complete: false, changes: [] })

  // Empty/whitespace content, null manifest, null item never leak caller text
  for (const bad of [
    () => compare(null, frozenAfter),
    () => compare(frozenBefore, { ...b, items: [null] }),
    () => compare(frozenBefore, { ...b, items: [{ id: secret, label: 'L', content: '   ' }] }),
    () => compare(frozenBefore, { ...b, scope: secret }),
  ]) {
    assert.throws(bad, (err) => err instanceof Error && !err.message.includes(secret))
  }
})

test('BD-01 regression: compare accepts class-instance items and cross-realm manifests (0.1.0 compatibility)', () => {
  class ItemRecord {
    constructor(id, label, content) {
      this.id = id
      this.label = label
      this.content = content
      this.extraMetadata = 42
    }
  }
  const classBefore = {
    scope: 's',
    bundle: 'b',
    version: '1',
    complete: true,
    items: [new ItemRecord('a', 'Manual.pdf', 'r1')],
  }
  const classAfter = {
    scope: 's',
    bundle: 'b',
    version: '2',
    complete: true,
    items: [new ItemRecord('a', 'Manual.pdf', 'r2')],
  }
  assert.deepEqual(compare(classBefore, classAfter), {
    complete: true,
    changes: [{ id: 'a', kind: 'replaced' }],
  })

  const realmManifest1 = vm.runInNewContext(
    "({ scope: 's', bundle: 'b', version: '1', complete: true, items: [{ id: 'a', label: 'L', content: 'c1' }] })",
  )
  const realmManifest2 = vm.runInNewContext(
    "({ scope: 's', bundle: 'b', version: '2', complete: true, items: [] })",
  )
  assert.deepEqual(compare(realmManifest1, realmManifest2), {
    complete: true,
    changes: [{ id: 'a', kind: 'removed' }],
  })
})

test('BD-01 regression: compare preserves 0.1.0 error precedence (incompatible manifests before duplicate item)', () => {
  const dup = {
    scope: 's',
    bundle: 'b',
    version: '1',
    complete: true,
    items: [item, item],
  }
  assert.throws(() => compare(a, dup), { message: 'incompatible manifests' })
})
