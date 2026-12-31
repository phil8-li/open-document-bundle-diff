import {
  adjudicateCandidates,
  compare,
  compareAdjacent,
  comparePartitions,
  comparePdfPages,
  compareText,
  groupTransitions,
  importManifestJsonl,
  isPartitionedManifest,
  proposeIdentityCandidates,
  summarizeVersionChain,
} from '../browser.js'
import { compareBundles } from '../src/bundle/engine.js'
import { aspectLabels } from '../src/bundle/aspects.js'
import { openFilesBundle } from '../src/bundle/files.js'
import { openZipBundle } from '../src/bundle/zip.js'
import { sample } from './sample.js'

const REASONS = {
  replaced: { label: 'Contents changed', icon: 'file-pen' },
  renamed: { label: 'Renamed', icon: 'pencil' },
  moved: { label: 'Moved', icon: 'arrow-right' },
  added: { label: 'Added', icon: 'plus' },
  removed: { label: 'Removed', icon: 'trash-2' },
  unknownAfter: { label: 'Can’t confirm removal', icon: 'circle-alert' },
  unknownBefore: { label: 'Can’t confirm it’s new', icon: 'circle-alert' },
}
const TABS = [
  { id: 'changes', label: 'Changes', icon: 'columns-2' },
  { id: 'pages', label: 'PDF pages', icon: 'file-text' },
  { id: 'matches', label: 'Possible matches', icon: 'list-checks' },
]

const state = {
  tab: 'changes',
  source: 'sample',
  beforeIndex: 0,
  afterIndex: 1,
  endpointOk: false,
  files: { before: null, after: null },
  // Sides whose file is still being read.
  loading: new Set(),
  view: 'grouped',
  hidden: new Set(),
  selected: null,
  // Which row of that file: a file with two changes has two rows in the list of every change.
  selectedRow: null,
  showDetail: false,
  pageChange: null,
  decisions: new Map(),
  checkedCopies: new Set(),
}

// --- small DOM helpers ----------------------------------------------------

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value === true) node.setAttribute(key, '')
    else node.setAttribute(key, value)
  }
  node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false))
  return node
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#icon-${name}`)
  svg.append(use)
  return svg
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const tag = (reason) => h('span', { class: `tag tag-${reason}` }, icon(REASONS[reason].icon), REASONS[reason].label)
const button = (label, onclick, props = {}) => h('button', { type: 'button', class: 'button', onclick, ...props }, label)

function notice(kind, title, body, ...actions) {
  const icons = { error: 'triangle-alert', partial: 'circle-alert', success: 'circle-check', empty: 'upload-cloud', loading: 'loader-circle' }
  return h('section', { class: `notice notice-${kind}`, role: kind === 'error' ? 'alert' : null },
    icon(icons[kind]),
    h('div', {}, h('h2', {}, title), body && h('p', {}, body), actions.length > 0 && h('div', { class: 'actions' }, actions)))
}

// Screen readers skip an update with the same words, so a repeat gets a space nobody hears.
function announce(message) {
  const live = document.getElementById('live')
  live.textContent = live.textContent === message ? `${message}\u00a0` : message
}

// Screen readers don't notice a redraw, so say what the new result is.
const announceResult = () => announce(document.querySelector('.notice h2')?.textContent ?? '')
const announceRows = () => announce(document.getElementById('shown')?.textContent ?? '')

// Redraw, then put focus back on the control that had it.
function update(change, focusId) {
  if (change) Object.assign(state, change)
  const id = focusId ?? document.activeElement?.id
  render()
  if (id) document.getElementById(id)?.focus({ preventScroll: focusId === undefined })
}

// --- comparing ------------------------------------------------------------

const ADVICE = {
  'incompatible manifests': 'The lists cover different bundles, or are the same version. Choose two versions of one bundle.',
  'partition boundary violation': 'A file moved in or out of a locked folder. Check that the lists mark the right folders as locked.',
  'duplicate item id': 'One list has the same ID twice. Fix the list, then open it again.',
  'invalid item': 'A file entry is missing its ID, name or content key, or an ID appears twice.',
}

function selectedVersions() {
  if (state.source === 'files') {
    const { before, after } = state.files
    return before?.manifest && after?.manifest ? { before, after } : null
  }
  return { before: sample.versions[state.beforeIndex], after: sample.versions[state.afterIndex] }
}

const revisionOf = (manifest) => manifest.revision !== undefined && manifest.parentRevision !== undefined

function runComparison({ before, after }) {
  const left = before.manifest
  const right = after.manifest
  const adjacent = !state.endpointOk && revisionOf(left) && revisionOf(right)
  try {
    if (adjacent) {
      const result = compareAdjacent(left, right)
      return { ...result, relation: 'adjacent' }
    }
    const diff = isPartitionedManifest(left) ? comparePartitions(left, right) : compare(left, right)
    return { ...diff, relation: 'endpoint', transitions: groupTransitions(diff, { before: left, after: right }) }
  } catch (error) {
    const lineage = /revision/.test(error.message)
    return { error: error.message, lineage }
  }
}

const folderName = (id) => (state.source === 'sample' ? sample.folders[id] ?? id : id)

// --- Changes tab ----------------------------------------------------------

function sourcePicker() {
  const option = (value, label) =>
    h('label', { class: 'segment' },
      h('input', {
        type: 'radio', name: 'source', id: `source-${value}`, checked: state.source === value,
        onchange: () => {
          update({ source: value, selected: null, showDetail: false, endpointOk: false })
          announceResult()
        },
      }), h('span', {}, label))
  return h('fieldset', { class: 'segments' }, h('legend', { class: 'visually-hidden' }, 'What to compare'),
    option('sample', 'Sample packet'), option('files', 'Your lists'), option('bundles', 'Folders or ZIPs'))
}

function versionPicker(side) {
  const key = `${side}Index`
  const select = h('select', {
    id: `pick-${side}`,
    onchange: (event) => {
      update({ [key]: Number(event.target.value), selected: null, showDetail: false, endpointOk: false })
      announceResult()
    },
  }, sample.versions.map((v, i) => h('option', { value: i, selected: state[key] === i }, v.name)))
  return h('label', { class: 'field' }, h('span', {}, side === 'before' ? 'Before' : 'After'), select)
}

const latestFile = { before: null, after: null }

