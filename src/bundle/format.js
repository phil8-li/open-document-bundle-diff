import { isPlainObject } from '../validation.js'
import { aspectLabels } from './aspects.js'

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
  unsupportedFormat: 'unsupported document format; only raw bytes compared',
}

const pageKinds = { annotations: 'notes or form fields changed', otherContent: 'non-text content changed', textNotRead: 'changed (text could not be read)' }

const ROW_PREVIEW_CELLS = 6
const ROW_PREVIEW_CHARS = 40

function display(value, markdown) {
  let text = String(value)
  if (markdown) {
    // Escape what Markdown would read as formatting, a list or a link. Other punctuation stays readable in the source.
    text = text.replace(/[\\`*[\]#|<>~&]/g, '\\$&')
      .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
      .replace(/^(\s*)([-+])/, '$1\\$2')
      .replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2')
      .replace(/:(?=\/\/)|(?<=\bwww)\.|(?<=[a-z\d._+-])@(?=[a-z\d])/gi, '\\$&')
  }
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    (char) => `\\u{${char.codePointAt(0).toString(16)}}`)
}

function location(at, show) {
  if (at.page) return `page ${at.page}`
  if (at.part) return `${show(at.part)}, paragraph ${at.paragraph}`
  return `line ${at.line}`
}

function value(formula, saved, show) {
  if (formula != null) return `=${show(formula)} (${saved === null ? 'no saved result' : show(saved)})`
  return saved === null ? '(empty)' : show(saved)
}

const letters = (ref) => /^[A-Z]*/.exec(ref)[0]

function rowPreview(row, show, md) {
  if (row.kind === 'moved' || !row.cells?.length) return ''
  const values = row.cells.slice(0, ROW_PREVIEW_CELLS).map((cell) => value(cell.formula, cell.value, (text) => {
    const chars = [...String(text)]
    return show(chars.length > ROW_PREVIEW_CHARS ? chars.slice(0, ROW_PREVIEW_CHARS - 1).join('') + '…' : text)
  }))
  if (row.cellCount > values.length) values.push('…')
  return `: ${values.join(md ? ' \\| ' : ' | ')}`
}

function describeNote({ kind, sheetName, beforeCell, afterCell, beforeAuthor, afterAuthor, before, after }, show) {
  const text = (value) => show(value.replace(/\s+/g, ' '))
  const authors = [...new Set([beforeAuthor, afterAuthor])].filter((name) => name !== null).map(show)
  const cell = beforeCell && afterCell && beforeCell !== afterCell ? `${beforeCell} -> ${afterCell}` : afterCell ?? beforeCell
  const place = `${show(sheetName)}!${show(cell)} note${authors.length ? ` (${authors.join(' -> ')})` : ''}`
  if (kind === 'edited') return before === after ? `${place}: ${text(after)}` : `${place}: ${text(before)} -> ${text(after)}`
  return `${place} ${kind}: ${text(after ?? before)}`
}

const span = (from, to) => from !== null && to !== null && from !== to ? `${from} -> ${to}` : from ?? to

function describeAnnotation({ kind, subtype, beforePage, afterPage, beforeAuthor, afterAuthor, before, after }, show) {
  const text = (value) => show(value.replace(/\s+/g, ' '))
  const authors = [...new Set([beforeAuthor, afterAuthor])].filter((name) => name !== null).map(show)
  const place = `page ${span(beforePage, afterPage)} ${subtype === 'Text' ? 'note' : `${show(subtype)} note`}${authors.length ? ` (${authors.join(' -> ')})` : ''}`
  if (kind !== 'edited') return `${place} ${kind}: ${text(after ?? before)}`
  return before === after ? `${place}: ${text(after)}` : `${place}: ${text(before)} -> ${text(after)}`
}

function describeField({ kind, name, beforePage, afterPage, beforeValue, afterValue, beforeState, afterState }, show) {
  const page = span(beforePage, afterPage)
  const place = `${page === null ? '' : `page ${page} `}field ${show(name || '(no name)')}`
  const text = (value) => value === null || value === '' ? '(empty)' : show(value.replace(/\s+/g, ' '))
  if (kind !== 'changed') return `${place} ${kind}: ${text((kind === 'added' ? afterValue ?? afterState : beforeValue ?? beforeState))}`
  // The value says it all, unless only the box that shows it changed.
  return beforeValue !== afterValue ? `${place}: ${text(beforeValue)} -> ${text(afterValue)}` : `${place}: ${text(beforeState)} -> ${text(afterState)}`
}

function describe(details, write, show, limit, md) {
  let remaining = limit
  let omitted = details.textChangesOmitted + (details.cellChangesOmitted ?? 0)
  function add(...lines) {
    if (remaining > 0) {
      remaining--
      lines.forEach((line, i) => { if (line) write(line, i ? 3 : 2) })
    } else omitted++
  }
  if (details.coverage === 'bytes') write('stored bytes differ; content not interpreted', 2)
  if (!details.aligned) write('some content could not be aligned', 2)
  if (details.lineEndings) write(`line endings changed (${details.lineEndings.before} -> ${details.lineEndings.after})`, 2)
  if (details.formattingChanged) write('formatting or other non-text content changed', 2)
  for (const row of details.textChanges) {
    const from = row.beforeAt && location(row.beforeAt, show)
    const to = row.afterAt && location(row.afterAt, show)
    add(from && to && from !== to ? `${from} -> ${to}` : from ?? to,
      row.before !== null && `${md ? 'before:' : '-'} ${show(row.before)}`,
      row.after !== null && `${md ? 'after:' : '+'} ${show(row.after)}`)
  }
  for (const row of details.pages ?? []) {
    // The notes and fields themselves follow below.
    if (row.kind === 'annotations' && !row.moved && !row.ambiguous) continue
    add(`page ${span(row.beforePage, row.afterPage)}: ${pageKinds[row.kind] ?? row.kind}` +
      (row.moved && row.kind !== 'moved' ? ', moved' : '') + (row.alsoChanged ? ` (${row.alsoChanged.join(' and ')} also changed)` : '') + (row.ambiguous ? ' (ambiguous)' : ''))
  }
  for (const note of details.annotations ?? []) add(describeAnnotation(note, show))
  for (const field of details.formFields ?? []) add(describeField(field, show))
  for (const column of details.columns ?? []) {
    const title = column.header === null ? '' : ` (${show([...column.header].length > ROW_PREVIEW_CHARS ? [...column.header].slice(0, ROW_PREVIEW_CHARS - 1).join('') + '…' : column.header)})`
    add(`${show(column.sheetName)}   column ${column.afterCol ?? column.beforeCol}${title} ${column.kind === 'inserted' ? 'added' : 'removed'}${column.ambiguous ? ' (ambiguous)' : ''}`)
  }
  for (const cell of details.cells ?? []) {
    const from = value(cell.beforeFormula, cell.beforeValue, show)
    const to = value(cell.afterFormula, cell.afterValue, show)
    const was = cell.beforeRef && cell.afterRef && letters(cell.beforeRef) !== letters(cell.afterRef) ? ` (was ${show(cell.beforeRef)})` : ''
    add(`${show(cell.sheetName)}!${show(cell.afterRef ?? cell.beforeRef)}${was}   ${from} -> ${to}`)
  }
  for (const row of details.rows ?? []) {
    const where = row.kind === 'moved' ? `${row.beforeRow} -> ${row.afterRow}` : row.afterRow ?? row.beforeRow
    add(`${show(row.sheetName)}   row ${where} ${row.kind === 'inserted' ? 'added' : row.kind}${row.ambiguous ? ' (ambiguous)' : ''}${rowPreview(row, show, md)}`)
  }
  for (const sheet of details.sheets ?? []) {
    const name = sheet.kind === 'renamed' ? `${show(sheet.beforeName)} -> ${show(sheet.afterName)}` : show(sheet.afterName ?? sheet.beforeName)
    add(`${name}   sheet ${sheet.kind === 'notAligned' ? 'could not be aligned' : sheet.kind}`)
  }
  for (const note of details.notes ?? []) add(describeNote(note, show))
  const mixed = new Set()
  for (const { part, sheetName, aspects } of details.mixedParts ?? []) {
    mixed.add(part)
    add(`${show(sheetName ?? part)}   also changed beside the ${sheetName === null ? 'text' : 'cells'}: ${aspects.map((aspect) => aspectLabels[aspect]).join(', ')}`)
  }
  for (const part of details.otherParts ?? []) {
    if (!mixed.has(part)) add(/(?:^|\/)charts\/chart[^/]*\.xml$/i.test(part) ? `chart changed (${show(part)})` : `${show(part)}   part changed`)
  }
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
  const alsoEdited = renamed.filter((row) => row.contentChanged).length
  const lines = [
    `Compared ${bundle(before)} with ${bundle(after)}`, '',
    `${changed.length} changed, ${added.length} added, ${removed.length} removed, ${renamed.length} renamed${alsoEdited ? ` (${alsoEdited} also edited)` : ''}, ${unread.length} not read, ${unchangedCount} unchanged`,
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
      if (row.reason) note += `   ${reasons[row.reason]} (${row.side})${row.sameBytes ? ' (identical bytes)' : row.reason === 'unsupportedFormat' && row.sameBytes === false ? ' (different bytes)' : ''}`
      write(name + note)
      if (row.details) describe(row.details, write, show, maxChangesPerFile, md)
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
