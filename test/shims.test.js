import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import * as crypto from 'node:crypto'
import * as zlib from 'node:zlib'
import { Buffer as Bytes } from '../demo/shims/buffer.js'
import { hash, createHash } from '../demo/shims/crypto.js'
import { crc32, inflateRawSync, inflateSync } from '../demo/shims/zlib.js'
import { inflateRawChunks } from '../demo/shims/inflate.js'
import { buildBundle, compact } from '../scripts/build-demo.mjs'
import { makePdf, makeZip, docxFiles, xlsxFiles } from './document-fixtures.js'
import { extractDocument, extractPdf } from '../src/adapters.js'

function randomBytes(size) {
  let seed = size + 1
  return Buffer.from(Array.from({ length: size }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed >>> 24
  }))
}

test('browser bytes preserve raw PDF bytes, BOMs and offsets as in Node', () => {
  const data = randomBytes(65537)
  const view = Bytes.from(data).subarray(1)
  assert.equal(Bytes.isBuffer(view), true)
  assert.equal(Bytes.isBuffer(new Uint8Array(4)), false)
  const slice = Bytes.from(data.buffer, data.byteOffset + 2, 16)
  assert.equal(slice.buffer, data.buffer)
  assert.equal(slice.byteOffset, data.byteOffset + 2)
  assert.equal(slice.byteLength, 16)
  for (const encoding of ['utf8', 'utf-8', 'hex', 'latin1', 'binary', 'utf16le', 'utf-16le']) {
    for (const text of ['\ufeffHello █ 🌱', 'abcd9', '12xx34', data.toString(encoding)]) {
      assert.deepEqual(Buffer.from(Bytes.from(text, encoding)), Buffer.from(text, encoding))
      if (encoding !== 'hex') assert.equal(Bytes.byteLength(text, encoding), Buffer.byteLength(text, encoding))
    }
    assert.equal(view.toString(encoding, 2), data.toString(encoding, 3))
  }
  const needle = data.subarray(250, 270)
  assert.equal(view.indexOf(needle), data.indexOf(needle, 1) - 1)
  assert.equal(view.indexOf(needle, 300), -1)
  assert.ok(view.includes(needle))
  assert.equal(view.includes(needle, 300), false)
  assert.ok(Bytes.from('item.pdf').includes('.pdf'))
  assert.ok(Bytes.from('item.pdf').includes('item', 0))
  assert.equal(Bytes.from('item.pdf').includes('item', 1), false)
  assert.ok(Bytes.concat([Bytes.from([data[0]]), view]).equals(data))
  const copyTarget = Bytes.allocUnsafe(16)
  assert.equal(view.copy(copyTarget, 2, 10, 20), 10)
  assert.ok(copyTarget.subarray(2, 12).equals(view.subarray(10, 20)))
  for (const method of ['readInt8', 'readUInt8', 'readUInt16BE', 'readInt16BE', 'readInt16LE', 'readInt32BE', 'readInt32LE', 'readUInt32BE', 'readUInt16LE', 'readUInt32LE']) {
    assert.equal(view[method](25), data[method](26))
    if (!method.endsWith('8')) assert.throws(() => view[method](view.length - 1), RangeError)
  }
  for (let width = 1; width <= 6; width++) assert.equal(view.readUIntBE(5, width), data.readUIntBE(6, width))
  view.writeUInt16BE(316, 10)
  assert.equal(view.readUInt16BE(10), 316)
  view.writeUInt16LE(0x1234, 12)
  assert.equal(view.readUInt16LE(12), 0x1234)
  view.writeUInt32BE(0x12345678, 14)
  assert.equal(view.readUInt32BE(14), 0x12345678)
  view.writeUInt32LE(0x87654321, 18)
  assert.equal(view.readUInt32LE(18), 0x87654321)
})

