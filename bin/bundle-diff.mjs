#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }
import { compareBundles, formatBundleReport } from '../src/bundle.js'
import { createPdftotextExtractor } from '../src/adapters.js'

const usage = 'Usage: bundle-diff <before> <after> [options]'
const help = `${usage}
Compare two local folders, two ZIP archives, or two single files. No files are uploaded.

  --format text|markdown|json        Output format (default text)
  --out <file>                       Write the report to a file instead of stdout
  --include-unchanged                List unchanged files too
  --pdf-text builtin|pdftotext|none  Read PDF text (default builtin)
  --align-columns                    Match Excel columns that moved beside an added or removed one (default)
  --no-align-columns                 Compare Excel columns by their letter only
  --no-suggest                       Skip edited rename and split/merge suggestions
  --max-changes <n>                  Display at most n changes per file in text or Markdown (default 20)
  --exit-code                        Exit 1 for differences or unread files, 2 on error
  -h, --help                         Show this message
  -V, --version                      Show the version

Exit codes:
  0  The comparison finished. With --exit-code: no differences, and every file was read.
  1  Only with --exit-code: there are differences, or files or folders that could not be read.
  2  Error: invalid options, or an input that could not be opened.`

const HINT = 'Run "bundle-diff --help" for options.'
const usageError = (message) => Object.assign(new Error(message), { code: 'USAGE' })

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: 'string', default: 'text' }, out: { type: 'string' },
      'include-unchanged': { type: 'boolean' }, 'pdf-text': { type: 'string', default: 'builtin' },
      'align-columns': { type: 'boolean' }, 'no-align-columns': { type: 'boolean' }, 'no-suggest': { type: 'boolean' }, 'max-changes': { type: 'string', default: '20' },
      'exit-code': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'V' },
    },
  })
  if (values.help) return console.log(help)
  if (values.version) return console.log(pkg.version)
  const { format, out, 'pdf-text': pdf, 'max-changes': max } = values
  if (positionals.length !== 2 || !positionals.every(Boolean)) throw usageError('expected two inputs: <before> <after>')
  if (out === '' || (values['align-columns'] && values['no-align-columns'])
    || !['text', 'markdown', 'json'].includes(format) || !['builtin', 'none', 'pdftotext'].includes(pdf)
    || !/^\d+$/.test(max) || !Number.isSafeInteger(Number(max))) throw usageError('invalid option value')
  const report = await compareBundles(...positionals, {
    includeUnchanged: values['include-unchanged'], suggest: !values['no-suggest'], alignColumns: !values['no-align-columns'],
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
  const known = ['UNSAFE_PATH', 'DUPLICATE_PATH', 'INVALID_ARCHIVE', 'UNSUPPORTED_ARCHIVE', 'LIMIT_EXCEEDED', 'NOT_FOUND', 'MIXED_INPUTS']
  // Node's own message quotes the argument, so it is not shown.
  const message = known.includes(error.code) ? error.message
    : error.code === 'USAGE' ? `${error.message}. ${HINT}`
      : error.code?.startsWith?.('ERR_PARSE_ARGS') ? `unknown option or missing value. ${HINT}`
        : 'could not read inputs or write the report'
  console.error(`bundle-diff: ${message}`)
  process.exitCode = 2
}
