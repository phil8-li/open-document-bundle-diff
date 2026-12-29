import { bundleError, Listing, sourceLimits } from './source.js'

/** A directory selected in a browser. webkitRelativePath includes the selected folder itself. */
export function openFilesBundle(fileList, options = {}) {
  const limits = sourceLimits(options)
  if (!fileList || typeof fileList[Symbol.iterator] !== 'function') throw new Error('invalid options')
  const files = Array.from(fileList)
  const root = files[0]?.webkitRelativePath?.split('/')[0] || 'files'
  const listing = new Listing('files', root, limits)
  for (const file of files) {
    const path = file.webkitRelativePath ? file.webkitRelativePath.slice(root.length + 1) : file.name
    if (!path || (file.webkitRelativePath && !file.webkitRelativePath.startsWith(`${root}/`)) ||
        path.includes('\\') || /[\x00-\x1f\x7f-\x9f]/.test(path) ||
        path.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw bundleError('UNSAFE_PATH')
    }
    listing.add(path.normalize('NFC'), file.size, null, async () => {
      try {
        return new Uint8Array(await file.arrayBuffer())
      } catch {
        throw bundleError('notPermitted')
      }
    })
  }
  return listing.finish()
}
