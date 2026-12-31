import { compareSources, parseBundleOptions } from './bundle/engine.js'
import { openBundle } from './bundle/node.js'
import { bundleError } from './bundle/source.js'

export { openFileBundle, openFolderBundle } from './bundle/node.js'
export { openZipBundle } from './bundle/zip.js'
export { formatBundleReport } from './bundle/format.js'

/** Open paths in Node only; the browser uses compareBundles from the engine directly. */
export async function compareBundles(before, after, options) {
  const opts = parseBundleOptions(options)
  const left = await openBundle(before, { limits: opts.limits })
  opts.signal?.throwIfAborted()
  const right = await openBundle(after, { limits: opts.limits })
  const single = [left, right].filter(({ kind }) => kind === 'file').length
  if (single === 1 && [left, right].some(({ kind }) => ['folder', 'zip', 'files'].includes(kind))) throw bundleError('MIXED_INPUTS')
  // Whoever names two files has said that they belong together, whatever they are called.
  if (single === 2 && !opts.hasIds && left.entries.length === 1 && right.entries.length === 1) {
    opts.before = new Map([[left.entries[0].path, 'file']])
    opts.after = new Map([[right.entries[0].path, 'file']])
  }
  return compareSources(left, right, opts)
}
