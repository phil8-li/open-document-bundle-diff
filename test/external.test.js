import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, writeFile, truncate, utimes, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  compare,
  compareAdjacent,
  compareJsonlStreams,
  comparePartitions,
  importManifestJsonl,
} from '../index.js'
import { createTempDirSpill, removeStaleSpillDirs } from '../src/spill.js'

let seed = 0x51f7
const rand = (n) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return Math.floor((seed / 2 ** 32) * n)
}
function shuffle(list) {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = rand(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

const IDS = ['a', 'B', '\u{1F600}', '\uFF5E', '\uD800lone', '__proto__', 'constructor', 'é', 'line\nbreak', 'x\u2028y']

function manifestRows(n, { partitioned = false, complete = true, items, partitions = [], ...header } = {}) {
  const revision = `r${n}`
  return [
    {
      type: 'header', scope: 's', bundle: 'b', version: `${n}`, revision,
      parentRevision: n === 1 ? null : `r${n - 1}`, ...(partitioned && { partitioned }), ...header,
    },
    ...shuffle([
      ...partitions.map((p) => ({ type: 'partition', revision, ...p })),
      ...items.map((item) => ({ type: 'item', revision, ...item })),
    ]),
    { type: 'end', revision, complete, totalItems: items.length },
  ]
}
const toText = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join('')

// Split into irregular byte chunks, which also cuts through multi-byte characters.
function toStream(text) {
  const bytes = Buffer.from(text)
  const chunks = []
  for (let i = 0; i < bytes.length; ) {
    const size = 1 + rand(90)
    chunks.push(bytes.subarray(i, i + size))
    i += size
  }
  return Readable.from(chunks)
}

async function withDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bd-external-test-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function randomItems(partitionIds) {
  const items = []
  for (const id of [...IDS, ...Array.from({ length: 25 }, (_, i) => `n${i}`)]) {
    if (rand(4) === 0) continue
    const item = { id, label: `L${rand(2)}`, content: `C${rand(2)}` }
    if (partitionIds) item.partition = partitionIds[rand(partitionIds.length)]
    items.push(item)
  }
  return items
}

test('BD-09 oracle: external comparison equals in-memory comparison, flat and partitioned', async () => {
  await withDir(async (dir) => {
    let violations = 0
    for (let trial = 0; trial < 120; trial += 1) {
      const partitioned = trial % 2 === 1
      const names = ['p0', 'p1', 'p2']
      const side = (n) => {
        const listed = n === 2 && partitioned && rand(4) === 0 ? names.slice(1) : names
        return toText(
          manifestRows(n, {
            partitioned,
            complete: rand(3) > 0,
            partitions: partitioned
              ? listed.map((id) => ({ id, complete: rand(3) > 0, sealed: rand(6) === 0 }))
              : [],
            items: randomItems(partitioned ? listed : undefined),
          }),
        )
      }
      const texts = [side(1), side(2)]
      const [before, after] = texts.map((text) => importManifestJsonl(text))
      let expected
      try {
        expected = partitioned ? comparePartitions(before, after) : compare(before, after)
      } catch (error) {
        assert.equal(error.message, 'partition boundary violation')
        expected = error
      }
      // One byte makes a run per chunk, which also forces multi-pass merging beyond 64 runs.
      const options = {
        runBytes: [1, 400, 1 << 20][trial % 3],
        ...(trial % 4 < 2 && { spill: createTempDirSpill({ parentDir: dir }) }),
      }
      const run = () => compareJsonlStreams(toStream(texts[0]), toStream(texts[1]), options)
      if (expected instanceof Error) {
        violations += 1
        await assert.rejects(run(), { message: expected.message })
      } else {
        const result = await run()
        const { complete, changes, partitions } = result
        assert.deepEqual({ complete, ...(partitions && { partitions }), changes }, expected)
        assert.equal(result.stats.rows, changes.length)

        const transitions = await compareJsonlStreams(toStream(texts[0]), toStream(texts[1]), {
          ...options, adjacent: true, output: 'transitions',
        })
        assert.deepEqual(transitions.transitions, compareAdjacent(before, after).transitions)
      }
      assert.deepEqual(await readdir(dir), [], 'spill directory removed after every outcome')
    }
    assert.ok(violations > 0, 'fixture covers sealed boundary violations')
  })
})

test('BD-09: mixed sealed and partial partitions, moves, access loss and recovery match in memory', async () => {
  const partitions = (over = {}) => ['locked', 'open', 'dark'].map((id) => ({
    id, complete: !(over.dark && id === 'dark'), sealed: id === 'locked',
  }))
  const at = (id, partition, extra) => ({ id, label: `${id}.pdf`, content: `${id}-1`, partition, ...extra })
  const v1 = toText(manifestRows(1, {
    partitioned: true, partitions: partitions(),
    items: [at('sealed-doc', 'locked'), at('gone-doc', 'open'), at('mover', 'open'), at('dark-doc', 'dark')],
  }))
  const v2 = toText(manifestRows(2, {
    partitioned: true, partitions: partitions({ dark: true }),
    items: [at('mover', 'dark', { label: 'Moved.pdf' })],
  }))
  const v3 = toText(manifestRows(3, {
    partitioned: true, partitions: partitions(),
    items: [at('mover', 'dark', { label: 'Moved.pdf' }), at('dark-doc', 'dark')],
  }))
  const options = { adjacent: true, output: 'transitions' }

  const lost = await compareJsonlStreams([v1], [v2], options)
  const byId = Object.fromEntries(lost.transitions.map((t) => [t.id, t]))
  assert.equal(byId['sealed-doc'].status, 'removed')
  assert.equal(byId['gone-doc'].unknownCause, 'possibleCrossPartitionMove')
  assert.equal(byId['dark-doc'].unknownCause, 'partitionIncomplete')
  assert.deepEqual(byId.mover.reasons, ['renamed', 'moved'])
  assert.equal(byId.mover.contentChanged, false)
  assert.equal(lost.complete, false)

  const recovered = await compareJsonlStreams([v2], [v3], options)
  assert.deepEqual(recovered.transitions.map((t) => [t.id, t.reasons]), [['dark-doc', ['unknownBefore']]])
})

const flat = (n, items = [{ id: 'a', label: 'L', content: 'c' }]) => toText(manifestRows(n, { items }))

test('BD-09: rows reach onRow only after the whole comparison succeeds', async () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ id: `i${i}`, label: 'L', content: 'c' }))
  const received = []
  const onRow = async (row) => void received.push(row)
  const ok = await compareJsonlStreams([flat(1, many)], [flat(2, [])], { onRow })
  assert.equal(received.length, 3000)
  assert.equal(ok.changes, undefined)
  assert.deepEqual(ok.counts, { removed: 3000 })

  // The duplicate sorts last and sits in a different run, so only the merge can find it.
  received.length = 0
  const dup = manifestRows(1, { items: [...many, { id: 'zz', label: 'L', content: 'c' }] })
  dup.splice(1, 0, { type: 'item', revision: 'r1', id: 'zz', label: 'L', content: 'other' })
  dup.at(-1).totalItems += 1
  const chunks = dup.map((row) => `${JSON.stringify(row)}\n`)
  await assert.rejects(compareJsonlStreams(chunks, [flat(2, [])], { onRow, runBytes: 20_000 }), {
    message: 'duplicate item id',
  })
  assert.equal(received.length, 0)
})