async function openFile(side, file) {
  if (!file) return
  latestFile[side] = file
  // The list that was open here must not be compared while its replacement is read.
  state.files[side] = null
  state.loading.add(side)
  update({ selected: null, showDetail: false })
  announce(`Reading ${file.name}`)
  let entry
  try {
    const text = await file.text()
    let manifest
    try {
      manifest = JSON.parse(text)
    } catch {
      manifest = importManifestJsonl(text)
    }
    // Comparing a list with a renamed copy of itself checks its shape.
    if (manifest === null || typeof manifest !== 'object') throw new Error('invalid manifest')
    const copy = { ...manifest, version: `${manifest.version} copy` }
    if (isPartitionedManifest(manifest)) comparePartitions(manifest, copy)
    else compare(manifest, copy)
    entry = { name: file.name, manifest }
  } catch (error) {
    entry = { name: file.name, error: ADVICE[error.message] ?? 'It isn’t a version list. Choose a .json or .jsonl list of files.' }
  }
  // A file that was slow to read must not replace one chosen after it.
  if (latestFile[side] !== file) return
  state.files[side] = entry
  // Clear the input, or choosing the same file again after fixing it would do nothing.
  if (entry.error) fileInputs[side].value = ''
  state.loading.delete(side)
  update({ endpointOk: false })
  announce(entry.error ? `Couldn’t open ${file.name}` : `Opened ${file.name}`)
}

// Kept between redraws, because a new file input always says that no file is chosen.
const fileInputs = Object.fromEntries(['before', 'after'].map((side) => [side, h('input', {
  type: 'file', id: `file-${side}`, accept: '.json,.jsonl,application/json',
  onchange: (event) => openFile(side, event.target.files[0]),
})]))

function filePicker(side) {
  const entry = state.files[side]
  return h('div', { class: 'file-picker' },
    h('label', { class: 'field' },
      h('span', {}, side === 'before' ? 'Earlier list' : 'Later list'),
      fileInputs[side]),
    entry && h('p', { class: 'file-name' }, icon(entry.error ? 'triangle-alert' : 'check'), entry.error ? 'Couldn’t open this file' : 'Ready to compare'))
}

function changesView() {
  if (state.source === 'bundles') return bundlesView()
  const controls = h('div', { class: 'toolbar' }, sourcePicker(),
    state.source === 'sample' ? [versionPicker('before'), versionPicker('after')] : [filePicker('before'), filePicker('after')])

  if (state.source === 'files' && state.loading.size > 0) {
    return [controls, h('div', { 'aria-busy': 'true' }, notice('loading', 'Reading the list…', 'Your file stays on this device.'))]
  }
  const failed = state.source === 'files' && ['before', 'after'].find((side) => state.files[side]?.error)
  if (failed) {
    const entry = state.files[failed]
    return [controls, notice('error', `${entry.name} can’t be read`, entry.error,
      button('Choose another file', () => document.getElementById(`file-${failed}`).click(), { id: 'retry' }))]
  }
  const pair = selectedVersions()
  if (!pair) {
    return [controls, notice('empty', 'Open two lists to compare', 'Choose an earlier and a later version of the same bundle. Files stay on this device.',
      button('Show the sample instead', () => update({ source: 'sample' }, 'source-sample'), { id: 'use-sample' })),
    h('details', { class: 'example' }, h('summary', {}, 'What a list looks like'),
      h('pre', { tabindex: '0' }, JSON.stringify({ scope: 'school', bundle: 'packet', version: '1', complete: true, items: [{ id: 'enroll', label: 'Enrollment form.pdf', content: 'sha256:…' }] }, null, 2)))]
  }
  const result = runComparison(pair)
  if (result.error) return [controls, failureNotice(result, pair)]
  return [controls, resultSummary(result, pair), h('div', { class: `split ${state.showDetail ? 'show-detail' : ''}` },
    changeList(result), detailPane(result, pair))]
}

function failureNotice(result, { before, after }) {
  const same = before === after
  if (same) return notice('error', 'Choose two different versions', `Both sides are set to ${before.name}.`)
  if (!result.lineage) return notice('error', 'These lists can’t be compared', ADVICE[result.error] ?? 'Check both lists, then open them again.')
  return notice('error', `${after.name} doesn’t directly follow ${before.name}`,
    'Other versions may sit between them, so changes can’t be traced to one step.',
    button('Compare the two versions anyway', () => {
      update({ endpointOk: true }, 'main')
      announce('Comparing the two versions without their history')
    }, { id: 'compare-anyway' }))
}

function resultSummary(result, { before, after }) {
  const unknown = result.transitions.filter((t) => t.status === 'unknown').length
  const known = result.transitions.length - unknown
  const unread = (result.partitions ?? []).filter((p) => !p.complete).map((p) => folderName(p.id))
  const span = `from ${before.name} to ${after.name}`
  const endpoint = result.relation === 'endpoint' && 'This compares two versions only. It says nothing about versions between them.'

  if (unread.length > 0 || !result.complete) {
    const where = unread.length > 0 ? `The ${unread.join(' and ')} folder wasn’t fully read in one version.` : 'One list isn’t complete.'
    const title = unknown > 0
      ? `${plural(known, 'file')} changed ${span}. ${plural(unknown, 'file')} can’t be confirmed.`
      : `${plural(known, 'file')} changed ${span}.`
    return notice('partial', title, [where, endpoint].filter(Boolean).join(' '))
  }
  const title = known === 0 ? `No changes ${span}` : `${plural(known, 'file')} changed ${span}`
  return notice('success', title, [result.partitions ? 'Every folder was read.' : 'Both lists are complete.', endpoint].filter(Boolean).join(' '))
}

function rowsOf(result) {
  if (state.view === 'grouped') return result.transitions.map((t) => ({ key: t.id, t, reasons: t.reasons }))
  const byId = new Map(result.transitions.map((t) => [t.id, t]))
  return result.changes.map((c) => ({ key: `${c.id}:${c.kind}`, t: byId.get(c.id), reasons: [c.kind] }))
}