test('browser SHA-256, incremental updates and CRC-32 agree with Node at block boundaries', () => {
  for (const data of ['', 'Roses 🌱', ...[1, 55, 56, 63, 64, 65, 127, 128, 1025, 90000].map(randomBytes)]) {
    assert.equal(hash('sha256', data), crypto.hash('sha256', data))
    assert.deepEqual(Buffer.from(hash('sha256', data, 'buffer')), crypto.hash('sha256', data, 'buffer'))
    assert.deepEqual(Buffer.from(hash('sha256', data, { outputEncoding: 'buffer' })), crypto.hash('sha256', data, { outputEncoding: 'buffer' }))
    assert.equal(crc32(data), zlib.crc32(data))
    const bytes = Buffer.from(data)
    let crc = 0
    const digest = createHash('sha256')
    for (let i = 0; i < bytes.length; i += 19) {
      const piece = bytes.subarray(i, i + 19)
      digest.update(piece)
      crc = crc32(piece, crc)
    }
    assert.equal(digest.digest('hex'), crypto.hash('sha256', bytes))
    assert.equal(crc, zlib.crc32(bytes))
    assert.throws(() => digest.update('more'))
  }
  assert.equal(createHash('sha256').update('\xff\x00é', 'latin1').digest('hex'), crypto.createHash('sha256').update('\xff\x00é', 'latin1').digest('hex'))
  assert.throws(() => createHash('unknown'))
})

test('browser DEFLATE matches Node for stored, fixed, dynamic and multiple blocks', () => {
  for (const data of [Buffer.alloc(0), randomBytes(91003), randomBytes(4096).map((n) => n % 8), Buffer.from('A long trail. '.repeat(20000))]) {
    for (const opts of [{ level: 0 }, { strategy: zlib.constants.Z_FIXED }, { level: 9 }]) {
      for (const [compress, inflate] of [[zlib.deflateRawSync, inflateRawSync], [zlib.deflateSync, inflateSync]]) {
        const packed = compress(data, opts)
        const bytes = inflate(packed, { maxOutputLength: data.length || 1 })
        assert.ok(bytes instanceof Bytes)
        assert.ok(bytes.equals(data))
        assert.throws(() => inflate(packed.subarray(0, -1)))
        if (data.length) assert.throws(() => inflate(packed, { maxOutputLength: data.length - 1 }), { code: 'ERR_BUFFER_TOO_LARGE' })
      }
    }
  }
})

test('browser inflation rejects corrupt checksums, reserved codes and malformed streams', () => {
  const packed = zlib.deflateSync('travel notes')
  packed[packed.length - 1] ^= 1
  assert.throws(() => inflateSync(packed))
  for (const data of [Buffer.from([7]), Buffer.from([1, 1, 0, 0, 0, 23]), Buffer.from([3, 2, 0]), ...Array.from({ length: 50 }, (_, i) => randomBytes(i))]) {
    const result = (inflate) => {
      try { return Buffer.from(inflate(data, { maxOutputLength: 1000 })) } catch { return null }
    }
    assert.deepEqual(result(inflateRawSync), result(zlib.inflateRawSync))
  }
})

test('browser worksheet inflation checks size while iterating', async () => {
  const data = randomBytes(200000)
  const packed = zlib.deflateRawSync(data)
  const collect = async (raw, size) => {
    const parts = []
    for await (const piece of inflateRawChunks(raw, { size })) parts.push(piece)
    return Buffer.concat(parts)
  }
  assert.deepEqual(await collect(packed, data.length), data)
  assert.deepEqual(await collect(zlib.deflateRawSync(Buffer.alloc(0)), 0), Buffer.alloc(0))
  const padded = Buffer.concat([Buffer.from('HDR'), packed, Buffer.from('TRL')])
  assert.deepEqual(await collect(padded.subarray(3, 3 + packed.length), data.length), data)
  await assert.rejects(collect(packed, data.length - 1))
  await assert.rejects(collect(packed.subarray(0, -3), data.length))
  await assert.rejects(collect(Buffer.from([0xff, 0xff, 0xff]), 10))
  for await (const piece of inflateRawChunks(packed, { size: data.length })) {
    assert.ok(piece.length > 0 && piece.length <= 65536)
    break
  }
  // Exercise fallback path when DecompressionStream is unavailable.
  const original = globalThis.DecompressionStream
  globalThis.DecompressionStream = undefined
  try {
    assert.deepEqual(await collect(packed, data.length), data)
    assert.deepEqual(await collect(zlib.deflateRawSync(Buffer.alloc(0)), 0), Buffer.alloc(0))
    await assert.rejects(collect(packed, data.length - 1))
  } finally {
    globalThis.DecompressionStream = original
  }
})

