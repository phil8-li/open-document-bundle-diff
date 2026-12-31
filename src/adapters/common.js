import { createHash } from 'node:crypto'
import { isUint8Array } from '../bytes.js'
import { compareCodeUnits, isNonEmptyString, isPlainObject } from '../validation.js'

// Recorded in provenance. Bump with the package version: a new parser can produce new content keys.
export const PARSER = 'open-document-bundle-diff/adapters'
export const PARSER_VERSION = '0.6.0'

const DEFAULT_LIMITS = {
  maxBytes: 64 * 1024 * 1024,
  maxUncompressedBytes: 256 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxEntries: 10_000,
  maxPages: 10_000,
  maxSheets: 1_000,
  maxCells: 1_000_000,
  maxObjects: 500_000,
}

const OPTION_KEYS = ['scope', 'bundle', 'version', 'revision', 'parentRevision', 'extractedAt', 'limits']

/** `more` names the options that only one adapter has. */
export function parseOptions(options, more = []) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  for (const key of Object.keys(options)) if (![...OPTION_KEYS, ...more].includes(key)) throw new Error('invalid options')
  const {
    scope, bundle, version, revision, parentRevision, extractedAt = null, limits,
    fontKeys = 'bytes', pdfText, decodeFilters = 'flate', pageLinks = false, annotations = false, normalizeOffsets = false,
  } = options
  if (!isNonEmptyString(scope) || !isNonEmptyString(bundle) || !isNonEmptyString(version)) {
    throw new Error('invalid options')
  }
  if (revision !== undefined && !isNonEmptyString(revision)) throw new Error('invalid options')
  if (parentRevision !== undefined && parentRevision !== null && !isNonEmptyString(parentRevision)) {
    throw new Error('invalid options')
  }
  if (extractedAt !== null && !isNonEmptyString(extractedAt)) throw new Error('invalid options')
  if (fontKeys !== 'bytes' && fontKeys !== 'glyphs') throw new Error('invalid options')
  if (decodeFilters !== 'flate' && decodeFilters !== 'all') throw new Error('invalid options')
  if (typeof pageLinks !== 'boolean') throw new Error('invalid options')
  if (typeof annotations !== 'boolean') throw new Error('invalid options')
  if (typeof normalizeOffsets !== 'boolean') throw new Error('invalid options')
  if (pdfText !== undefined && pdfText !== 'builtin' && typeof pdfText !== 'function') throw new Error('invalid options')
  if (typeof pdfText === 'function' && pdfText.extractorName != null && !isNonEmptyString(pdfText.extractorName)) {
    throw new Error('invalid options')
  }
  return {
    identity: {
      scope,
      bundle,
      version,
      ...(revision !== undefined && { revision }),
      ...(parentRevision !== undefined && { parentRevision }),
    },
    extractedAt,
    fontKeys,
    decodeFilters,
    pageLinks,
    annotations,
    normalizeOffsets,
    pdfText,
    limits: parseAdapterLimits(limits),
  }
}

export function parseAdapterLimits(limits = {}) {
  if (!isPlainObject(limits)) throw new Error('invalid options')
  for (const [key, value] of Object.entries(limits)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key) || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error('invalid options')
    }
  }
  return { ...DEFAULT_LIMITS, ...limits }
}

export function readInput(input, limits) {
  if (!isUint8Array(input)) throw new Error('invalid document input')
  if (input.byteLength > limits.maxBytes) throw new Error('document exceeds maxBytes')
  // Copy, so a caller changing the buffer later cannot affect the result.
  return Buffer.from(input)
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex')

/** Counts decompressed bytes across the whole document. */
export class ByteBudget {
  constructor({ maxUncompressedBytes }) {
    this.remaining = maxUncompressedBytes
  }

  spend(bytes) {
    this.remaining -= bytes
    if (this.remaining < 0) throw new Error('document exceeds maxUncompressedBytes')
  }
}

// What the manifest still says about content that was not interpreted. `content`: its data was read
// and compared, but not evaluated. `address`: only where it points was compared. `bytes`: only its
// stored bytes were compared. `none`: it was not read, so the manifest is incomplete.
const COVERAGE = {
  formula: 'content',
  trackedChange: 'content',
  externalLink: 'address',
  activeX: 'bytes',
  chart: 'bytes',
  embeddedFile: 'bytes',
  embeddedObject: 'bytes',
  image: 'bytes',
  javascript: 'bytes',
  launchAction: 'bytes',
  macro: 'bytes',
  richMedia: 'bytes',
  signature: 'bytes',
  streamFilter: 'bytes',
  textNotExtracted: 'bytes',
  xfa: 'bytes',
  damagedStream: 'none',
  damagedStructure: 'none',
  encrypted: 'none',
  externalStream: 'none',
  missingPart: 'none',
}

/** Collects content that was found but not interpreted. */
export class UnsupportedContent {
  constructor() {
    this.entries = new Map()
  }

  add(kind, location, count = 1) {
    if (count === 0) return
    const key = JSON.stringify([kind, location])
    const entry = this.entries.get(key) ?? { kind, location, count: 0, coverage: COVERAGE[kind] }
    entry.count += count
    this.entries.set(key, entry)
  }

  /** False when something was not read at all, so a missing item proves nothing. */
  get complete() {
    return [...this.entries.values()].every((entry) => entry.coverage !== 'none')
  }

  /** Every entry only adds doubt: no outcome says that a file was understood. PDF text is always best effort. */
  outcome(format, anythingRead) {
    if (!this.complete && !anythingRead) return 'unsupported'
    return format !== 'pdf' && [...this.entries.values()].every((entry) => entry.coverage === 'content') ? 'full' : 'partial'
  }

  list() {
    return [...this.entries.values()].sort(
      (a, b) => compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.location, b.location),
    )
  }
}

export function buildManifest({ bytes, format, opts, items, unsupported, anythingRead = true, ...extra }) {
  return {
    ...opts.identity,
    complete: unsupported.complete,
    items: items.sort((a, b) => compareCodeUnits(a.id, b.id)),
    provenance: {
      format,
      parser: PARSER,
      parserVersion: PARSER_VERSION,
      byteLength: bytes.length,
      sha256: sha256(bytes),
      extractedAt: opts.extractedAt,
    },
    outcome: unsupported.outcome(format, anythingRead),
    unsupportedContent: unsupported.list(),
    ...extra,
  }
}