test('BD-09 regression: storage faults after the merge neither deliver bad rows nor fail a finished result', async () => {
  const input = () => [[flat(1, [{ id: 'a', label: 'L', content: 'c' }, { id: 'b', label: 'L', content: 'c' }])], [flat(2, [])]]
  const wrap = (change) => ({
    async open() {
      const files = new Map()
      return change({
        async write(name, chunks) {
          const parts = []
          for await (const chunk of chunks) parts.push(chunk)
          files.set(name, parts)
        },
        async *read(name) {
          yield* files.get(name)
        },
        async remove() {},
        async close() {},
      })
    },
  })
  const closeFails = wrap((session) => ({ ...session, close: async () => { throw new Error('SECRET path') } }))

  // Cleanup fails after success: rows were delivered, so the promise must not reject.
  const received = []
  const delivered = await compareJsonlStreams(...input(), { spill: closeFails, onRow: (row) => received.push(row) })
  assert.equal(received.length, 2)
  assert.equal(delivered.storageReleased, false)
  const collected = await compareJsonlStreams(...input(), { spill: closeFails })
  assert.equal(collected.changes.length, 2)
  assert.equal(collected.storageReleased, false)
  assert.equal((await compareJsonlStreams(...input())).storageReleased, true)
  // Cleanup fails after a failure: the first problem is the one reported.
  await assert.rejects(compareJsonlStreams(['bad'], [flat(2)], { spill: closeFails }), { message: 'malformed jsonl row' })

  // The stored result loses its last row. It is checked before the first row is delivered.
  const losesRow = wrap((session) => ({
    ...session,
    async *read(name) {
      for await (const chunk of session.read(name)) {
        const text = Buffer.from(chunk).toString()
        yield Buffer.from(text.includes('"kind"') ? text.slice(0, text.indexOf('\n') + 1) : text)
      }
    },
  }))
  received.length = 0
  await assert.rejects(compareJsonlStreams(...input(), { spill: losesRow, onRow: (row) => received.push(row) }), {
    message: 'spill storage failure',
  })
  assert.equal(received.length, 0)

  // A callback that throws partway rejects after the rows it already took. This is documented.
  await assert.rejects(compareJsonlStreams(...input(), {
    onRow: (row) => {
      if (received.push(row) === 2) throw new Error('host failed')
    },
  }), { message: 'host failed' })
  assert.equal(received.length, 2)
})

