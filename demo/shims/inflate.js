import { inflateRawSync } from './zlib.js'

// Prefer the browser's streaming decoder for large worksheet XML. Older
// browsers without raw DEFLATE still get the synchronous reader's output cap.
export async function* inflateRawChunks(raw, { size }) {
  let stream
  try {
    stream = new DecompressionStream('deflate-raw')
  } catch {
    const bytes = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) })
    if (bytes.length !== size) throw new Error('invalid compressed data')
    for (let i = 0; i < size; i += 65536) yield bytes.subarray(i, i + 65536)
    return
  }
  const reader = new Blob([raw]).stream().pipeThrough(stream).getReader()
  let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.length
      if (total > size) throw new Error('invalid compressed data')
      for (let i = 0; i < value.length; i += 65536) yield value.subarray(i, i + 65536)
    }
    if (total !== size) throw new Error('invalid compressed data')
  } finally {
    await reader.cancel().catch(() => {})
  }
}
