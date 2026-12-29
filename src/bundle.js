import { compareSources, parseBundleOptions } from './bundle/engine.js'
import { openBundle } from './bundle/node.js'

export { openFolderBundle } from './bundle/node.js'
export { openZipBundle } from './bundle/zip.js'
export { formatBundleReport } from './bundle/format.js'

/** Open paths in Node only; the browser uses compareBundles from the engine directly. */
export async function compareBundles(before, after, options) {
  const opts = parseBundleOptions(options)
  const left = await openBundle(before, { limits: opts.limits })
  opts.signal?.throwIfAborted()
  const right = await openBundle(after, { limits: opts.limits })
  return compareSources(left, right, opts)
}
