import { createInflateRaw } from 'node:zlib'

const CHUNK_BYTES = 64 * 1024
const invalid = () => new Error('invalid zip archive')

/** Decompresses raw DEFLATE bytes in 64 KB steps, stopping if output passes `size`. */
export async function* inflateRawChunks(raw, { size }) {
  if (!Number.isSafeInteger(size) || size < 0) throw invalid()
  const stream = createInflateRaw({ chunkSize: CHUNK_BYTES, highWaterMark: CHUNK_BYTES, maxOutputLength: Math.max(1, size) })
  let written = 0
  let endedInput = false
  let emitted = 0
  let done = false
  let failure = null
  let wake = null
  const queue = []

  const notify = () => {
    if (!wake) return
    const resolve = wake
    wake = null
    resolve()
  }

  stream.on('data', (chunk) => {
    emitted += chunk.length
    if (emitted > size) {
      failure ??= invalid()
      stream.destroy()
      notify()
      return
    }
    queue.push(chunk)
    stream.pause()
    notify()
  })
  stream.on('drain', notify)
  stream.on('error', () => {
    failure ??= invalid()
    notify()
  })
  stream.on('end', () => {
    done = true
    notify()
  })
  stream.on('close', () => {
    if (!done && !failure) failure = invalid()
    notify()
  })

  const feed = () => {
    if (done || failure || endedInput) return
    while (written < raw.length && queue.length === 0 && !failure && !done) {
      const end = Math.min(raw.length, written + CHUNK_BYTES)
      const slice = raw.subarray(written, end)
      written = end
      const ok = stream.write(slice)
      if (!ok) break
    }
    if (written >= raw.length && !endedInput && !failure && !done) {
      endedInput = true
      stream.end()
    }
  }

  try {
    while (true) {
      while (queue.length > 0) {
        const chunk = queue.shift()
        if (chunk.length <= CHUNK_BYTES) {
          yield chunk
        } else {
          for (let at = 0; at < chunk.length; at += CHUNK_BYTES) {
            yield chunk.subarray(at, Math.min(chunk.length, at + CHUNK_BYTES))
          }
        }
      }
      if (failure) throw failure
      if (done) break
      if (stream.isPaused()) stream.resume()
      feed()
      if (queue.length === 0 && !failure && !done) {
        await new Promise((resolve) => {
          wake = resolve
        })
      }
    }
    if (emitted !== size) throw invalid()
  } finally {
    if (!stream.destroyed) stream.destroy()
  }
}
