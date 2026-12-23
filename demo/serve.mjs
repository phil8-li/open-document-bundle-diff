// Serves this folder on your own machine: node demo/serve.mjs [port]
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

// Only these files are served, so a crafted path cannot reach anything else.
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.bundle.js': ['app.bundle.js', 'text/javascript; charset=utf-8'],
  '/vendor/palette.css': ['vendor/palette.css', 'text/css; charset=utf-8'],
  '/vendor/tokens.css': ['vendor/tokens.css', 'text/css; charset=utf-8'],
}

export function createDemoServer() {
  return createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost')
    if (!Object.hasOwn(FILES, pathname) || (request.method !== 'GET' && request.method !== 'HEAD')) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found\n')
      return
    }
    const [file, type] = FILES[pathname]
    const body = await readFile(new URL(file, import.meta.url))
    response.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:",
      'x-content-type-options': 'nosniff',
    })
    response.end(request.method === 'HEAD' ? undefined : body)
  })
}

if (import.meta.main ?? process.argv[1]?.endsWith('serve.mjs')) {
  const port = Number(process.argv[2] ?? 4173)
  createDemoServer().listen(port, '127.0.0.1', () => {
    console.log(`Revision explorer: http://127.0.0.1:${port}`)
  })
}
