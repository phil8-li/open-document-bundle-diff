// npm run og -- --chrome /path/to/chrome   (or set CHROME_PATH)
// node site/og-gen.mjs --check              (no browser or fonts required)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import entity from './entity.json' with { type: 'json' }
import pkg from '../package.json' with { type: 'json' }

const { values } = parseArgs({ options: { check: { type: 'boolean' }, chrome: { type: 'string' } } })
const xml = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

// Break lines here, not in Chrome: the same source must produce identical SVG on every platform.
function lines(text, width) {
  const result = []
  for (const word of text.split(/\s+/)) {
    if (!result.length || result.at(-1).length + word.length + 1 > width) result.push(word)
    else result[result.length - 1] += ' ' + word
  }
  return result
}

function socialCard({ packageName, headline, description, facts, license, owner }) {
  const title = lines(headline, 24)
  const body = lines(description, 50)
  const top = Math.round(322 - (title.length * 50 + body.length * 27) / 2)
  assert.ok(top > 127, 'Shorten the headline or description for the social card')
  const rows = [
    ['notes', 'changed', 'The words changed.', '#172554', '#60a5fa'],
    ['checklist', 'removed', 'The complete list confirms it is gone.', '#2c0d14', '#fda4af'],
    ['map', 'unknownAfter', 'The folder could not be read.', '#451a03', '#fbbf24'],
  ]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="Arial, sans-serif">
  <rect width="1200" height="630" fill="#0b1120"/>
  <path d="M64 110H1136M64 524H1136" stroke="#334155"/>
  <g transform="translate(64 36)">
    <rect width="44" height="44" rx="10" fill="#172554" stroke="#60a5fa" stroke-width="2"/>
    <path d="M8 9h11v26H8zM24 9h12v14H24z" fill="#eff6ff"/>
    <path d="M30 26L36 32L30 38L24 32Z" fill="#f59e0b"/>
    <text x="60" y="30" fill="#93c5fd" font-size="25" font-weight="700">${xml(packageName)} · v${xml(pkg.version)}</text>
  </g>
  <g fill="#f8fafc" font-size="44" font-weight="700" letter-spacing="-0.8">
${title.map((line, i) => `    <text x="64" y="${top + 32 + i * 50}">${xml(line)}</text>`).join('\n')}
  </g>
  <g fill="#cbd5e1" font-size="21">
${body.map((line, i) => `    <text x="64" y="${top + title.length * 50 + 33 + i * 27}">${xml(line)}</text>`).join('\n')}
  </g>
  <g transform="translate(686 139)" font-family="monospace">
    <rect width="450" height="356" rx="16" fill="#0f172a" stroke="#334155" stroke-width="2"/>
    <text x="22" y="35" fill="#cbd5e1" font-size="17">compareAdjacent(march, april)</text>
${rows.map(([name, status, note, bg, accent], i) => `    <g transform="translate(16 ${54 + i * 96})">
      <rect width="418" height="84" rx="10" fill="${bg}" stroke="${accent}"/>
      <text x="16" y="33" fill="#f8fafc" font-size="21" font-weight="700">${name}</text>
      <text x="402" y="33" text-anchor="end" fill="${accent}" font-size="18" font-weight="700">${status}</text>
      <text x="16" y="62" fill="#e2e8f0" font-size="16">${note}</text>
    </g>`).join('\n')}
  </g>
  <g font-size="20" fill="#94a3b8">
    <text x="64" y="583">${xml(facts.tests)} tests · ${xml(facts.dependencies)} runtime dependencies · ${xml(license)}</text>
    <text x="1136" y="583" text-anchor="end">${xml(owner.name)} · ${xml(owner.githubHandle)}</text>
  </g>
</svg>
`
}

// The PNG stores which SVG was rendered, not a hash of platform-specific pixels.
const svg = socialCard(entity)
const stamp = Buffer.from(`svg-sha256\0${hash('sha256', svg)}`)
function makeChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(type, 4, 4, 'ascii')
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

function unfilterPng(scanlines, width, height, bpp) {
  const stride = 1 + width * bpp
  if (scanlines.length !== height * stride) return null
  const out = Buffer.from(scanlines)
  for (let start = 0; start < out.length; start += stride) {
    const filter = out[start]
    if (filter > 4) return null
    out[start] = 0
    if (filter === 0) continue
    for (let i = start + 1; i < start + stride; i++) {
      const left = i - start > bpp ? out[i - bpp] : 0
      const up = start > 0 ? out[i - stride] : 0
      const corner = start > 0 && i - start > bpp ? out[i - stride - bpp] : 0
      let pred = 0
      if (filter === 1) pred = left
      else if (filter === 2) pred = up
      else if (filter === 3) pred = (left + up) >>> 1
      else {
        const p = left + up - corner
        const dl = Math.abs(p - left), du = Math.abs(p - up), dc = Math.abs(p - corner)
        pred = dl <= du && dl <= dc ? left : du <= dc ? up : corner
      }
      out[i] = (out[i] + pred) & 0xff
    }
  }
  return out
}

// Losslessly unfilter and recompress at deflate level 9 when smaller, and stamp svg-sha256.
function finalizePng(raw) {
  assert.equal(raw.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.equal(raw.toString('ascii', 12, 16), 'IHDR')
  const width = raw.readUInt32BE(16)
  const height = raw.readUInt32BE(20)
  const [bitDepth, colorType, compression, filterMethod, interlace] = raw.subarray(24, 29)
  const beforeIdat = []
  const idats = []
  const afterIdat = []
  let seenIdat = false
  for (let at = 8; at < raw.length;) {
    const end = at + 8 + raw.readUInt32BE(at)
    assert.equal(raw.readUInt32BE(end), crc32(raw.subarray(at + 4, end)))
    const type = raw.toString('ascii', at + 4, at + 8)
    const slice = raw.subarray(at, end + 4)
    if (type === 'IDAT') {
      seenIdat = true
      idats.push(raw.subarray(at + 8, end))
    } else if (type === 'IEND') {
      assert.equal(end + 4, raw.length)
      break
    } else if (seenIdat) {
      afterIdat.push(slice)
    } else {
      beforeIdat.push(slice)
    }
    at = end + 4
  }
  let idatData = Buffer.concat(idats)
  const bpp = colorType === 2 ? 3 : colorType === 6 ? 4 : 0
  if (bpp && bitDepth === 8 && compression === 0 && filterMethod === 0 && interlace === 0) {
    const unfiltered = unfilterPng(inflateSync(idatData), width, height, bpp)
    if (unfiltered) {
      const recompressed = deflateSync(unfiltered, { level: 9 })
      if (recompressed.length < idatData.length) idatData = recompressed
    }
  }
  return Buffer.concat([
    raw.subarray(0, 8),
    ...beforeIdat,
    makeChunk('IDAT', idatData),
    ...afterIdat,
    makeChunk('tEXt', stamp),
    makeChunk('IEND', Buffer.alloc(0)),
  ])
}

function checkPng(png) {
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630])
  let stamped = false
  for (let at = 8; at < png.length;) {
    const end = at + 8 + png.readUInt32BE(at)
    assert.equal(png.readUInt32BE(end), crc32(png.subarray(at + 4, end)))
    const type = png.toString('ascii', at + 4, at + 8)
    if (type === 'tEXt' && png.subarray(at + 8, end).equals(stamp)) stamped = true
    at = end + 4
    if (type === 'IEND') {
      assert.equal(at, png.length)
      assert.ok(stamped, 'Stale og.png: run npm run og')
      return
    }
  }
  assert.fail('Incomplete PNG')
}

const svgFile = new URL('./og.svg', import.meta.url)
const pngFile = new URL('./og.png', import.meta.url)
if (values.check) {
  assert.ok(readFileSync(svgFile, 'utf8') === svg, 'Stale og.svg: run npm run og')
  checkPng(readFileSync(pngFile))
  console.log('Social card is current.')
} else {
  const temp = mkdtempSync(join(tmpdir(), 'social-card-'))
  try {
    const input = join(temp, 'og.svg')
    const output = join(temp, 'og.png')
    writeFileSync(input, svg)
    execFileSync(values.chrome || process.env.CHROME_PATH || 'google-chrome', [
      '--headless', '--hide-scrollbars', '--window-size=1200,630', '--force-device-scale-factor=1',
      `--user-data-dir=${join(temp, 'profile')}`, `--screenshot=${output}`, pathToFileURL(input).href,
    ], { timeout: 30000 })
    const raw = readFileSync(output)
    const png = finalizePng(raw)
    checkPng(png)
    writeFileSync(svgFile, svg)
    writeFileSync(pngFile, png)
    console.log('Updated site/og.svg and site/og.png.')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
