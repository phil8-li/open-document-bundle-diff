import { isPlainObject } from '../validation.js'

const reasons = {
  encrypted: 'the document is password protected',
  damaged: 'the file is damaged or incomplete',
  scanned: 'the pages are pictures without text',
  textNotDecoded: 'the page text could not be decoded',
  unknownEncoding: 'the text encoding was not recognized',
  tooLarge: 'the file exceeds a reading limit',
  symlink: 'a symbolic link was not followed',
  unsupportedCompression: 'the compression method is not supported',
  notPermitted: 'the file could not be opened',
  folderNotListed: 'a folder on the other side could not be listed',
  extractorFailed: 'the PDF text extractor failed',
}

function display(value, markdown) {
  let text = String(value)
  if (markdown) text = text.replace(/[\\`*_{}[\]()#+.!|<>~&=\-]/g, '\\$&')
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    (char) => `\\u{${char.codePointAt(0).toString(16)}}`)
}

function location(at, show) {
  if (at.page) return `page ${at.page}`
  if (at.part) return `${show(at.part)}, paragraph ${at.paragraph}`
  return `line ${at.line}`
}

function value(formula, saved, show) {
  const text = saved === null ? '(empty)' : show(saved)
  return formula == null ? text : `=${show(formula)} (${text})`
}

function describe(details, write, show, limit) {
  let remaining = limit
  let omitted = details.textChangesOmitted + (details.cellChangesOmitted ?? 0)
  function add(...lines) {
    if (remaining > 0) {
      remaining--
      for (const line of lines) if (line) write(line, 2)
    } else omitted++
  }
  if (details.coverage === 'bytes') write('stored bytes differ; content not interpreted', 2)
  if (!details.aligned) write('some content could not be aligned', 2)
  for (const row of details.textChanges) {
    const from = row.beforeAt && location(row.beforeAt, show)
    const to = row.afterAt && location(row.afterAt, show)
    add(from && to && from !== to ? `${from} -> ${to}` : from ?? to,
      row.before !== null && `  - ${show(row.before)}`, row.after !== null && `  + ${show(row.after)}`)
  }
  for (const row of details.pages ?? []) {
    const page = row.beforePage && row.afterPage && row.beforePage !== row.afterPage
      ? `${row.beforePage} -> ${row.afterPage}` : row.beforePage ?? row.afterPage
    add(`page ${page}: ${row.kind === 'otherContent' ? 'non-text content changed' : row.kind}` +
      (row.moved && row.kind !== 'moved' ? ', moved' : '') + (row.ambiguous ? ' (ambiguous)' : ''))
  }
  for (const cell of details.cells ?? []) {
    const from = value(cell.beforeFormula, cell.beforeValue, show)
    const to = value(cell.afterFormula, cell.afterValue, show)
    add(`${show(cell.sheetName)}!${show(cell.afterRef ?? cell.beforeRef)}   ${from} -> ${to}`)
  }
  for (const row of details.rows ?? []) {
    const where = row.kind === 'moved' ? `${row.beforeRow} -> ${row.afterRow}` : row.afterRow ?? row.beforeRow
    add(`${show(row.sheetName)}   row ${where} ${row.kind === 'inserted' ? 'added' : row.kind}${row.ambiguous ? ' (ambiguous)' : ''}`)
  }
  for (const sheet of details.sheets ?? []) {
    const name = sheet.kind === 'renamed' ? `${show(sheet.beforeName)} -> ${show(sheet.afterName)}` : show(sheet.afterName ?? sheet.beforeName)
    add(`${name}   sheet ${sheet.kind === 'notAligned' ? 'could not be aligned' : sheet.kind}`)
  }
  for (const part of details.otherParts ?? []) add(`${show(part)}   part changed`)
  if (omitted) write(`${omitted} ${omitted === 1 ? 'change' : 'changes'} omitted`, 2)
}

export function formatBundleReport(report, options = {}) {
  if (!isPlainObject(options)) throw new Error('invalid options')
  const { format = 'text', maxChangesPerFile = 20, ...rest } = options
  if (!['text', 'markdown', 'json'].includes(format) || !Number.isSafeInteger(maxChangesPerFile)
    || maxChangesPerFile < 0 || Object.keys(rest).length) throw new Error('invalid options')
  if (format === 'json') return JSON.stringify(report, null, 2)
  const md = format === 'markdown'
  const show = (s) => display(s, md)
  const bundle = ({ name, files }) => `${show(name)} (${files} ${files === 1 ? 'file' : 'files'})`
  const { before, after, changed, added, removed, renamed, unread, unchangedCount } = report
  const lines = [
    `Compared ${bundle(before)} with ${bundle(after)}`, '',
    `${changed.length} changed, ${added.length} added, ${removed.length} removed, ${renamed.length} renamed, ${unread.length} not read, ${unchangedCount} unchanged`,
  ]
  const write = (line, indent = 1) => lines.push('  '.repeat(md ? indent - 1 : indent) + (md ? '- ' : '') + line)
  const heading = (title) => lines.push('', (md ? '## ' : '') + title, ...(md ? [''] : []))
  for (const [key, title] of [['changed', 'CHANGED'], ['added', 'ADDED'], ['removed', 'REMOVED'],
    ['renamed', 'RENAMED'], ['unread', 'NOT READ (may or may not have changed)'], ['unchanged', 'UNCHANGED']]) {
    if (!report[key]?.length) continue
    heading(title)
    for (const row of report[key]) {
      const name = row.beforePath && row.afterPath && row.beforePath !== row.afterPath
        ? `${show(row.beforePath)} -> ${show(row.afterPath)}` : show(row.beforePath ?? row.afterPath)
      let note = ''
      if (row.requiresConfirmation) note += ' (inferred; please confirm)'
      if (row.ambiguous) note += ' (ambiguous)'
      if (row.suggestedBy) note += ' (possible split or merge)'
      if (row.reason) note += `   ${reasons[row.reason]} (${row.side})`
      write(name + note)
      if (row.details) describe(row.details, write, show, maxChangesPerFile)
      const unreadPages = row.unreadPages ?? row.details?.unreadPages
      for (const side of ['before', 'after']) {
        const pages = unreadPages?.[side]
        if (pages?.length) write(`pages without readable text (${side}): ${pages.join(', ')}`, 2)
      }
    }
  }
  if (report.suggestions.length) {
    heading('SUGGESTIONS (please confirm)')
    for (const item of report.suggestions) write(`${item.kind}: ${item.before.map(show).join(', ')} -> ${item.after.map(show).join(', ')}${item.ambiguous ? ' (ambiguous)' : ''}`)
  }
  for (const side of [before, after]) {
    if (!side.complete) lines.push('', `Could not list every folder in ${show(side.name)}.`)
    if (side.root) lines.push('', `Ignored wrapper folder ${show(side.root)} in ${show(side.name)}.`)
    if (side.skipped.length) {
      heading(`SKIPPED in ${show(side.name)}`)
      for (const path of side.skipped) write(show(path))
    }
  }
  return lines.join('\n')
}