function changeList(result) {
  const counts = {}
  for (const change of result.changes) counts[change.kind] = (counts[change.kind] ?? 0) + 1
  const present = Object.keys(REASONS).filter((reason) => counts[reason])
  const every = rowsOf(result)
  const rows = every.filter((row) => row.reasons.some((reason) => !state.hidden.has(reason)))
  const selected = rows.find((row) => row.key === state.selectedRow && row.t.id === state.selected) ?? rows.find((row) => row.t.id === state.selected) ?? rows[0]

  const filters = present.length > 0 && h('fieldset', { class: 'filters' }, h('legend', {}, 'Show'),
    present.map((reason) => h('label', { class: 'filter' },
      h('input', {
        type: 'checkbox', id: `filter-${reason}`, checked: !state.hidden.has(reason),
        onchange: () => {
          if (!state.hidden.delete(reason)) state.hidden.add(reason)
          update()
          announceRows()
        },
      }), icon(REASONS[reason].icon), h('span', {}, REASONS[reason].label), h('span', { class: 'count' }, counts[reason]))))

  const viewOption = (value, label) => h('label', { class: 'segment' },
    h('input', { type: 'radio', name: 'view', id: `view-${value}`, checked: state.view === value,
      onchange: () => {
        update({ view: value })
        announceRows()
      } }),
    h('span', {}, label))

  const move = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (!step) return
    const items = [...event.currentTarget.querySelectorAll('button')]
    const next = items[items.indexOf(document.activeElement) + step]
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }
  return h('section', { class: 'list-pane', 'aria-label': 'Changed files' },
    result.changes.length > 0 && h('fieldset', { class: 'segments wide' }, h('legend', { class: 'visually-hidden' }, 'How to list changes'),
      viewOption('grouped', 'One row per file'), viewOption('raw', 'Every change')),
    filters,
    every.length > 0 && h('p', { class: 'visually-hidden', id: 'shown' }, `${rows.length} of ${plural(every.length, state.view === 'grouped' ? 'file' : 'change')} shown`),
    rows.length === 0
      ? h('p', { class: 'quiet' }, result.changes.length === 0 ? 'Nothing to list.' : 'Every change is hidden. Turn on a filter to see files.')
      : h('ul', { class: 'rows', onkeydown: move }, rows.map((row) => {
        const known = row.t.after ?? row.t.before
        return h('li', {}, h('button', {
          type: 'button', id: `row-${row.key}`, class: 'row', 'aria-current': row === selected ? 'true' : null,
          onclick: () => {
            update({ selected: row.t.id, selectedRow: row.key, showDetail: true })
            if (matchMedia('(max-width: 860px)').matches) document.getElementById('back')?.focus()
          },
        }, h('span', { class: 'row-name' }, known.label), known.partition && h('span', { class: 'row-folder' }, folderName(known.partition)),
        h('span', { class: 'tags' }, row.reasons.map(tag))))
      })))
}

// Lines on both sides are kept; the rest are marked as only on one side.
function alignLines(before, after) {
  const table = Array.from({ length: before.length + 1 }, () => Array(after.length + 1).fill(0))
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const kept = { before: new Set(), after: new Set() }
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    if (before[i] === after[j]) {
      kept.before.add(i)
      kept.after.add(j)
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) i += 1
    else j += 1
  }
  return kept
}

function versionCard(side, name, item, t, kept) {
  const title = side === 'before' ? 'Before' : 'After'
  if (!item) {
    const unknown = t.status === 'unknown'
    return h('section', { class: `version ${unknown ? 'version-unknown' : 'version-absent'}` },
      h('h3', {}, title, h('span', { class: 'quiet' }, name)),
      h('p', { class: 'absent' }, icon(unknown ? 'circle-alert' : 'x'),
        unknown ? 'Not seen, but it may still exist' : side === 'before' ? 'Did not exist' : 'No longer in the bundle'))
  }
  const lines = state.source === 'sample' ? sample.text[item.content] : null
  return h('section', { class: 'version' },
    h('h3', {}, title, h('span', { class: 'quiet' }, name)),
    h('dl', {},
      h('dt', {}, 'Name'), h('dd', {}, item.label),
      item.partition && [h('dt', {}, 'Folder'), h('dd', {}, folderName(item.partition))],
      h('dt', {}, 'Content key'), h('dd', { class: 'mono' }, item.content)),
    lines && h('ol', { class: 'preview', 'aria-label': `${title} text` }, lines.map((line, i) => {
      const changed = kept && !kept[side].has(i)
      return h('li', { class: changed ? `line-${side}` : null },
        h('span', { class: 'marker', 'aria-hidden': 'true' }, changed ? (side === 'before' ? '−' : '+') : ''),
        changed && h('span', { class: 'visually-hidden' }, side === 'before' ? 'Taken out: ' : 'Put in: '), line)
    })))
}

function whyUnknown(t, result) {
  const seen = t.before ?? t.after
  const home = seen.partition && folderName(seen.partition)
  const missingSide = t.before ? 'later' : 'earlier'
  const unread = (result.partitions ?? []).filter((p) => (t.before ? !p.afterComplete : !p.beforeComplete)).map((p) => folderName(p.id))
  const outcome = t.before ? 'removed' : 'new'
  const why = {
    partitionIncomplete: `The ${home} folder wasn’t fully read in the ${missingSide} version. The file could be there, so it isn’t marked as ${outcome}.`,
    possibleCrossPartitionMove: `${home} was fully read and the file isn’t there. It could have moved ${t.before ? 'to' : 'from'} ${unread.join(' or ') || 'another folder'}, which wasn’t fully read.`,
    listingIncomplete: `The ${missingSide} list isn’t complete, so a missing file proves nothing.`,
  }[t.unknownCause]
  return h('section', { class: 'why' }, h('h3', {}, icon('circle-alert'), 'Why this isn’t settled'), h('p', {}, why),
    h('p', {}, h('strong', {}, 'Next step: '), `get a full ${missingSide} list${unread.length > 0 ? ` with ${unread.join(' and ')} included` : ''}, then compare again.`))
}

function folderTable(result) {
  if (!result.partitions) return null
  const { before, after } = selectedVersions()
  const sealed = (manifest, id) => manifest.partitions.find((p) => p.id === id)?.sealed === true
  const read = (ok) => [icon(ok ? 'check' : 'circle-alert'), ok ? 'Fully read' : 'Not fully read']
  return h('details', { class: 'folders', open: !result.complete }, h('summary', {}, 'What was read in each folder'),
    h('div', { class: 'table-scroll', tabindex: '0', role: 'group', 'aria-label': 'Folder coverage' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Folder', 'Before', 'After'].map((name) => h('th', { scope: 'col' }, name)))),
      h('tbody', {}, result.partitions.map((p) => h('tr', {},
        h('th', { scope: 'row' }, folderName(p.id), sealed(before.manifest, p.id) && sealed(after.manifest, p.id) && h('span', { class: 'sealed' }, icon('lock'), 'Locked')),
        h('td', {}, read(p.beforeComplete)), h('td', {}, read(p.afterComplete))))))),
    h('p', { class: 'quiet' }, 'Files can’t move in or out of a locked folder. A file missing from a fully read locked folder was removed.'))
}

