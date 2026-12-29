import { spawnSync } from 'node:child_process'
import { isPlainObject, isNonEmptyString } from '../validation.js'

/** This module stays out of the demo. Only the caller can choose to run a local program. */
export function createPdftotextExtractor(options = {}) {
  if (!isPlainObject(options) || Object.keys(options).some((key) => !['command', 'timeoutMs', 'maxOutputBytes', 'raw'].includes(key))) {
    throw new Error('invalid options')
  }
  const { command = 'pdftotext', timeoutMs = 30_000, maxOutputBytes = 64 * 1024 * 1024, raw = true } = options
  if (!isNonEmptyString(command) || command.includes('\0') || typeof raw !== 'boolean' ||
      ![timeoutMs, maxOutputBytes].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('invalid options')
  const args = ['-enc', 'UTF-8', ...(raw ? ['-raw'] : []), '-', '-']
  function extract(input) {
    let result
    try {
      result = spawnSync(command, args, {
        input, timeout: timeoutMs, maxBuffer: maxOutputBytes, shell: false, windowsHide: true,
      })
    } catch {
      throw new Error('pdftotext failed')
    }
    if (result.error?.code === 'ENOENT') throw new Error('pdftotext is not available')
    if (result.error || result.status !== 0) throw new Error('pdftotext failed')
    const pages = result.stdout.toString('utf8').split('\f')
    if (pages.at(-1) === '') pages.pop()
    return pages
  }
  extract.extractorName = 'pdftotext'
  return extract
}
