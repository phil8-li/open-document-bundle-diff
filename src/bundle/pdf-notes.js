// Notes on PDF pages and the values of form fields. The text of a page has neither, so they are compared on their own.

const MAX_PAIRS = 10_000
const MIN_SIMILARITY = 0.3

/** Where each page of the earlier file stands in the later one. `changes` are the rows of `comparePdfPages`. */
function mapPages(before, after, changes) {
  const map = new Map()
  const taken = new Set()
  const gone = new Set()
  for (const { beforeIndex: i, afterIndex: j } of changes) {
    if (i !== null && j !== null) map.set(i, j)
    if (i !== null) gone.add(i)
    if (j !== null) taken.add(j)
  }
  // Pages without a row are the same on both sides, and in the same order.
  const same = before.filter(({ index }) => !gone.has(index))
  const rest = after.filter(({ index }) => !taken.has(index))
  same.forEach(({ index, content }, n) => { if (rest[n]?.content === content) map.set(index, rest[n].index) })
  return map
}

const wordsOf = (text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu))
function similarity(one, two) {
  let shared = 0
  for (const word of one) if (two.has(word)) shared += 1
  return shared / (one.size + two.size - shared || 1)
}

/** Pairs notes that may be edits of each other. Gives pairs with null for a note that is new or gone. */
function pairEdited(xs, ys) {
  const inTurn = (as, bs) => Array.from({ length: Math.max(as.length, bs.length) }, (_, n) => [as[n] ?? null, bs[n] ?? null])
  if (xs.length * ys.length > MAX_PAIRS) return inTurn(xs, ys)
  const [left, right] = [xs, ys].map((list) => list.map(({ contents }) => wordsOf(contents)))
  const scores = left.flatMap((one, i) => right.map((two, j) => [similarity(one, two), i, j])).sort((a, b) => b[0] - a[0])
  const [pairs, usedX, usedY] = [[], new Set(), new Set()]
  for (const [score, i, j] of scores) {
    if (score < MIN_SIMILARITY || usedX.has(i) || usedY.has(j)) continue
    usedX.add(i)
    usedY.add(j)
    pairs.push([xs[i], ys[j]])
  }
  // One note in the place of another is an edit, even if it shares no word. With more of one kind, nobody knows which it was.
  const [restX, restY] = [xs.filter((_, n) => !usedX.has(n)), ys.filter((_, n) => !usedY.has(n))]
  return [...pairs, ...(restX.length === restY.length ? inTurn(restX, restY) : [...restX.map((x) => [x, null]), ...restY.map((y) => [null, y])])]
}

function compareAnnotations(before, after, pageOf) {
  let left = before.map((note, order) => ({ ...note, at: pageOf(note.page), order }))
  let right = after.map((note, order) => ({ ...note, at: note.page, order }))
  const changes = []
  const add = (x, y) => changes.push({
    kind: !x ? 'added' : !y ? 'removed' : 'edited', subtype: (y ?? x).subtype,
    beforePage: x ? x.page + 1 : null, afterPage: y ? y.page + 1 : null, beforeAuthor: x?.author ?? null, afterAuthor: y?.author ?? null,
    before: x?.contents ?? null, after: y?.contents ?? null,
  })
  /** Takes the notes that agree in `keys` out of both lists. */
  const match = (keys, pair) => {
    const keyOf = (note) => JSON.stringify(keys.map((key) => note[key]))
    const groups = Map.groupBy(right, keyOf)
    const used = new Set()
    for (const [key, xs] of Map.groupBy(left, keyOf)) for (const [x, y] of pair(xs, groups.get(key) ?? [])) {
      if (!x || !y) continue
      used.add(x).add(y)
      if (x.contents !== y.contents || x.author !== y.author) add(x, y)
    }
    left = left.filter((x) => !used.has(x))
    right = right.filter((y) => !used.has(y))
  }
  match(['at', 'subtype', 'author', 'contents'], (xs, ys) => xs.map((x, n) => [x, ys[n]]))
  match(['at', 'subtype', 'author'], pairEdited)
  match(['at', 'subtype', 'contents'], (xs, ys) => xs.map((x, n) => [x, ys[n]]))
  for (const x of left) add(x, null)
  for (const y of right) add(null, y)
  return changes
}

