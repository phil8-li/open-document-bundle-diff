// Preload only in child processes. Keep explicit levels (including the high-ratio ZIPs).
import { syncBuiltinESMExports } from 'node:module'
import zlib from 'node:zlib'

for (const name of ['deflateSync', 'deflateRawSync']) {
  const compress = zlib[name]
  zlib[name] = (bytes, options) => compress(bytes, { level: 1, memLevel: 9, ...options })
}
syncBuiltinESMExports()