test('BD-09: every failure rejects with a fixed message, returns nothing and removes its files', async () => {
  await withDir(async (dir) => {
    const spill = createTempDirSpill({ parentDir: dir })
    const cut = flat(2).split('\n').slice(0, 2).join('\n')
    async function* breaks() {
      yield flat(2).slice(0, 100)
      throw new Error('socket closed')
    }
    const cases = [
      ['truncated stream', [flat(1)], [cut], {}, 'missing manifest end marker'],
      ['bad row', [flat(1)], ['SECRET\n'], {}, 'malformed jsonl row'],
      ['caller stream error', [flat(1)], breaks(), {}, 'socket closed'],
      ['duplicate in one run', [flat(1, [{ id: 'SECRET', label: 'L', content: 'c' }, { id: 'SECRET', label: 'L', content: 'c' }])], [flat(2)], {}, 'duplicate item id'],
      ['too many items', [flat(1)], [flat(2)], { maxItems: 0 }, 'manifest exceeds maxItems'],
      ['same version', [flat(1)], [flat(1)], {}, 'incompatible manifests'],
      ['not adjacent', [flat(1)], [flat(3)], { adjacent: true }, 'broken revision lineage'],
      ['reversed', [flat(2)], [flat(1)], { adjacent: true }, 'reversed revision lineage'],
      ['mixed shapes', [flat(1)], [toText(manifestRows(2, { partitioned: true, items: [] }))], {}, 'incompatible manifests'],
      ['undeclared partition', [toText(manifestRows(1, { partitioned: true, items: [{ id: 'a', label: 'L', content: 'c', partition: 'SECRET' }] }))], [flat(2)], {}, 'unknown item partition'],
      ['onRow throws', [flat(1)], [flat(2, [])], { onRow: () => { throw new Error('host failed') } }, 'host failed'],
      ['partition option on flat input', [flat(1)], [flat(2)], { allowCrossPartitionMoves: false }, 'invalid options'],
    ]
    for (const [name, before, after, options, message] of cases) {
      await assert.rejects(compareJsonlStreams(before, after, { ...options, spill }), { message }, name)
      assert.deepEqual(await readdir(dir), [], name)
    }
    for (const options of [null, { runBytes: 0 }, { output: 'x' }, { typo: 1 }, { spill: {} }, { onRow: 1 }, { signal: 1 }]) {
      await assert.rejects(compareJsonlStreams([flat(1)], [flat(2)], options), /^Error: invalid (import )?options$/)
    }
    await assert.rejects(compareJsonlStreams(flat(1), [flat(2)]), { message: 'invalid jsonl input' })
    await assert.rejects(compareJsonlStreams([flat(1)], [flat(2)], { spill, signal: AbortSignal.abort() }), {
      message: 'comparison aborted',
    })
    await assert.rejects(
      compareJsonlStreams([flat(1)], [flat(2)], { spill: createTempDirSpill({ parentDir: dir, maxBytes: 5 }) }),
      { message: 'spill storage limit exceeded' },
    )
    assert.deepEqual(await readdir(dir), [])

    const unread = toStream(flat(2))
    await assert.rejects(compareJsonlStreams(['bad\n'], unread, { spill }))
    assert.equal(unread.destroyed, true)
  })
  await assert.rejects(
    compareJsonlStreams([flat(1)], [flat(2)], { spill: createTempDirSpill({ parentDir: '/no/such/SECRET' }) }),
    (error) => error.message === 'spill storage failure' && error.code === 'ENOENT',
  )
})

