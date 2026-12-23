// Compares two ways to diff large JSONL manifests. Each run is a fresh process, so peak RSS is its own.
//   node scripts/bench-jsonl.mjs [rows ...]      default: 100000 1000000
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { compare, compareJsonlStreams, importManifestJsonlStream } from '../index.js'
import { createTempDirSpill } from '../src/spill.js'

const self = fileURLToPath(import.meta.url)
const MB = 1024 * 1024

async function writeFixture(file, rows, version) {
  const out = createWriteStream(file)
  const put = async (row) => {
    if (!out.write(`${JSON.stringify(row)}\n`)) await once(out, 'drain')
  }
  const revision = `r${version}`
  const parentRevision = version === 1 ? null : 'r1'
  await put({ type: 'header', scope: 'bench', bundle: 'files', version: `${version}`, revision, parentRevision })
  // Visit every index once in a scattered order. 7919 is prime and does not divide the row counts.
  const offset = version * 104729
  let written = 0
  for (let n = 0; n < rows; n += 1) {
    const i = (n * 7919 + offset) % rows
    // Version 2: 1% removed, 1% added under new IDs, 5% replaced, 5% renamed.
    const removed = version === 2 && i % 100 === 0
    const id = `item-${String(removed ? i + rows : i).padStart(9, '0')}`
    const edited = version === 2 && i % 20 === 1
    const renamed = version === 2 && i % 20 === 2
    await put({
      type: 'item',
      revision,
      id,
      label: `Folder ${i % 500}/Document ${i}${renamed ? ' (final)' : ''}.pdf`,
      content: `sha256-${(i * 2654435761 + (edited ? 1 : 0)).toString(16).padStart(16, '0')}`,
    })
    written += 1
  }
  await put({ type: 'end', revision, complete: true, totalItems: written })
  out.end()
  await once(out, 'finish')
}

// Hash rows one at a time so the check adds no memory of its own.
function rowHasher() {
  const hash = createHash('sha256')
  return { add: (row) => hash.update(JSON.stringify(row)), digest: () => hash.digest('hex') }
}

async function runChild(mode, rows, dir) {
  const files = [path.join(dir, `${rows}-1.jsonl`), path.join(dir, `${rows}-2.jsonl`)]
  const limits = { maxItems: rows }
  const hasher = rowHasher()
  const startedAt = performance.now()
  let spilledBytes = 0
  let rowCount = 0
  if (mode === 'memory') {
    const before = await importManifestJsonlStream(createReadStream(files[0]), { ...limits, partitioned: false })
    const after = await importManifestJsonlStream(createReadStream(files[1]), { ...limits, partitioned: false })
    const { changes } = compare(before, after)
    rowCount = changes.length
    changes.forEach(hasher.add)
  } else {
    const { stats } = await compareJsonlStreams(createReadStream(files[0]), createReadStream(files[1]), {
      ...limits,
      spill: createTempDirSpill({ parentDir: dir }),
      onRow: hasher.add,
    })
    rowCount = stats.rows
    spilledBytes = stats.spilledBytes
  }
  console.log(
    JSON.stringify({
      seconds: (performance.now() - startedAt) / 1000,
      peakRssMb: process.resourceUsage().maxRSS / 1024,
      spilledMb: spilledBytes / MB,
      rowCount,
      digest: hasher.digest(),
    }),
  )
}

function measure(mode, rows, dir, heapMb) {
  const flags = heapMb ? [`--max-old-space-size=${heapMb}`] : []
  const child = spawnSync(process.execPath, [...flags, self, '--child', mode, rows, dir], { encoding: 'utf8' })
  if (child.status === 0) return JSON.parse(child.stdout)
  assert.match(child.stderr, /heap out of memory/, 'only running out of memory is an expected failure')
  return null
}

async function main(sizes) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bench-jsonl-'))
  try {
    console.log(`${process.platform} ${process.arch}, ${os.cpus()[0]?.model}, Node.js ${process.version}\n`)
    console.log('| Rows per side | Design | Heap limit | Time | Peak RSS | Temp disk | Result rows |')
    console.log('| ---: | --- | ---: | ---: | ---: | ---: | ---: |')
    for (const rows of sizes) {
      await writeFixture(path.join(dir, `${rows}-1.jsonl`), rows, 1)
      await writeFixture(path.join(dir, `${rows}-2.jsonl`), rows, 2)
      const digests = new Set()
      for (const heapMb of [undefined, 192]) {
        for (const mode of ['memory', 'external']) {
          const r = measure(mode, rows, dir, heapMb)
          const name = mode === 'memory' ? 'A: in-memory maps' : 'B: sorted runs on disk'
          const heap = heapMb ? `${heapMb} MB` : 'default'
          if (!r) {
            console.log(`| ${rows} | ${name} | ${heap} | out of memory | | | |`)
            continue
          }
          digests.add(r.digest)
          console.log(
            `| ${rows} | ${name} | ${heap} | ${r.seconds.toFixed(2)} s | ${r.peakRssMb.toFixed(0)} MB | ${r.spilledMb.toFixed(0)} MB | ${r.rowCount} |`,
          )
        }
      }
      const { size } = await stat(path.join(dir, `${rows}-1.jsonl`))
      assert.equal(digests.size, 1, 'both designs must return identical rows')
      const leftovers = (await readdir(dir)).filter((name) => name.includes('spill'))
      assert.deepEqual(leftovers, [])
      console.log(`\n${rows} rows: one side is ${(size / MB).toFixed(0)} MB. Rows identical (sha256 ${[...digests][0].slice(0, 12)}).\n`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const args = process.argv.slice(2)
if (args[0] === '--child') await runChild(args[1], Number(args[2]), args[3])
else await main(args.length > 0 ? args.map(Number) : [100_000, 1_000_000])