function history(id) {
  if (state.source !== 'sample') return null
  const timeline = summarizeVersionChain(sample.versions.map((v) => v.manifest)).items.find((item) => item.id === id)
  if (!timeline) return null
  const words = { present: ['check', 'Seen'], absent: ['x', 'Not there'], unknown: ['circle-alert', 'Not known'] }
  return h('section', { class: 'history' }, h('h3', {}, icon('history'), 'Across every version'),
    h('ol', {}, timeline.observations.map((o, i) => h('li', {}, h('span', { class: 'quiet' }, sample.versions[i].name),
      h('span', {}, icon(words[o.state][0]), words[o.state][1])))),
    timeline.accessRecoveryCount > 0 && h('p', {}, 'The file was seen again once the folder could be read. It was never shown to be removed.'))
}

function detailPane(result, { before, after }) {
  const rows = rowsOf(result).filter((row) => row.reasons.some((reason) => !state.hidden.has(reason)))
  const t = (rows.find((row) => row.t.id === state.selected) ?? rows[0])?.t
  if (!t) return h('section', { class: 'detail-pane', 'aria-label': 'Details' }, folderTable(result))
  const lines = [t.before, t.after].map((item) => (item && state.source === 'sample' ? sample.text[item.content] : null))
  const kept = lines[0] && lines[1] ? alignLines(lines[0], lines[1]) : null
  const note = t.metadataOnly
    ? 'Only the name or folder changed. The contents are the same.'
    : t.contentChanged ? 'The contents are different. Check anything that depends on them.' : null
  return h('section', { class: 'detail-pane', 'aria-label': 'Details' },
    h('button', { type: 'button', class: 'button back', id: 'back', onclick: () => {
      update({ showDetail: false })
      document.querySelector('.row[aria-current]')?.focus()
    } }, icon('arrow-left'), 'All files'),
    h('header', { class: 'detail-head' }, h('h2', {}, (t.after ?? t.before).label), h('div', { class: 'tags' }, t.reasons.map(tag)), note && h('p', {}, note)),
    t.status === 'unknown' && whyUnknown(t, result),
    h('div', { class: 'versions' }, versionCard('before', before.name, t.before, t, kept), versionCard('after', after.name, t.after, t, kept)),
    history(t.id), folderTable(result))
}

// --- Local folders and ZIPs ------------------------------------------------