test('the local reader bundle produces the Node manifests with browser globals only', () => {
  const entry = 'src/adapters/read.js'
  const code = buildBundle(entry).replace(`load("${entry}")\n})()`, `return load("${entry}")\n})()`)
  const portable = vm.runInNewContext(code, { TextDecoder, TextEncoder })
  for (const input of [makePdf([{ text: 'Spring' }], { compress: true }), makeZip(docxFiles('<w:p/>')), makeZip(xlsxFiles([{ id: 1, name: 'Plants', rows: '' }]))]) {
    const options = { __proto__: null, scope: 's', bundle: 'b', version: '1' }
    assert.equal(JSON.stringify(portable.extractDocument(input, options)), JSON.stringify(extractDocument(input, options)))
  }
  // A CFF font needs signed 32-bit reads. Missing an operation can silently
  // force a fallback to byte keys rather than raising an exception.
  const input = readFileSync(new URL('../fixtures/documents/files/pikepdf-linearized.pdf', import.meta.url))
  const options = { __proto__: null, scope: 's', bundle: 'b', version: '1', fontKeys: 'glyphs', pdfText: 'builtin' }
  assert.equal(JSON.stringify(portable.extractPdf(input, options)), JSON.stringify(extractPdf(input, options)))
  assert.doesNotMatch(buildBundle('browser.js'), /demo\/shims/)
  assert.throws(() => buildBundle('src/adapters/pdftotext.js'), /cannot load/)
  assert.throws(() => buildBundle('src/bundle/node.js'), /cannot load/)
  assert.throws(() => buildBundle('src/adapters.js'), /cannot load/)
  assert.throws(() => buildBundle('src/bundle.js'), /cannot load/)
  // Bundle demo/app.js and confirm it parses without syntax errors and loads no forbidden Node modules.
  const appCode = buildBundle('demo/app.js')
  assert.ok(appCode.includes('demo/shims/zlib.js') && appCode.includes('demo/shims/crypto.js'))
  new Function(appCode)
})

test('browser-bundled ZIP and engine compare nested archives without Node globals', async () => {
  const zipCode = buildBundle('src/bundle/zip.js').replace('load("src/bundle/zip.js")\n})()', 'return load("src/bundle/zip.js")\n})()')
  const engCode = buildBundle('src/bundle/engine.js').replace('load("src/bundle/engine.js")\n})()', 'return load("src/bundle/engine.js")\n})()')
  const { openZipBundle } = vm.runInNewContext(zipCode, { TextDecoder, TextEncoder })
  const { compareBundles } = vm.runInNewContext(engCode, { TextDecoder, TextEncoder, AbortSignal, URL })
  const before = makeZip({ 'notes.txt': 'First version.\n', 'doc.docx': makeZip(docxFiles('<w:p><w:r><w:t>Before</w:t></w:r></w:p>')) })
  const after = makeZip({ 'notes.txt': 'First version.\n', 'doc.docx': makeZip(docxFiles('<w:p><w:r><w:t>After</w:t></w:r></w:p>')) })
  const report = await compareBundles(openZipBundle(new Uint8Array(before)), openZipBundle(new Uint8Array(after)))
  assert.equal(report.complete, true)
  assert.deepEqual([...report.changed.map((entry) => entry.afterPath)], ['doc.docx'])
  assert.equal(report.unchangedCount, 1)
})

test('demo compaction preserves multiline strings, line breaks, and notices', () => {
  const code = '  // Inline note\n  const x = `A`; // value\n  // Copyright and license\n  return x\n'
  const out = compact(code)
  assert.doesNotMatch(out, /Inline note/)
  assert.doesNotMatch(out, /\/\/ value/)
  assert.match(out, /Copyright and license/)
  assert.equal(vm.runInNewContext(`(() => { ${out} })()`), 'A')
  for (const value of ['`a\n  // b\n  c`', "'a\\\n  b'", '/*\n  // */\n  4', '10 / 2 + /a\\/b/.test("a/b")']) {
    const script = `  const x = ${value}\n  x`
    assert.equal(vm.runInNewContext(compact(script)), vm.runInNewContext(script))
  }
})
