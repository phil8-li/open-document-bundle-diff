import { createReadStream } from 'node:fs'
import { mkdtemp, open, readdir, realpath, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { isPlainObject } from './validation.js'

const PREFIX = 'open-document-bundle-diff-spill-'

// Fixed-text errors that compareJsonlStreams may pass to its caller unchanged.
function spillError(message) {
  return Object.assign(new Error(message), { spillSafe: true })
}

function parseOptions(options, allowed) {
  if (options === undefined) return {}
  if (!isPlainObject(options)) throw new Error('invalid options')
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) throw new Error('invalid options')
  }
  if (options.parentDir !== undefined && (typeof options.parentDir !== 'string' || !options.parentDir)) {
    throw new Error('invalid options')
  }
  return options
}

/**
 * Spill storage in a private temporary directory. Each comparison gets a new directory
 * (mode 0700), which is deleted when the comparison succeeds or fails.
 */
export function createTempDirSpill(options) {
  const { parentDir = os.tmpdir(), maxBytes = Infinity } = parseOptions(options, ['parentDir', 'maxBytes'])
  if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)) {
    throw new Error('invalid options')
  }

  return {
    async open() {
      const dir = await mkdtemp(path.join(await realpath(parentDir), PREFIX))
      const files = new Map()
      let storedBytes = 0

      return {
        async write(name, chunks) {
          const file = { path: path.join(dir, `${files.size}-${name}`), size: 0, crc: 0 }
          files.set(name, file)
          const handle = await open(file.path, 'wx', 0o600)
          try {
            for await (const chunk of chunks) {
              storedBytes += chunk.length
              if (storedBytes > maxBytes) throw spillError('spill storage limit exceeded')
              await handle.writeFile(chunk)
              file.size += chunk.length
              file.crc = crc32(chunk, file.crc)
            }
          } finally {
            await handle.close()
          }
        },

        async *read(name) {
          const file = files.get(name)
          let size = 0
          let crc = 0
          for await (const chunk of createReadStream(file.path, { highWaterMark: 64 * 1024 })) {
            size += chunk.length
            crc = crc32(chunk, crc)
            yield chunk
          }
          if (size !== file.size || crc !== file.crc) throw spillError('spill storage failure')
        },

        async remove(name) {
          const file = files.get(name)
          await rm(file.path)
          storedBytes -= file.size
        },

        async close() {
          await rm(dir, { recursive: true, force: true })
        },
      }
    },
  }
}

/**
 * Delete spill directories left behind by a killed process. Leftovers are never read, so this
 * only frees disk space. Pick an age longer than your longest comparison.
 */
export async function removeStaleSpillDirs(options) {
  const { parentDir = os.tmpdir(), olderThanMs } = parseOptions(options, ['parentDir', 'olderThanMs'])
  if (!Number.isSafeInteger(olderThanMs) || olderThanMs < 0) throw new Error('invalid options')
  const cutoff = Date.now() - olderThanMs
  let removed = 0
  for (const entry of await readdir(parentDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue
    const dir = path.join(parentDir, entry.name)
    const { mtimeMs } = await stat(dir)
    if (mtimeMs > cutoff) continue
    await rm(dir, { recursive: true, force: true })
    removed += 1
  }
  return removed
}