const bundles = { before: null, after: null, controller: null, report: null, selection: null }
const sides = ['before', 'after']
const groups = { changed: 'Changed', added: 'Added', removed: 'Removed', renamed: 'Renamed', unread: 'Not read' }
const visible = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`)
const showingBundles = () => state.tab === 'changes' && state.source === 'bundles'
function redrawBundles() {
  if (!showingBundles()) return
  update({ showDetail: false })
  announceResult()
}

const refusal = {
  UNSAFE_PATH: 'This ZIP contains an unsafe path. Choose a different archive.',
  DUPLICATE_PATH: 'Two paths overlap or look alike. Give each file a distinct name and try again.',
  INVALID_ARCHIVE: 'The ZIP looks damaged. Create a fresh archive and try again.',
  UNSUPPORTED_ARCHIVE: 'Choose a single, standard ZIP instead of a split or ZIP64 archive.',
  LIMIT_EXCEEDED: 'This selection exceeds the size or complexity limits. Try a smaller folder.',
}

// Each side can finish independently. Only the two most recent choices may start a comparison.
async function chooseBundle(side, kind, input) {
  const [file] = input.files
  if (!file) return
  bundleInputs[side][kind === 'zip' ? 'folder' : 'zip'].value = ''
  bundles.controller?.abort()
  const choice = {}
  Object.assign(bundles, { [side]: choice, report: null, selection: null, error: null, progress: null })
  try {
    if (kind === 'folder') choice.source = openFilesBundle(input.files)
    else {
      redrawBundles()
      const bytes = await file.arrayBuffer()
      if (bundles[side] !== choice) return
      choice.source = openZipBundle(new Uint8Array(bytes), { name: file.name })
    }
  } catch (error) {
    if (bundles[side] !== choice) return
    input.value = '' // Let the same file be chosen again after fixing it.
    choice.error = refusal[error.code] ?? 'Check that the files are available and choose again.'
  }
  const { before, after } = bundles
  if (!before?.source || !after?.source) return redrawBundles()
  const controller = new AbortController()
  bundles.controller = controller
  const { signal } = controller
  const onProgress = async (done, total) => {
    if (signal.aborted) return
    bundles.progress = `Reading files: ${done} of ${total}`
    if (showingBundles()) {
      const status = document.getElementById('bundle-progress')
      if (status) status.textContent = bundles.progress
      announce(bundles.progress)
    }
    // ZIP entries can resolve in the same turn. Let the page paint and accept another choice.
    if (globalThis.scheduler?.yield) await scheduler.yield()
    else await new Promise((resolve) => setTimeout(resolve, 0))
  }
  redrawBundles()
  try {
    const report = await compareBundles(before.source, after.source, { signal, onProgress })
    if (!signal.aborted) bundles.report = report
  } catch (error) {
    if (!signal.aborted) bundles.error = refusal[error.code] ?? 'Check both selections and choose again.'
  }
  if (!signal.aborted) redrawBundles()
}

// Keep native controls mounted across redraws, including their selected files and keyboard focus.
const bundleInputs = { before: {}, after: {} }
function bundlePicker(side) {
  const title = side === 'before' ? 'Earlier version' : 'Later version'
  const pick = (kind, label, glyph, attributes) => {
    const input = h('input', {
      type: 'file', id: `${kind}-${side}`, 'aria-label': `${label} for ${title.toLowerCase()}`,
      onchange: (event) => chooseBundle(side, kind, event.target), ...attributes,
    })
    bundleInputs[side][kind] = input
    return h('label', { class: 'button bundle-input' }, icon(glyph), label, input)
  }
  return h('fieldset', { class: 'bundle-picker' }, h('legend', {}, title),
    pick('folder', 'Folder', 'folder', { webkitdirectory: true, multiple: true }),
    pick('zip', 'ZIP', 'file-text', { accept: '.zip' }))
}
const bundlePickers = sides.map(bundlePicker)

function bundlesView() {
  const controls = h('div', { class: 'toolbar bundle-toolbar' }, sourcePicker(), bundlePickers.map((picker, i) => {
    const source = bundles[sides[i]]?.source
    return h('div', {}, picker, source && h('p', { class: 'file-name' }, icon('check'), visible(source.name), ` · ${plural(source.entries.length, 'file')}`))
  }))
  const { before, after, report, progress } = bundles
  const failed = sides.find((side) => bundles[side]?.error)
  if (failed) return [controls, notice('error', `Can’t open the ${failed === 'before' ? 'earlier' : 'later'} version`, bundles[failed].error)]
  if (bundles.error) return [controls, notice('error', 'Can’t compare these versions', bundles.error)]
  if (!report) {
    if ((before && after) || (before && !before.source) || (after && !after.source)) {
      return [controls, h('div', { 'aria-busy': 'true' }, notice('loading', h('span', { id: 'bundle-progress' }, progress ?? 'Reading files…'), 'Files stay on this device.'))]
    }
    const title = before ? 'Choose the later version' : after ? 'Choose the earlier version' : 'Choose two versions to compare'
    return [controls, notice('empty', title, 'Choose a folder or ZIP for each version. The comparison runs here on your device. Nothing is uploaded.')]
  }
  const summary = Object.entries(groups).map(([key, label]) => `${fileCount(key, report[key])} ${label.toLowerCase()}`).join(', ')
  const empty = Object.keys(groups).every((key) => !report[key].length)
  const title = empty ? (report.complete ? 'No changes' : 'Some folders could not be listed') : summary
  const skipped = report.before.skipped.length + report.after.skipped.length
  const note = [`${report.unchangedCount} unchanged.`, skipped && `${skipped} skipped.`, !report.complete && 'Files not read may have changed.'].filter(Boolean)
  for (const side of sides) {
    if (report[side].root) note.push(`Ignored wrapper folder (${side}): ${visible(report[side].root)}.`)
  }
  return [controls, notice(report.complete ? 'success' : 'partial', title, note.join(' ')), ...(!empty ? [bundleResults(report)] : [])]
}

function fileCount(key, entries) {
  if (key !== 'unread') return entries.length
  return new Set(entries.map(({ beforePath, afterPath }) => JSON.stringify([beforePath, afterPath]))).size
}

function bundleResults(report) {
  const current = bundles.selection ?? Object.keys(groups).map((key) => report[key][0]).find(Boolean)
  if (!current) return null
  const byId = new Map(report.suggestions.map((s) => [s.candidateId, s]))
  const move = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (!step) return
    const items = [...event.currentTarget.querySelectorAll('button.row')]
    const next = items[items.indexOf(document.activeElement) + step]
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }
  const list = Object.entries(groups).map(([key, label]) => {
    const entries = report[key]
    if (!entries.length) return null
    return h('section', { class: 'page-group' }, h('h2', {}, `${label} · ${plural(fileCount(key, entries), 'file')}`),
      h('ul', { class: 'rows' }, entries.map((entry, i) => {
        const linked = entry.suggestedBy && byId.get(entry.suggestedBy)
        return h('li', {}, h('button', {
          type: 'button', class: 'row', id: `bundle-${key}-${i}`, 'aria-current': entry === current ? 'true' : null,
          onclick: () => {
            bundles.selection = entry
            update({ showDetail: true })
            if (matchMedia('(max-width: 860px)').matches) document.getElementById('back')?.focus()
          },
        }, h('span', { class: 'row-name' }, visible(entry.afterPath ?? entry.beforePath)),
        entry.ambiguous && h('span', { class: 'row-folder' }, 'Ambiguous match'),
        entry.requiresConfirmation && h('span', { class: 'row-folder' }, 'Inferred · please confirm'),
        linked && h('span', { class: 'row-folder' }, `Possible ${linked.kind === 'split' ? 'split' : 'merge'} · please confirm`)))
      })))
  })
  return h('div', { class: `split bundle-results ${state.showDetail ? 'show-detail' : ''}` },
    h('div', { class: 'list-pane', onkeydown: move }, list), bundleDetail(report, current))
}

const unreadAdvice = {
  encrypted: ['This file is locked.', 'Choose an unlocked copy.'],
  damaged: ['The file is damaged or incomplete.', 'Save a fresh copy.'],
  scanned: ['The pages are pictures without readable text.', 'Use text recognition and compare again.'],
  textNotDecoded: ['The text could not be decoded.', 'Export a searchable PDF.'],
  unknownEncoding: ['The text encoding is unknown.', 'Save the text as UTF-8.'],
  tooLarge: ['The file exceeds the reading limits.', 'Compare smaller files.'],
  symlink: ['This is a symbolic link.', 'Choose the file itself.'],
  unsupportedCompression: ['The compression method is not supported.', 'Use a standard ZIP with Deflate.'],
  notPermitted: ['The file could not be opened.', 'Check access and choose it again.'],
  folderNotListed: ['A folder could not be listed.', 'Compare two complete folders.'],
  extractorFailed: ['Text extraction failed.', 'Export a searchable PDF.'],
  unsupportedFormat: ['OpenDocument files are not read. Only the stored bytes were compared.', 'Save a copy as Word, Excel or PDF.'],
}

function bundleDetail(report, entry) {
  const { beforePath, afterPath, identity, reason, details } = entry
  const key = Object.keys(groups).find((group) => report[group].includes(entry))
  const [why, next] = unreadAdvice[reason] ?? ['This file could not be read.', 'Check the file and compare again.']
  const suggestions = report.suggestions.filter((s) =>
    (entry.suggestedBy && s.candidateId === entry.suggestedBy) ||
    (beforePath && s.before.includes(beforePath)) || (afterPath && s.after.includes(afterPath)))
  const basis = { path: 'the same path', sameBytes: 'identical bytes', similarText: 'similar text' }[identity.basis]
  const unreadWhere = { before: 'Not read in the earlier version', after: 'Not read in the later version', both: 'Not read in either version' }[entry.side] ?? 'Not read'
  const alternatives = [...new Set([...(entry.ambiguity?.alternatives?.before ?? []), ...(entry.ambiguity?.alternatives?.after ?? [])])]
  return h('section', { class: 'detail-pane', 'aria-label': 'File details' },
    button([icon('arrow-left'), 'All files'], () => {
      update({ showDetail: false })
      document.querySelector('.row[aria-current]')?.focus()
    }, { class: 'button back', id: 'back' }),
    h('header', { class: 'detail-head' }, h('h2', {}, visible(afterPath ?? beforePath)), h('p', {}, groups[key],
      key === 'renamed' && (entry.contentChanged ? ' · Contents changed'
        : report.unread.some((u) => u.beforePath === beforePath && u.afterPath === afterPath) ? ' · Not fully read' : ' · Same contents')),
    beforePath && afterPath && beforePath !== afterPath && h('p', {}, 'Previously: ', visible(beforePath)),
    identity.inferred && basis && h('p', { class: 'quiet' }, `Match inferred from ${basis}.`, entry.requiresConfirmation && ' Please confirm.'),
    entry.ambiguous && h('p', {}, 'Ambiguous match. ', entry.ambiguity?.explanation ?? 'Check the files to confirm.',
      alternatives.length > 0 && ` Other candidates: ${visible(alternatives.join(', '))}.`)),
    suggestions.map((s) => h('p', {}, `Possible ${s.kind === 'split' ? 'split' : 'merge'}: `,
      visible(s.before.join(', ')), ' → ', visible(s.after.join(', ')), '. Please confirm.',
      s.ambiguous && ` Ambiguous: ${s.ambiguity?.explanation ?? 'multiple matches fit.'}`)),
    reason && h('div', { class: 'why' }, h('h3', {}, icon('circle-alert'), unreadWhere), h('p', {}, why),
      entry.sameBytes !== null && h('p', {}, entry.sameBytes ? 'The stored bytes are identical on both sides, but the contents could not be read.' : 'The stored bytes differ between versions.'),
      h('p', {}, h('strong', {}, 'Next step: '), next)),
    unreadPageNotes(entry),
    details && bundleChanges(details))
}

function unreadPageNotes({ unreadPages, side: affected }) {
  return sides.map((side) => (!affected || affected === 'both' || affected === side) && unreadPages?.[side]?.length > 0 &&
    h('p', {}, `Pages without readable text (${side}): ${unreadPages[side].join(', ')}`))
}

function bundleChanges(details) {
  if (details.coverage === 'bytes') return h('p', {}, 'The stored bytes differ. This format was not compared as text.')
  const { pages = [], annotations = [], formFields = [], sheets = [], columns = [], rows = [], cells = [], textChanges, otherParts = [], mixedParts = [], notes = [], lineEndings, formattingChanged } = details
  const renderText = (change) => sides.map((side) => {
    const at = change[`${side}At`]
    if (change[side] == null) return null
    const place = [side === 'before' ? 'Before' : 'After', at?.part, at?.page && `page ${at.page}`, at?.line && `line ${at.line}`, at?.paragraph && `paragraph ${at.paragraph}`]
    return h('div', {}, h('strong', {}, visible(place.filter(Boolean).join(' · '))),
      h('p', {}, markRanges(change[side], change.marks[side], side, visible)))
  })
  const value = (cell, side) => [cell[`${side}Formula`] && `=${cell[`${side}Formula`]}`, cell[`${side}Value`]].filter((v) => v != null).join(' ') || 'empty'
  const pageLabels = { annotations: 'notes or form fields changed', otherContent: 'other content changed', textNotRead: 'changed, but its text could not be read', unknown: 'change not known' }
  const pageText = (p) => {
    const where = p.beforePage && p.afterPage && p.beforePage !== p.afterPage
      ? `Pages ${p.beforePage} → ${p.afterPage}`
      : `Page ${p.beforePage ?? p.afterPage}`
    const what = p.kind === 'moved' ? 'moved' : `${pageLabels[p.kind] ?? p.kind}${p.moved ? ' (moved)' : ''}`
    return `${where}: ${what}${p.alsoChanged ? ` (${p.alsoChanged.join(' and ')} also changed)` : ''}${p.ambiguous ? ' (ambiguous)' : ''}`
  }
  // Bound the size of the DOM even for a report with thousands of edits.
  const items = []
  let omitted = details.textChangesOmitted + (details.cellChangesOmitted ?? 0)
  function show(changes, describe) {
    const shown = changes.slice(0, 100 - items.length)
    omitted += changes.length - shown.length
    for (const c of shown) items.push(h('li', {}, describe(c)))
  }
  const edit = (before, after, between = ' → ') => [
    before != null && h('del', {}, h('span', { class: 'visually-hidden' }, 'Taken out: '), visible(before)), before != null && after != null && between,
    after != null && h('ins', {}, h('span', { class: 'visually-hidden' }, 'Put in: '), visible(after))]
  const isOtherColumn = (c) => c.beforeRef && c.afterRef && c.beforeRef.replace(/\d+/, '') !== c.afterRef.replace(/\d+/, '')
  show(textChanges, renderText)
  show(columns, (c) => visible(`${c.sheetName} · column ${c.afterCol ?? c.beforeCol}${c.header === null ? '' : ` (${c.header.slice(0, 80)})`} ${c.kind}${c.ambiguous ? ' (ambiguous)' : ''}`))
  show(cells, (c) => [visible(`${c.sheetName}!${c.afterRef ?? c.beforeRef} ${isOtherColumn(c) ? `(was ${c.beforeRef}) ` : ''}`), ...edit(value(c, 'before'), value(c, 'after'))])
  show(rows, (r) => visible(`${r.sheetName} · row ${r.afterRow ?? r.beforeRow} ${r.kind}${r.ambiguous ? ' (ambiguous)' : ''}`))
  show(sheets, (s) => visible(`Sheet ${s.beforeName ?? s.afterName} ${s.kind === 'notAligned' ? 'could not be aligned' : s.kind}${s.kind === 'renamed' ? ` to ${s.afterName}` : ''}`))
  // The notes and fields of such a page are listed right after.
  show(pages.filter((p) => p.kind !== 'annotations' || p.moved || p.ambiguous), pageText)
  show(annotations, (n) => [visible(`Page ${n.afterPage ?? n.beforePage} note ${n.kind}${n.afterAuthor ?? n.beforeAuthor ? ` (${n.afterAuthor ?? n.beforeAuthor})` : ''}: `),
    ...edit(n.before === n.after ? null : n.before, n.after, ' ')])
  show(formFields, (f) => {
    const own = f.beforeValue === f.afterValue ? 'State' : 'Value'
    const page = f.afterPage ?? f.beforePage
    return [visible(`${page === null ? 'Form' : `Page ${page}`} field ${f.name || '(no name)'} ${f.kind}: `), ...edit(f[`before${own}`], f[`after${own}`])]
  })
  show(notes, (n) => [visible(`${n.sheetName}!${n.afterCell ?? n.beforeCell} note ${n.kind}${n.afterAuthor ?? n.beforeAuthor ? ` (${n.afterAuthor ?? n.beforeAuthor})` : ''}: `),
    ...edit(n.before === n.after ? null : n.before, n.after, ' ')])
  show(mixedParts, (m) => `${visible(m.sheetName ?? m.part)} also changed: ${m.aspects.map((aspect) => aspectLabels[aspect]).join(', ')}`)
  const mixed = new Set(mixedParts.map(({ part }) => part))
  show(otherParts.filter((part) => !mixed.has(part)), (part) => `Other part changed: ${visible(part)}`)
  show(lineEndings ? [lineEndings] : [], ({ before, after }) => `Line endings changed from ${before} to ${after}`)
  show(formattingChanged ? [true] : [], () => 'Formatting or other content without text changed')
  return [!details.aligned && h('p', {}, 'The texts were too different to line up.'),
    unreadPageNotes(details),
    items.length > 0 ? h('ol', { class: 'bundle-edits' }, items) : h('p', {}, 'Spacing or line breaks changed.'),
    omitted > 0 && h('p', {}, `${plural(omitted, 'more change')} not shown.`)]
}

// --- PDF pages tab --------------------------------------------------------

const pageNumber = (index) => `page ${index + 1}`
const PAGE_CHANGES = {
  moved: (c) => `Moved from ${pageNumber(c.beforeIndex)} to ${pageNumber(c.afterIndex)}`,
  rotated: (c) => `Turned from ${c.beforeRotation}° to ${c.afterRotation}°`,
  resized: () => 'Page size changed',
  replaced: () => 'Contents changed',
  removed: (c) => (c.ambiguous ? 'One of several identical pages was removed' : 'Removed'),
  inserted: (c) => (c.ambiguous ? 'Another copy of an identical page was added' : 'Added'),
  unknownAfter: () => 'Can’t confirm removal',
  unknownBefore: () => 'Can’t confirm it’s new',
  textChanged: () => 'Scanned text was read differently',
  textRecovered: () => 'Text can now be read',
  textLost: () => 'Text can no longer be read',
  extractorChanged: () => 'Read by a different tool',
}

// The text of one side, with the words that the other side doesn't have marked.
function markWords(text, other, side) {
  if (!text || !other) return text
  const { hunks } = side === 'before' ? compareText(text, other) : compareText(other, text)
  return markRanges(text, hunks.map((hunk) => hunk[side]), side)
}

function markRanges(text, ranges, side, escape = (s) => s) {
  const points = Array.from(text)
  let at = 0
  const nodes = ranges.flatMap(({ start, end }) => {
    const same = escape(points.slice(at, start).join(''))
    at = end
    return [same, end > start && h(side === 'before' ? 'del' : 'ins', {},
      h('span', { class: 'visually-hidden' }, side === 'before' ? 'Taken out: ' : 'Put in: '), escape(points.slice(start, end).join('')))]
  })
  return [...nodes, escape(points.slice(at).join(''))]
}

function miniPage(page, other, side, label, current) {
  if (!page) return h('div', { class: 'mini mini-gap' }, h('span', { class: 'quiet' }, 'No page'))
  return h('figure', { class: `mini ${current ? 'mini-current' : ''}` },
    h('div', { class: 'sheet', style: page.rotation ? `transform: rotate(${page.rotation}deg) scale(0.77)` : null },
      h('strong', {}, markWords(page.title, other?.title, side) || 'Blank page'), page.title && h('span', { class: 'ink' }), page.title && h('span', { class: 'ink short' }),
      page.text && h('q', {}, markWords(page.text, other?.text, side))),
    h('figcaption', {}, label, current && h('span', { class: 'visually-hidden' }, ', selected')))
}

function pagesView() {
  const { before, after, name } = sample.handbook
  const diff = comparePdfPages(before, after)
  const groups = [
    ['Contents', 'What a page says or shows', diff.contentChanges],
    ['Layout', 'Order, rotation and size', diff.layoutChanges],
    ['Scanned text', 'What a tool read from the page. The page itself is the same.', diff.extractionChanges],
  ]
  const all = groups.flatMap(([, , list]) => list)
  const keyOf = (c) => `${c.kind}-${c.beforeIndex}-${c.afterIndex}`
  const current = all.find((c) => keyOf(c) === state.pageChange) ?? all[0]

  const pairs = diff.alignment.map((p) => [p.beforeIndex, p.afterIndex])
  for (const c of diff.contentChanges) pairs.push([c.beforeIndex, c.afterIndex])
  pairs.sort((x, y) => (x[1] ?? x[0] - 0.5) - (y[1] ?? y[0] - 0.5))

  return [notice('success', `${plural(all.length, 'change')} in ${name}`, `${diff.beforePageCount} pages before, ${diff.afterPageCount} pages after. Pages are matched by what they show, so an added page doesn’t shift the rest.`),
    h('div', { class: 'split' },
      h('section', { class: 'list-pane', 'aria-label': 'Page changes' }, groups.map(([title, help, list]) => h('section', { class: 'page-group' },
        h('h2', {}, title), h('p', { class: 'quiet' }, help),
        list.length === 0 ? h('p', { class: 'quiet' }, 'No changes') : h('ul', { class: 'rows' }, list.map((c) => {
          const title = (c.afterIndex !== null ? after.pages[c.afterIndex] : before.pages[c.beforeIndex]).title || 'Blank page'
          return h('li', {}, h('button', {
            type: 'button', class: 'row', id: `page-${keyOf(c)}`, 'aria-current': c === current ? 'true' : null,
            onclick: () => {
              update({ pageChange: keyOf(c) })
              document.querySelector('.mini-current')?.scrollIntoView({ block: 'nearest' })
            },
          }, h('span', { class: 'row-name' }, title), h('span', { class: 'row-folder' }, PAGE_CHANGES[c.kind](c))))
        }))))),
      h('section', { class: 'detail-pane', 'aria-label': 'Pages side by side' },
        h('div', { class: 'page-columns' }, h('h3', {}, 'Before'), h('h3', {}, 'After'),
          pairs.map(([b, a]) => {
            const isCurrent = current && ((b !== null && b === current.beforeIndex) || (a !== null && a === current.afterIndex))
            const [left, right] = [before.pages[b], after.pages[a]]
            return [miniPage(left, right, 'before', left && `Page ${b + 1}`, isCurrent), miniPage(right, left, 'after', right && `Page ${a + 1}`, isCurrent)]
          }))))]
}

// --- Possible matches tab -------------------------------------------------

function evidence(candidate) {
  const signal = Object.fromEntries(candidate.signals.map((s) => [s.signal, s]))
  const { copies } = signal
  const more = Math.max(copies.before, copies.after)
  return [
    [signal.content.match, signal.content.match ? 'Same contents' : 'Different contents'],
    [signal.label.similarity === 1, signal.label.similarity === 1 ? 'Same name' : `Names ${Math.round(signal.label.similarity * 100)}% alike`],
    [!candidate.ambiguous, candidate.ambiguous ? `${more} files share these ${copies.of === 'content' ? 'contents' : 'names'}` : 'No other file fits'],
  ]
}

function matchesView() {
  const { before, after } = sample.imported
  const proposal = proposeIdentityCandidates(before, after)
  const decisions = [...state.decisions].map(([candidateId, decision]) => ({
    candidateId, decision, decidedBy: 'you', acknowledgeAmbiguity: state.checkedCopies.has(candidateId),
  }))
  const result = adjudicateCandidates(proposal, decisions)
  const ruledOut = new Set(result.unresolved.filter((c) => c.ruledOut).map((c) => c.candidateId))
  const open = result.unresolved.length - ruledOut.size

  const alias = new Map(result.accepted.map((pair) => [pair.afterId, pair.beforeId]))
  const matched = compare(before, { ...after, items: after.items.map((item) => ({ ...item, id: alias.get(item.id) ?? item.id })) })
  const counts = groupTransitions(matched).reduce((map, t) => ({ ...map, [t.status]: (map[t.status] ?? 0) + 1 }), {})

  const decide = ({ candidateId: id, before, after }, decision) => {
    if (decision) state.decisions.set(id, decision)
    else {
      state.decisions.delete(id)
      state.checkedCopies.delete(id)
    }
    update(null, `match-${id}`)
    const did = decision === 'accept' ? 'Marked as the same file' : decision ? 'Marked as different files' : 'Decision cleared'
    announce(`${did}: ${before.label} and ${after.label}`)
  }
  const card = (c) => {
    const decision = state.decisions.get(c.candidateId)
    const blocked = ruledOut.has(c.candidateId)
    const needsCheck = c.ambiguous && !state.checkedCopies.has(c.candidateId)
    const names = `${c.before.label} and ${c.after.label}`
    return h('li', { class: 'match', id: `match-${c.candidateId}`, tabindex: '-1' },
      h('div', { class: 'match-names' }, h('span', {}, c.before.label), icon('arrow-right'), h('span', {}, c.after.label)),
      h('ul', { class: 'evidence' }, evidence(c).map(([good, words]) => h('li', {}, icon(good ? 'check' : 'circle-alert'), words))),
      decision
        ? h('div', { class: 'actions' }, h('strong', { class: 'decision' }, icon(decision === 'accept' ? 'circle-check' : 'x'), decision === 'accept' ? 'Same file' : 'Different files'),
          button('Undo', () => decide(c, null), { 'aria-label': `Undo: ${names}` }))
        : blocked
          ? h('p', { class: 'quiet' }, 'One of these files is already matched.')
          : [c.ambiguous && h('label', { class: 'filter' }, h('input', {
            type: 'checkbox', id: `check-${c.candidateId}`, checked: !needsCheck,
            onchange: (event) => {
              if (event.target.checked) state.checkedCopies.add(c.candidateId)
              else state.checkedCopies.delete(c.candidateId)
              update()
            },
          }), h('span', {}, 'I checked the copies and this is the right one')),
          h('div', { class: 'actions' },
            button('Same file', () => decide(c, 'accept'), { disabled: needsCheck, 'aria-label': `Same file: ${names}` }),
            button('Different files', () => decide(c, 'reject'), { 'aria-label': `Different files: ${names}` }))])
  }

  const title = open > 0 ? `${plural(open, 'possible match', 'possible matches')} to review` : 'Every match is reviewed'
  const parts = [counts.changed && `${counts.changed} changed`, counts.removed && `${counts.removed} removed`, counts.added && `${counts.added} added`].filter(Boolean)
  return [notice(open > 0 ? 'partial' : 'success', title, 'An import gave every file a new ID. Decide which old files (left) match new files (right).'),
    h('p', { class: 'outcome', id: 'outcome' }, h('strong', {}, 'With your decisions: '), parts.length > 0 ? parts.join(', ') : 'no changes'),
    h('ul', { class: 'matches' }, proposal.candidates.map(card))]
}

// --- shell ----------------------------------------------------------------

function render() {
  const views = { changes: changesView, pages: pagesView, matches: matchesView }
  const pick = (id) => () => update({ tab: id, showDetail: false }, `tab-${id}`)
  const keys = (event) => {
    const at = TABS.findIndex((t) => t.id === state.tab)
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    pick(TABS[(next + TABS.length) % TABS.length].id)()
  }
  document.getElementById('tabs').replaceChildren(...TABS.map((t) => h('button', {
    type: 'button', role: 'tab', id: `tab-${t.id}`, 'aria-selected': String(t.id === state.tab), 'aria-controls': 'panel',
    tabindex: t.id === state.tab ? '0' : '-1', onclick: pick(t.id), onkeydown: keys,
  }, icon(t.icon), t.label)))
  document.getElementById('main').replaceChildren(
    h('div', { role: 'tabpanel', id: 'panel', 'aria-labelledby': `tab-${state.tab}` }, ...views[state.tab]().flat(Infinity)))
}

const theme = document.getElementById('theme')
function setDark(dark) {
  document.documentElement.classList.toggle('dark', dark)
  theme.setAttribute('aria-pressed', String(dark))
}
theme.addEventListener('click', () => setDark(!document.documentElement.classList.contains('dark')))
setDark(matchMedia('(prefers-color-scheme: dark)').matches)

// Links such as #pages or #changes/1/3 open a view directly. Versions count from 1.
const [tab, from, to] = location.hash.slice(1).split('/')
if (TABS.some((t) => t.id === tab)) state.tab = tab
const inRange = (n) => sample.versions[Number(n) - 1] !== undefined
if (inRange(from) && inRange(to)) Object.assign(state, { beforeIndex: from - 1, afterIndex: to - 1 })
if (tab === 'files' || tab === 'bundles') state.source = tab
render()