test('BD-09: damaged spill files are detected instead of changing the result', async () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ id: `i${10 + i}`, label: 'L', content: 'c' }))
  const damage = {
    truncated: async (file, size) => truncate(file, size - 40),
    emptied: async (file) => truncate(file, 0),
    'edited content': async (file, _size, text) => writeFile(file, text.replace('"c"', '"X"')),
    'dropped row': async (file, _size, text) => writeFile(file, text.slice(text.indexOf('\n') + 1)),
  }
  for (const [name, apply] of Object.entries(damage)) {
    await withDir(async (dir) => {
      const real = createTempDirSpill({ parentDir: dir })
      const spill = {
        async open() {
          const session = await real.open()
          return {
            ...session,
            async write(run, chunks) {
              const kept = []
              async function* tee() {
                for await (const chunk of chunks) {
                  kept.push(chunk)
                  yield chunk
                }
              }
              await session.write(run, tee())
              if (run !== 'run-0') return
              const [sub] = await readdir(dir)
              const file = path.join(dir, sub, '0-run-0')
              const text = Buffer.concat(kept).toString()
              await apply(file, Buffer.byteLength(text), text)
            },
          }
        },
      }
      await assert.rejects(compareJsonlStreams([flat(1, items)], [flat(2, items)], { spill }), {
        message: 'spill storage failure',
      }, name)
      assert.deepEqual(await readdir(dir), [], name)
    })
  }
  // A custom adapter without checksums is still caught when it loses rows.
  const lossy = {
    open: async () => ({ write: async (_n, chunks) => { for await (const _ of chunks); }, async *read() {}, remove() {}, close() {} }),
  }
  await assert.rejects(compareJsonlStreams([flat(1)], [flat(2)], { spill: lossy }), { message: 'spill storage failure' })
})

test('BD-09: a killed process leaves only an unused directory, which can be cleared', async () => {
  await withDir(async (dir) => {
    const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
    const script = `
      import { compareJsonlStreams } from ${JSON.stringify(path.join(root, 'index.js'))}
      import { createTempDirSpill } from ${JSON.stringify(path.join(root, 'src/spill.js'))}
      async function* hang() { console.log('spilled'); setInterval(() => {}, 1000); await new Promise(() => {}) }
      await compareJsonlStreams([${JSON.stringify(flat(1))}], hang(), { spill: createTempDirSpill({ parentDir: ${JSON.stringify(dir)} }) })
    `
    const child = spawn(process.execPath, ['--input-type=module', '-e', script])
    await once(child.stdout, 'data')
    child.kill('SIGKILL')
    await once(child, 'exit')
    const [leftover] = await readdir(dir)
    assert.ok(leftover)

    const spill = createTempDirSpill({ parentDir: dir })
    const result = await compareJsonlStreams([flat(1)], [flat(2, [])], { spill })
    assert.deepEqual(result.changes, [{ id: 'a', kind: 'removed' }])
    assert.deepEqual(await readdir(dir), [leftover])

    await mkdir(path.join(dir, 'unrelated'))
    assert.equal(await removeStaleSpillDirs({ parentDir: dir, olderThanMs: 60_000 }), 0)
    const old = new Date(Date.now() - 120_000)
    await utimes(path.join(dir, leftover), old, old)
    assert.equal(await removeStaleSpillDirs({ parentDir: dir, olderThanMs: 60_000 }), 1)
    assert.deepEqual(await readdir(dir), ['unrelated'])
    await assert.rejects(removeStaleSpillDirs(), { message: 'invalid options' })
  })
})
