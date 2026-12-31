import { OfficePackage, stableEvents } from '../adapters/ooxml.js'
import { localName } from '../adapters/xml.js'
import { colToNumber, numberToCol } from '../adapters/xlsx-formula.js'

// Notes on cells, which Excel stores as comments in a part of their own.

/** The notes of one sheet. `sure` is false if the part holds something that this reader does not know. */
function readNotes(pkg, sheet) {
  const link = [...pkg.relationships(sheet).values()].find((rel) => !rel.external && rel.target !== null && rel.type.endsWith('/comments'))
  const part = link && pkg.find(link.target)
  const notes = new Map()
  if (!part) return { part: null, notes, sure: true }
  const authors = []
  const path = []
  let sure = true
  let note = null
  for (const event of stableEvents(pkg.events(part))) {
    if (event === 0) {
      if (path.pop() === 'comment' && note) {
        // Excel repeats the author as the first line of a note.
        if (note.author && note.text.startsWith(`${note.author}:`)) note.text = note.text.slice(note.author.length + 1).trimStart()
        if (notes.has(note.cell)) sure = false
        notes.set(note.cell, note)
        note = null
      }
      continue
    }
    const where = path.at(-1)
    if (typeof event === 'string') {
      if (where === 'author') authors[authors.length - 1] += event
      else if (note && where === 't' && !path.includes('rPh')) note.text += event
      else if (event.trim()) sure = false
      continue
    }
    const name = localName(event[0])
    path.push(name)
    if (name === 'author') authors.push('')
    else if (name === 'comment') {
      const attributes = new Map(event.slice(1))
      const author = authors[Number(attributes.get('authorId'))]
      if (author === undefined || !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(attributes.get('ref') ?? '')) sure = false
      note = { cell: attributes.get('ref') ?? '', author: author || null, text: '', look: '' }
    } else if (note) {
      if (name !== 't' && name !== 'text') note.look += JSON.stringify(event)
    } else if (!['comments', 'authors', 'commentList'].includes(name)) sure = false
  }
  return { part, notes, sure }
}

/** Where a cell stands in the later sheet, or null if its row or its column is gone. */
function mapCell(cell, { mapRow, mapColumn = (column) => column }) {
  const [, letters, digits] = /^([A-Z]+)(\d+)$/.exec(cell) ?? []
  if (!digits) return cell
  const [column, row] = [mapColumn(colToNumber(letters)), mapRow(Number(digits))]
  return column === null || row === null ? null : numberToCol(column) + row
}

function diffNotes(one, two, place) {
  const changes = []
  const left = new Map(one.notes)
  const right = new Map(two.notes)
  let sure = one.sure && two.sure
  let shifted = false
  const pair = (kind, a, b) => {
    if (a) left.delete(a.cell)
    if (b) right.delete(b.cell)
    if (a && b && a.look !== b.look) sure = false
    if (kind) {
      changes.push({ kind, beforeCell: a?.cell ?? null, afterCell: b?.cell ?? null, beforeAuthor: a?.author ?? null, afterAuthor: b?.author ?? null,
        before: a?.text ?? null, after: b?.text ?? null })
    } else shifted ||= a.cell !== b.cell
  }
  const equal = (a, b) => a.text === b.text && a.author === b.author
  const places = new Map([...left.values()].map((a) => [a, mapCell(a.cell, place)]))
  const inPlace = [...places].map(([a, cell]) => [a, right.get(cell)]).filter(([, b]) => b)
  for (const [a, b] of inPlace) if (equal(a, b)) pair(null, a, b)
  const keyOf = ({ author, text }) => JSON.stringify([author, text])
  const waiting = new Map([...Map.groupBy(right.values(), keyOf)].map(([key, list]) => [key, { list, at: 0 }]))
  const findMoved = (a) => {
    const same = waiting.get(keyOf(a))
    while (same && same.at < same.list.length) {
      const b = same.list[same.at++]
      if (right.has(b.cell)) return b
    }
    return null
  }
  const rest = Map.groupBy(left.values(), (a) => places.get(a) === null)
  for (const a of rest.get(false) ?? []) {
    const b = findMoved(a)
    if (b) pair('moved', a, b)
  }
  for (const [a, b] of inPlace) if (left.has(a.cell) && right.has(b.cell)) pair('edited', a, b)
  // The notes of rows and columns that are gone come last, so that they never take the place of a note that is still there.
  for (const a of rest.get(true) ?? []) {
    const here = right.get(a.cell)
    const b = here && equal(a, here) ? here : findMoved(a)
    if (b) pair(a.cell === b.cell ? null : 'moved', a, b)
  }
  for (const a of [...left.values()]) pair('removed', a, null)
  for (const b of [...right.values()]) pair('added', null, b)
  const order = ({ beforeCell, afterCell }) => {
    const [, column, row] = /^([A-Z]*)(\d*)/.exec(afterCell ?? beforeCell)
    return [Number(row), column.length, column]
  }
  changes.sort((a, b) => {
    const [x, y] = [order(a), order(b)]
    const n = x.findIndex((value, k) => value !== y[k])
    return n < 0 ? 0 : x[n] < y[n] ? -1 : 1
  })
  return { changes, explained: sure && (changes.length > 0 || shifted) }
}

/** `pairs` holds `{ before, after, mapRow, mapColumn }` for each sheet. `parts` lists the parts whose whole change the notes explain. */
export function compareNotes(before, after, pairs, limits) {
  const [left, right] = [before, after].map((bytes) => new OfficePackage(bytes, limits))
  const notes = []
  const explained = new Set()
  const unexplained = new Set()
  for (const pair of pairs) {
    const [one, two] = [readNotes(left, pair.before.part), readNotes(right, pair.after.part)]
    if (!one.part && !two.part) continue
    const diff = diffNotes(one, two, pair)
    for (const { kind, ...change } of diff.changes) notes.push({ kind, sheetName: pair.after.name, ...change })
    for (const part of [one.part, two.part]) if (part) (diff.explained ? explained : unexplained).add(part)
  }
  return { notes, parts: [...explained].filter((part) => !unexplained.has(part)) }
}
