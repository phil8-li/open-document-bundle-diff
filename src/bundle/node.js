import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareCodeUnits } from '../validation.js'
import { baseName, bundleError, Listing, sourceLimits } from './source.js'
import { openZipBundle } from './zip.js'

const NOFOLLOW = constants.O_NOFOLLOW ?? 0
const NONBLOCK = constants.O_NONBLOCK ?? 0
const OPEN_FLAGS = constants.O_RDONLY | NOFOLLOW | NONBLOCK

function toFsPath(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) {
    if (input.protocol !== 'file:') throw new Error('invalid bundle source')
    return fileURLToPath(input)
  }
  throw new Error('invalid bundle source')
}

function mapFsError(error) {
  if (error?.code === 'ELOOP') return bundleError('symlink')
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return bundleError('notPermitted')
  return bundleError('damaged')
}

async function assertNoSymlinkParents(rootPath, segments) {
  let current = rootPath
  for (let i = 0; i < segments.length; i += 1) {
    let st
    try {
      st = await lstat(current)
    } catch (error) {
      throw mapFsError(error)
    }
    if (st.isSymbolicLink()) throw bundleError('symlink')
    if (!st.isDirectory()) throw bundleError('damaged')
    if (i < segments.length - 1) current = path.join(current, segments[i])
  }
}

async function readExact(handle, size) {
  const out = new Uint8Array(size)
  let offset = 0
  while (offset < size) {
    const { bytesRead } = await handle.read(out, offset, size - offset, offset)
    if (bytesRead === 0) throw bundleError('damaged')
    offset += bytesRead
  }
  const extra = new Uint8Array(1)
  const { bytesRead } = await handle.read(extra, 0, 1, size)
  if (bytesRead !== 0) throw bundleError('damaged')
  return out
}

async function readFolderFile(rootPath, segments, size, limits) {
  await assertNoSymlinkParents(rootPath, segments)
  const fullPath = path.join(rootPath, ...segments)
  let handle
  try {
    handle = await open(fullPath, OPEN_FLAGS)
  } catch (error) {
    throw mapFsError(error)
  }
  try {
    const st = await handle.stat()
    if (!st.isFile()) throw bundleError('damaged')
    if (st.size > limits.maxFileBytes) throw bundleError('tooLarge')
    if (st.size !== size) throw bundleError('damaged')
    return await readExact(handle, size)
  } catch (error) {
    if (error?.code && ['symlink', 'tooLarge', 'notPermitted', 'damaged'].includes(error.code)) throw error
    throw mapFsError(error)
  } finally {
    await handle.close()
  }
}

async function readArchiveFile(filePath, limits) {
  let handle
  try {
    handle = await open(filePath, OPEN_FLAGS)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' || error?.code === 'ELOOP') {
      throw bundleError('NOT_FOUND')
    }
    throw mapFsError(error)
  }
  try {
    const st = await handle.stat()
    if (!st.isFile()) throw bundleError('NOT_FOUND')
    const maxArchiveBytes = limits.maxTotalBytes + limits.maxEntries * 1024 + 1024 * 1024
    if (st.size > maxArchiveBytes) throw bundleError('LIMIT_EXCEEDED')
    const buf = await handle.readFile()
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  } finally {
    await handle.close()
  }
}

/** Lists a folder without following symbolic links, opening files lazily on read. */
export async function openFolderBundle(input, options = {}) {
  const limits = sourceLimits(options)
  const rawPath = toFsPath(input)
  if (!rawPath) throw bundleError('NOT_FOUND')
  const rootPath = path.resolve(rawPath)

  let rootStat
  try {
    rootStat = await lstat(rootPath)
  } catch {
    throw bundleError('NOT_FOUND')
  }
  if (!rootStat.isDirectory()) throw bundleError('NOT_FOUND')

  const name = baseName(rootPath, 'folder')
  const listing = new Listing('folder', name, limits)

  async function walk(segments, relDir) {
    const dirPath = segments.length ? path.join(rootPath, ...segments) : rootPath
    let entries
    try {
      const st = await lstat(dirPath)
      if (!st.isDirectory()) {
        listing.source.unlisted.push(relDir)
        return
      }
      entries = await readdir(dirPath, { withFileTypes: true })
    } catch {
      listing.source.unlisted.push(relDir)
      return
    }
    entries.sort((a, b) => compareCodeUnits(a.name, b.name))

    for (const dirent of entries) {
      const rawName = dirent.name
      const relPath = relDir ? `${relDir}/${rawName}` : rawName
      const nfcPath = relPath.normalize('NFC')
      const childSegments = [...segments, rawName]
      const fullPath = path.join(rootPath, ...childSegments)

      if (dirent.isSymbolicLink()) {
        listing.add(nfcPath, 0, 'symlink', async () => { throw bundleError('symlink') })
        continue
      }
      if (dirent.isDirectory()) {
        if (listing.add(nfcPath, 0, null, null)) await walk(childSegments, nfcPath)
        continue
      }

      let st
      try {
        st = await lstat(fullPath)
      } catch (error) {
        const reason = error?.code === 'EACCES' || error?.code === 'EPERM' ? 'notPermitted' : 'damaged'
        listing.add(nfcPath, 0, reason, async () => { throw bundleError(reason) })
        continue
      }
      if (st.isSymbolicLink()) {
        listing.add(nfcPath, 0, 'symlink', async () => { throw bundleError('symlink') })
        continue
      }
      if (st.isDirectory()) {
        if (listing.add(nfcPath, 0, null, null)) await walk(childSegments, nfcPath)
        continue
      }
      if (!st.isFile()) {
        listing.add(nfcPath, 0, 'damaged', async () => { throw bundleError('damaged') })
        continue
      }
      const size = st.size
      listing.add(nfcPath, size, null, () => readFolderFile(rootPath, childSegments, size, limits))
    }
  }

  await walk([], '')
  return listing.finish()
}

/** Opens a folder path, ZIP file path, file URL, or returns an already-opened BundleSource. */
export async function openBundle(input, options = {}) {
  const limits = sourceLimits(options)
  if (input && typeof input === 'object' && !(input instanceof URL)) {
    if (Array.isArray(input.entries) && Array.isArray(input.unlisted) && Array.isArray(input.skipped)) {
      return input
    }
    throw new Error('invalid bundle source')
  }
  const rawPath = toFsPath(input)
  if (!rawPath) throw bundleError('NOT_FOUND')
  const target = path.resolve(rawPath)

  let st
  try {
    st = await lstat(target)
  } catch {
    throw bundleError('NOT_FOUND')
  }
  if (st.isDirectory()) return openFolderBundle(target, { limits })
  if (st.isFile()) {
    const bytes = await readArchiveFile(target, limits)
    return openZipBundle(bytes, { name: baseName(target, 'archive.zip'), limits })
  }
  throw bundleError('NOT_FOUND')
}
