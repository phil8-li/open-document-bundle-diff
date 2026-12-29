import { parseAdapterLimits } from '../adapters/common.js'
import { compareCodeUnits, isNonEmptyString, isPlainObject } from '../validation.js'

const DEFAULT_LIMITS = {
  maxEntries: 10_000,
  maxDepth: 64,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxCompressionRatio: 200,
}

export function parseLimits(limits = {}) {
  if (!isPlainObject(limits)) throw new Error('invalid options')
  const { document = {}, ...rest } = limits
  for (const [key, value] of Object.entries(rest)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key) || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error('invalid options')
    }
  }
  parseAdapterLimits(document)
  return { ...DEFAULT_LIMITS, ...rest, document: { ...document } }
}

export function sourceLimits(options, allowName = false) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  for (const key of Object.keys(options)) {
    if (key !== 'limits' && !(allowName && key === 'name')) throw new Error('invalid options')
  }
  if (allowName && options.name !== undefined && !isNonEmptyString(options.name)) throw new Error('invalid options')
  return parseLimits(options.limits)
}

export function baseName(raw, fallback = 'bundle') {
  const parts = String(raw).replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts.at(-1) || fallback
}

export function bundleError(code) {
  const message = {
    NOT_FOUND: 'bundle not found',
    UNSAFE_PATH: 'unsafe bundle archive',
    DUPLICATE_PATH: 'unsafe bundle archive',
    INVALID_ARCHIVE: 'invalid bundle archive',
    UNSUPPORTED_ARCHIVE: 'unsupported bundle archive',
    LIMIT_EXCEEDED: 'bundle exceeds limits',
  }[code] ?? 'unreadable bundle entry'
  return Object.assign(new Error(message), { code })
}

const ignored = (name) => name === '.git' || name === '__MACOSX'

/** Shared listing policy. Consumers get lazy reads, not in-memory copies of a folder. */
export class Listing {
  constructor(kind, name, limits) {
    this.source = { kind, name: name.normalize('NFC'), entries: [], unlisted: [], skipped: [] }
    this.limits = limits
    this.count = 0
    this.total = 0
    this.paths = new Set()
  }

  add(path, size, problem, read) {
    const directory = !read
    const parts = path.split('/')
    const name = parts.at(-1)
    this.count += 1
    this.total += size
    const depth = directory ? parts.length : parts.length - 1
    if (depth > this.limits.maxDepth || this.count > this.limits.maxEntries || this.total > this.limits.maxTotalBytes) {
      throw bundleError('LIMIT_EXCEEDED')
    }
    if (this.paths.has(path)) throw bundleError('DUPLICATE_PATH')
    this.paths.add(path)
    if (parts.slice(0, -1).some(ignored) || (directory ? ignored(name) :
      ['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(name) || name.startsWith('~$'))) {
      this.source.skipped.push(directory ? `${path}/` : path)
      return false
    }
    if (directory) return true
    if (!problem && size > this.limits.maxFileBytes) problem = 'tooLarge'
    this.source.entries.push({
      path, size, problem,
      async read() {
        if (problem) throw bundleError(problem)
        const bytes = await read()
        if (bytes.length !== size) throw bundleError('damaged')
        return bytes
      },
    })
  }

  finish() {
    this.source.entries.sort((a, b) => compareCodeUnits(a.path, b.path))
    this.source.skipped.sort(compareCodeUnits)
    this.source.unlisted.sort(compareCodeUnits)
    return this.source
  }
}