/** One entry for each field on each page: the boxes of one field show one value, and each button of a group its own state. */
function readFields(list, pageOf) {
  const fields = new Map()
  for (const { page, name, fieldType, value, state } of list) {
    const at = page === null ? null : pageOf(page)
    const key = JSON.stringify([page !== null && at === undefined ? `old ${page}` : at, name])
    if (!fields.has(key)) fields.set(key, { page, name, fieldType, value, states: [], widgets: 0 })
    fields.get(key).widgets += 1
    if (state !== null) fields.get(key).states.push(state)
  }
  for (const field of fields.values()) {
    const on = field.states.filter((state) => state !== 'Off')
    field.state = on.length ? on.join(', ') : field.states.length ? 'Off' : null
  }
  return fields
}

/** `widgets` gets how many boxes and buttons each change stands for. */
function compareFields(before, after, pageOf, widgets) {
  const left = readFields(before, pageOf)
  const right = readFields(after, (page) => page)
  const changes = []
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const [x, y] = [left.get(key), right.get(key)]
    if (x && y && x.value === y.value && x.state === y.state) continue
    const pageIn = (field) => field && field.page !== null ? field.page + 1 : null
    const change = {
      kind: !x ? 'added' : !y ? 'removed' : 'changed', name: (y ?? x).name, fieldType: (y ?? x).fieldType, beforePage: pageIn(x), afterPage: pageIn(y),
      beforeValue: x?.value ?? null, afterValue: y?.value ?? null, beforeState: x?.state ?? null, afterState: y?.state ?? null,
    }
    widgets.set(change, Math.max(x?.widgets ?? 0, y?.widgets ?? 0))
    changes.push(change)
  }
  return changes
}

const inOrder = (a, b) => (a.afterPage ?? a.beforePage ?? 0) - (b.afterPage ?? b.beforePage ?? 0)

/** The entries of `xs` that are not in `ys`, by `keyOf`. Entries that are there twice count twice. */
function without(xs, ys, keyOf) {
  const counts = new Map()
  for (const y of ys) counts.set(keyOf(y), (counts.get(keyOf(y)) ?? 0) + 1)
  return xs.filter((x) => {
    const count = counts.get(keyOf(x)) ?? 0
    counts.set(keyOf(x), count - 1)
    return count <= 0
  })
}

/**
 * Compares the notes and form fields of two PDF files. `explains(i, j)` says whether the listed changes are all that is
 * different between two pages: the pages draw the same, and nothing else about their annotations changed.
 */
export function comparePdfNotes(before, after, changes) {
  if (!before.annotations || !after.annotations) return { annotations: [], formFields: [], explains: () => false }
  const pages = mapPages(before.pageSet.pages, after.pageSet.pages, changes)
  const pageOf = (page) => pages.get(page)
  const widgets = new Map()
  const annotations = compareAnnotations(before.annotations, after.annotations, pageOf).sort(inOrder)
  const formFields = compareFields(before.formFields, after.formFields, pageOf, widgets).sort(inOrder)
  const byPage = (list) => Map.groupBy(list, ({ beforePage, afterPage }) => afterPage === null ? `before ${beforePage}` : `after ${afterPage}`)
  const [notesOn, fieldsOn] = [byPage(annotations), byPage(formFields)]
  const explains = (i, j) => {
    const [one, two] = [before.pageParts[i], after.pageParts[j]]
    if (!one?.marks || !two?.marks || one.drawn !== two.drawn) return false
    const whole = (mark) => JSON.stringify([mark.kind, mark.rest, mark.look])
    const [gone, come] = [without(one.marks, two.marks, whole), without(two.marks, one.marks, whole)]
    if (gone.length + come.length === 0) return false
    return Object.entries({ note: notesOn, field: fieldsOn, other: new Map() }).every(([kind, places]) => {
      const listed = [...(places.get(`after ${j + 1}`) ?? []), ...(places.get(`before ${i + 1}`) ?? [])]
      const count = (known) => listed.filter(known).reduce((sum, change) => sum + (widgets.get(change) ?? 1), 0)
      const [xs, ys] = [gone, come].map((marks) => marks.filter((mark) => mark.kind === kind))
      // An edit keeps everything about a note or a field but its text or value. More differences than that are not listed.
      return Math.max(xs.length, ys.length) <= count(() => true)
        && without(xs, ys, (mark) => mark.rest).length <= count((change) => change.kind === 'removed')
        && without(ys, xs, (mark) => mark.rest).length <= count((change) => change.kind === 'added')
    })
  }
  return { annotations, formFields, explains }
}
