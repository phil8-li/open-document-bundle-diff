export function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isRecordObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export function compareCodeUnits(a, b) {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function assertValidItem(item) {
  if (!isRecordObject(item)) throw new Error('invalid item')
  const { id, label, content } = item
  if (!isNonEmptyString(id) || !isNonEmptyString(label) || !isNonEmptyString(content)) {
    throw new Error('invalid item')
  }
  return { id, label, content }
}

export function indexFlatManifest(snapshot) {
  if (!isRecordObject(snapshot)) throw new Error('invalid manifest')
  const { scope, bundle, version, complete, items } = snapshot
  if (
    !isNonEmptyString(scope) ||
    !isNonEmptyString(bundle) ||
    !isNonEmptyString(version) ||
    typeof complete !== 'boolean' ||
    !Array.isArray(items)
  ) {
    throw new Error('invalid manifest')
  }
  const map = new Map()
  for (const rawItem of items) {
    const { id, label, content } = assertValidItem(rawItem)
    if (map.has(id)) throw new Error('invalid item')
    map.set(id, { label, content })
  }
  return map
}

export function assertCompatiblePair(before, after) {
  if (
    before.scope !== after.scope ||
    before.bundle !== after.bundle ||
    before.version === after.version
  ) {
    throw new Error('incompatible manifests')
  }
}

function readIncludeUnchanged({ includeUnchanged = false }) {
  if (typeof includeUnchanged !== 'boolean') throw new Error('invalid options')
  return includeUnchanged
}

export function parseCompareOptions(options = {}) {
  if (!isPlainObject(options) || Object.keys(options).some((key) => key !== 'includeUnchanged')) {
    throw new Error('invalid options')
  }
  return readIncludeUnchanged(options)
}

export function parseComparePartitionsOptions(options, more = []) {
  if (options === undefined) {
    return { allowCrossPartitionMoves: true }
  }
  if (!isPlainObject(options)) {
    throw new Error('invalid options')
  }
  const allowed = new Set(['allowCrossPartitionMoves', ...more])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) throw new Error('invalid options')
  }
  const allowCrossPartitionMoves =
    options.allowCrossPartitionMoves === undefined ? true : options.allowCrossPartitionMoves
  if (typeof allowCrossPartitionMoves !== 'boolean') {
    throw new Error('invalid options')
  }
  if (more.includes('includeUnchanged')) {
    return { allowCrossPartitionMoves, includeUnchanged: readIncludeUnchanged(options) }
  }
  return { allowCrossPartitionMoves }
}

export function hasPartitionedShape(manifest) {
  return (
    isRecordObject(manifest) &&
    Array.isArray(manifest.partitions) &&
    !('items' in manifest && manifest.items !== undefined)
  )
}

export function isPartitionedManifest(manifest) {
  if (!hasPartitionedShape(manifest)) return false
  const { scope, bundle, version, complete, partitions, revision, parentRevision } = manifest
  if (
    !isNonEmptyString(scope) ||
    !isNonEmptyString(bundle) ||
    !isNonEmptyString(version) ||
    typeof complete !== 'boolean'
  ) {
    return false
  }
  if (revision !== undefined && !isNonEmptyString(revision)) return false
  if (
    parentRevision !== undefined &&
    parentRevision !== null &&
    !isNonEmptyString(parentRevision)
  ) {
    return false
  }
  for (const part of partitions) {
    if (!isRecordObject(part)) return false
    if (
      !isNonEmptyString(part.id) ||
      typeof part.complete !== 'boolean' ||
      (part.sealed !== undefined && typeof part.sealed !== 'boolean') ||
      !Array.isArray(part.items)
    ) {
      return false
    }
    for (const item of part.items) {
      if (
        !isRecordObject(item) ||
        !isNonEmptyString(item.id) ||
        !isNonEmptyString(item.label) ||
        !isNonEmptyString(item.content)
      ) {
        return false
      }
    }
  }
  return true
}
