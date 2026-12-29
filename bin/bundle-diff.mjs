#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }
import { compareBundles, formatBundleReport } from '../src/bundle.js'
import { createPdftotextExtractor } from '../src/adapters.js'

const usage = 'Usage: bundle-diff <before> <after> [options]'
const help = `${usage}
Compare two local folders or ZIP archives. No files are uploaded.

  --format text|markdown|json        Output format (default text)
  --out <file>                       Write the report to a file instead of stdout
  --include-unchanged                List unchanged files too
  --pdf-text builtin|pdftotext|none  Read PDF text (default builtin)
  --no-suggest                       Skip edited rename and split/merge suggestions
  --max-changes <n>                  Display at most n changes per file in text or Markdown
  --exit-code                        Exit 1 for differences or unread files, 2 on error
  --help                             Show this message
  --version                          Show the version`

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: 'string', default: 'text' }, out: { type: 'string' },
      'include-unchanged': { type: 'boolean' }, 'pdf-text': { type: 'string', default: 'builtin' },
      'no-suggest': { type: 'boolean' }, 'max-changes': { type: 'string', default: '20' },
      'exit-code': { type: 'boolean' }, help: { type: 'boolean' }, version: { type: 'boolean' },
    },
  })
  if (values.help) return console.log(help)
  if (values.version) return console.log(pkg.version)
  const { format, out, 'pdf-text': pdf, 'max-changes': max } = values
  if (positionals.length !== 2 || !positionals.every(Boolean) || out === ''
    || !['text', 'markdown', 'json'].includes(format) || !['builtin', 'none', 'pdftotext'].includes(pdf)
    || !/^\d+$/.test(max) || !Number.isSafeInteger(Number(max))) throw new Error('invalid options')
  const report = await compareBundles(...positionals, {
    includeUnchanged: values['include-unchanged'], suggest: !values['no-suggest'],
    pdfText: pdf === 'pdftotext' ? createPdftotextExtractor() : pdf,
  })
  const text = formatBundleReport(report, { format, maxChangesPerFile: Number(max) }) + '\n'
  if (out) await writeFile(out, text)
  else process.stdout.write(text)
  if (values['exit-code'] && (!report.complete || ['changed', 'added', 'removed', 'renamed'].some((key) => report[key].length))) {
    process.exitCode = 1
  }
}

try {
  await main()
} catch (error) {
  const known = ['UNSAFE_PATH', 'DUPLICATE_PATH', 'INVALID_ARCHIVE', 'UNSUPPORTED_ARCHIVE', 'LIMIT_EXCEEDED', 'NOT_FOUND']
  const invalid = error.code?.startsWith('ERR_PARSE_ARGS') || error.message === 'invalid options'
  const message = known.includes(error.code) ? error.message : invalid ? usage : 'could not read inputs or write the report'
  console.error(`bundle-diff: ${message}`)
  process.exitCode = 2
}
