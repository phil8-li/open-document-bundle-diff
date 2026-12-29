import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { adjudicateReorganization, proposeBundleReorganization } from '../index.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const side = (documents, complete = true) => ({ complete, documents })
const doc = (filePath, text, content = text === null ? `bin:${filePath}` : `txt:${text}`) => ({
  path: filePath,
  content,
  text,
})

const SECTION_A =
  'Spring garden planting begins once the morning frost clears across the raised cedar beds along the south fence. Sow snap peas, crisp radishes, curly spinach, and sweet carrots in loose composted soil spaced carefully for steady sunlight and gentle airflow throughout April.'
const SECTION_B =
  'Summer watering relies on drip hoses running beneath a thick layer of shredded oat straw to limit midday evaporation. Tomato vines climb bamboo trellises, while basil and marigolds fill the sunny border corners beside the wooden tool shed and rainwater barrel.'
const SECTION_C =
  'Autumn harvest wraps up with curing winter squash on slatted shelves inside the dry porch before temperatures dip below freezing. Pull spent bean stalks, scatter crimson clover seed across resting plots, and label saved pepper packets inside a sealed tin box.'

test('BD-23: exact renames, moves, and move+rename by equal content key', () => {
  const before = side([
    doc('stay.md', SECTION_A, 'k-stay'),
    doc('notes.md', SECTION_B, 'k-rename'),
    doc('garden-plan.txt', SECTION_C, 'k-move'),
    doc('drafts/trip.md', 'Packing boots rain jacket and compass.', 'k-both'),
  ])
  const after = side([
    doc('stay.md', SECTION_A, 'k-stay'),
    doc('summer-notes.md', SECTION_B, 'k-rename'),
    doc('plans/garden-plan.txt', SECTION_C, 'k-move'),
    doc('trips/autumn-hike.md', 'Packing boots rain jacket and compass.', 'k-both'),
  ])
  const result = proposeBundleReorganization(before, after)
  assert.equal(result.complete, true)
  assert.deepEqual(result.unmatched, { before: [], after: [] })
  assert.deepEqual(
    result.candidates.map((c) => ({
      kind: c.kind,
      before: c.before,
      after: c.after,
      contentChanged: c.contentChanged,
      similarity: c.similarity,
      ambiguous: c.ambiguous,
      ambiguity: c.ambiguity,
      inferred: c.inferred,
      requiresConfirmation: c.requiresConfirmation,
      status: c.status,
      parts: c.parts,
    })),
    [
      {
        kind: 'movedAndRenamed',
        before: ['drafts/trip.md'],
        after: ['trips/autumn-hike.md'],
        contentChanged: false,
        similarity: 1,
        ambiguous: false,
        ambiguity: null,
        inferred: true,
        requiresConfirmation: true,
        status: 'proposed',
        parts: [],
      },
      {
        kind: 'moved',
        before: ['garden-plan.txt'],
        after: ['plans/garden-plan.txt'],
        contentChanged: false,
        similarity: 1,
        ambiguous: false,
        ambiguity: null,
        inferred: true,
        requiresConfirmation: true,
        status: 'proposed',
        parts: [],
      },
      {
        kind: 'renamed',
        before: ['notes.md'],
        after: ['summer-notes.md'],
        contentChanged: false,
        similarity: 1,
        ambiguous: false,
        ambiguity: null,
        inferred: true,
        requiresConfirmation: true,
        status: 'proposed',
        parts: [],
      },
    ],
  )
})

test('BD-23: rename + modify without IDs yields one inferred candidate requiring confirmation', () => {
  const edited = SECTION_A.replace('snap peas', 'sugar snap peas').replace('April', 'May')
  const before = side([doc('notes/spring.md', SECTION_A, 'k1')])
  const after = side([doc('notes/spring-updated.md', edited, 'k2')])
  const result = proposeBundleReorganization(before, after)
  assert.equal(result.candidates.length, 1)
  const [candidate] = result.candidates
  assert.equal(candidate.kind, 'renamed')
  assert.deepEqual(candidate.before, ['notes/spring.md'])
  assert.deepEqual(candidate.after, ['notes/spring-updated.md'])
  assert.equal(candidate.contentChanged, true)
  assert.equal(candidate.inferred, true)
  assert.equal(candidate.requiresConfirmation, true)
  assert.equal(candidate.status, 'proposed')
  assert.equal(candidate.ambiguous, false)
  assert.equal(candidate.ambiguity, null)
  assert.ok(candidate.similarity >= 0.5 && candidate.similarity < 1)
  assert.deepEqual(result.unmatched, { before: [], after: [] })
})

test('BD-23: splits 1->2, 1->3, keeping original filename, and with minor edits', () => {
  // 1 -> 2 new files
  const two = proposeBundleReorganization(
    side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}`)]),
    side([doc('spring.md', SECTION_A), doc('summer.md', SECTION_B)]),
  )
  assert.equal(two.candidates.length, 1)
  assert.equal(two.candidates[0].kind, 'split')
  assert.deepEqual(two.candidates[0].before, ['guide.md'])
  assert.deepEqual(two.candidates[0].after, ['spring.md', 'summer.md'])
  assert.equal(two.candidates[0].parts.length, 2)
  assert.ok(two.candidates[0].parts.every((p) => p.share >= 0.9))
  assert.equal(two.candidates[0].ambiguous, false)
  assert.deepEqual(two.unmatched, { before: [], after: [] })

  // 1 -> 3 new files
  const three = proposeBundleReorganization(
    side([doc('almanac.md', `${SECTION_A}\n\n${SECTION_B}\n\n${SECTION_C}`)]),
    side([doc('part-1.md', SECTION_A), doc('part-2.md', SECTION_B), doc('part-3.md', SECTION_C)]),
  )
  assert.equal(three.candidates.length, 1)
  assert.equal(three.candidates[0].kind, 'split')
  assert.deepEqual(three.candidates[0].after, ['part-1.md', 'part-2.md', 'part-3.md'])
  assert.equal(three.candidates[0].ambiguous, false)

  // Keeping original filename as one part
  const keepName = proposeBundleReorganization(
    side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}`)]),
    side([doc('guide.md', SECTION_A), doc('guide-2.md', SECTION_B)]),
  )
  assert.equal(keepName.candidates.length, 1)
  assert.equal(keepName.candidates[0].kind, 'split')
  assert.deepEqual(keepName.candidates[0].before, ['guide.md'])
  assert.deepEqual(keepName.candidates[0].after, ['guide-2.md', 'guide.md'])
  assert.equal(keepName.candidates[0].ambiguous, false)
  assert.deepEqual(keepName.unmatched, { before: [], after: [] })

  // Split with minor edits in each part
  const editedSplit = proposeBundleReorganization(
    side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}`)]),
    side([
      doc('spring-edited.md', `Spring chapter heading.\n${SECTION_A.replace('radishes', 'turnips')}`),
      doc('summer-edited.md', `Summer chapter heading.\n${SECTION_B.replace('bamboo', 'cedar')}`),
    ]),
  )
  assert.equal(editedSplit.candidates.length, 1)
  assert.equal(editedSplit.candidates[0].kind, 'split')
  assert.equal(editedSplit.candidates[0].ambiguous, false)
})

test('BD-23: merges 2->1, 3->1, keeping original filename, and with minor edits', () => {
  // 2 -> 1
  const two = proposeBundleReorganization(
    side([doc('spring.md', SECTION_A), doc('summer.md', SECTION_B)]),
    side([doc('handbook.md', `${SECTION_A}\n\n${SECTION_B}`)]),
  )
  assert.equal(two.candidates.length, 1)
  assert.equal(two.candidates[0].kind, 'merged')
  assert.deepEqual(two.candidates[0].before, ['spring.md', 'summer.md'])
  assert.deepEqual(two.candidates[0].after, ['handbook.md'])
  assert.equal(two.candidates[0].parts.length, 2)
  assert.equal(two.candidates[0].ambiguous, false)
  assert.deepEqual(two.unmatched, { before: [], after: [] })

  // 3 -> 1 with minor edits
  const three = proposeBundleReorganization(
    side([doc('a.md', SECTION_A), doc('b.md', SECTION_B), doc('c.md', SECTION_C)]),
    side([
      doc(
        'combined.md',
        `${SECTION_A.replace('cedar', 'redwood')}\n\n${SECTION_B}\n\n${SECTION_C.replace('porch', 'shed')}`,
      ),
    ]),
  )
  assert.equal(three.candidates.length, 1)
  assert.equal(three.candidates[0].kind, 'merged')
  assert.deepEqual(three.candidates[0].before, ['a.md', 'b.md', 'c.md'])
  assert.equal(three.candidates[0].ambiguous, false)

  // Keeping target filename as one source
  const keepName = proposeBundleReorganization(
    side([doc('guide.md', SECTION_A), doc('guide-2.md', SECTION_B)]),
    side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}`)]),
  )
  assert.equal(keepName.candidates.length, 1)
  assert.equal(keepName.candidates[0].kind, 'merged')
  assert.deepEqual(keepName.candidates[0].before, ['guide-2.md', 'guide.md'])
  assert.deepEqual(keepName.candidates[0].after, ['guide.md'])
})

test('BD-23: identical and near-identical templates are marked ambiguous with explanation and alternatives', () => {
  // Identical content keys
  const sameKey = proposeBundleReorganization(
    side([doc('t1.md', SECTION_A, 'same'), doc('t2.md', SECTION_A, 'same'), doc('t3.md', SECTION_A, 'same')]),
    side([doc('u1.md', SECTION_A, 'same'), doc('u2.md', SECTION_A, 'same')]),
  )
  assert.equal(sameKey.candidates.length, 2)
  for (const c of sameKey.candidates) {
    assert.equal(c.ambiguous, true)
    assert.equal(c.ambiguity.reason, 'identicalCopies')
    assert.ok(c.ambiguity.explanation.length > 0)
    assert.ok(c.ambiguity.alternatives.before.length >= 2)
    assert.ok(c.ambiguity.alternatives.after.length >= 1)
    assert.ok(!c.ambiguity.explanation.includes('t1.md'))
  }
  assert.equal(sameKey.unmatched.before.length, 1)
  assert.deepEqual(sameKey.unmatched.after, [])

  // Identical copy already matched by equal path still makes the free copy ambiguous
  const withKept = proposeBundleReorganization(
    side([doc('keep.md', SECTION_A, 'same'), doc('old.md', SECTION_A, 'same')]),
    side([doc('keep.md', SECTION_A, 'same'), doc('new.md', SECTION_A, 'same')]),
  )
  assert.equal(withKept.candidates.length, 1)
  assert.equal(withKept.candidates[0].ambiguous, true)
  assert.equal(withKept.candidates[0].ambiguity.reason, 'identicalCopies')
  assert.deepEqual(withKept.candidates[0].ambiguity.alternatives, { before: ['keep.md'], after: ['keep.md'] })

  // Near-identical templates with different content keys
  const near = proposeBundleReorganization(
    side([
      doc('tpl-a.md', `${SECTION_A} first draft copy.`, 'k1'),
      doc('tpl-b.md', `${SECTION_A} second draft copy.`, 'k2'),
    ]),
    side([
      doc('tpl-c.md', `${SECTION_A} third draft copy.`, 'k3'),
      doc('tpl-d.md', `${SECTION_A} fourth draft copy.`, 'k4'),
    ]),
  )
  assert.equal(near.candidates.length, 2)
  for (const c of near.candidates) {
    assert.equal(c.ambiguous, true)
    assert.equal(c.ambiguity.reason, 'similarAlternative')
    assert.ok(c.ambiguity.explanation.length > 0)
    assert.ok(c.ambiguity.alternatives.before.length >= 1 || c.ambiguity.alternatives.after.length >= 1)
  }

  // Incomplete listing marks even a unique pair ambiguous
  const incomplete = proposeBundleReorganization(
    side([doc('a.md', SECTION_A, 'k')], false),
    side([doc('b.md', SECTION_A, 'k')], true),
  )
  assert.equal(incomplete.complete, false)
  assert.equal(incomplete.candidates[0].ambiguous, true)
  assert.equal(incomplete.candidates[0].ambiguity.reason, 'incompleteListing')
  assert.ok(incomplete.candidates[0].ambiguity.explanation.length > 0)
})

test('BD-23: different instances of the same form are not falsely matched', () => {
  const march = [
    'Monthly Weather Observation Log',
    'Station: North Ridge',
    'Month: March 2026',
    'Observer: Lin',
    'This standard monthly weather observation log records verified readings collected every morning using calibrated rooftop instruments.',
    'Mean High: 11.4',
    'Mean Low: 2.1',
    'Rainfall: 48',
    'Wind Peak: 34',
    'Sunny Days: 12',
    'Pressure: 1013',
  ].join('\n')
  const april = [
    'Monthly Weather Observation Log',
    'Station: North Ridge',
    'Month: April 2026',
    'Observer: Sam',
    'This standard monthly weather observation log records verified readings collected every morning using calibrated rooftop instruments.',
    'Mean High: 16.8',
    'Mean Low: 6.3',
    'Rainfall: 22',
    'Wind Peak: 27',
    'Sunny Days: 19',
    'Pressure: 1019',
  ].join('\n')

  const result = proposeBundleReorganization(
    side([doc('weather-march.md', march, 'km')]),
    side([doc('weather-april.md', april, 'ka')]),
  )
  assert.deepEqual(result.candidates, [])
  assert.deepEqual(result.unmatched, { before: ['weather-march.md'], after: ['weather-april.md'] })
})

test('BD-23: short files (< 12 words) and files without words', () => {
  // Files without words match by equal content only
  const bin = proposeBundleReorganization(
    side([doc('photo.png', null, 'sha-1'), doc('other.png', null, 'sha-2')]),
    side([doc('img/photo-copy.png', null, 'sha-1'), doc('img/new.png', null, 'sha-3')]),
  )
  assert.equal(bin.candidates.length, 1)
  assert.equal(bin.candidates[0].kind, 'movedAndRenamed')
  assert.deepEqual(bin.unmatched, { before: ['other.png'], after: ['img/new.png'] })

  // Short files with high word share AND name similarity match
  const shortMatch = proposeBundleReorganization(
    side([doc('checklist.txt', 'pack boots jacket lantern map compass', 's1')]),
    side([doc('checklist-v2.txt', 'pack boots jacket lantern map compass water', 's2')]),
  )
  assert.equal(shortMatch.candidates.length, 1)
  assert.equal(shortMatch.candidates[0].kind, 'renamed')

  // Short files with unrelated names do NOT match even with similar words (different content key)
  const shortNoMatch = proposeBundleReorganization(
    side([doc('alpha.txt', 'pack boots jacket lantern map compass', 's1')]),
    side([doc('zebra.txt', 'pack boots jacket lantern map compass water', 's2')]),
  )
  assert.deepEqual(shortNoMatch.candidates, [])

  // Punctuation-only text matches by equal content only
  const punct = proposeBundleReorganization(
    side([doc('a.txt', '---', 'p1')]),
    side([doc('b.txt', '...', 'p2')]),
  )
  assert.deepEqual(punct.candidates, [])
})

test('BD-23: adjudicateReorganization enforces named decisions, ambiguity ack, conflicts, and tamper detection', () => {
  const proposal = proposeBundleReorganization(
    side([
      doc('unique.md', SECTION_A, 'ku'),
      doc('dup1.md', SECTION_B, 'kd'),
      doc('dup2.md', SECTION_B, 'kd'),
    ]),
    side([
      doc('unique-new.md', SECTION_A, 'ku'),
      doc('dup-a.md', SECTION_B, 'kd'),
      doc('dup-b.md', SECTION_B, 'kd'),
    ]),
  )
  const uniq = proposal.candidates.find((c) => c.before[0] === 'unique.md')
  const dup = proposal.candidates.find((c) => c.ambiguous)
  const dup2 = proposal.candidates.find((c) => c.ambiguous && c.candidateId !== dup.candidateId)

  const accepted = adjudicateReorganization(proposal, [
    { candidateId: uniq.candidateId, decision: 'accept', decidedBy: 'Dana' },
    { candidateId: dup.candidateId, decision: 'accept', decidedBy: 'Dana', acknowledgeAmbiguity: true },
    { candidateId: dup2.candidateId, decision: 'reject', decidedBy: 'Lin' },
  ])
  assert.equal(accepted.accepted.length, 2)
  assert.equal(accepted.rejected.length, 1)
  assert.deepEqual(accepted.unresolved, [])
  assert.deepEqual(accepted.accepted[1], {
    candidateId: uniq.candidateId,
    before: ['unique.md'],
    after: ['unique-new.md'],
    ambiguous: false,
    decidedBy: 'Dana',
  })

  // Missing decidedBy or bad decision
  assert.throws(
    () => adjudicateReorganization(proposal, [{ candidateId: uniq.candidateId, decision: 'accept' }]),
    { message: 'invalid decision' },
  )
  assert.throws(
    () => adjudicateReorganization(proposal, [{ candidateId: uniq.candidateId, decision: 'accept', decidedBy: '   ' }]),
    { message: 'invalid decision' },
  )
  assert.throws(
    () => adjudicateReorganization(proposal, [{ candidateId: uniq.candidateId, decision: 'maybe', decidedBy: 'Dana' }]),
    { message: 'invalid decision' },
  )

  // Ambiguous accept without acknowledgeAmbiguity: true
  assert.throws(
    () => adjudicateReorganization(proposal, [{ candidateId: dup.candidateId, decision: 'accept', decidedBy: 'Dana' }]),
    { message: 'ambiguous candidate needs acknowledgement' },
  )

  // Unknown / stale candidateId (e.g. when underlying content key changed)
  assert.throws(
    () => adjudicateReorganization(proposal, [{ candidateId: 'SECRET_ID', decision: 'accept', decidedBy: 'Dana' }]),
    { message: 'unknown candidate' },
  )
  const changedKey = proposeBundleReorganization(
    side([doc('unique.md', SECTION_A, 'ku-new')]),
    side([doc('unique-new.md', SECTION_A, 'ku-new')]),
  )
  assert.throws(
    () => adjudicateReorganization(changedKey, [{ candidateId: uniq.candidateId, decision: 'accept', decidedBy: 'Dana' }]),
    { message: 'unknown candidate' },
  )

  // Tampered candidate inside proposal (clearing ambiguous flag or mutating kind/paths)
  const tampered = {
    ...proposal,
    candidates: proposal.candidates.map((c) =>
      c.candidateId === dup.candidateId ? { ...c, ambiguous: false, ambiguity: null } : c,
    ),
  }
  assert.throws(() => adjudicateReorganization(tampered, []), { message: 'invalid adjudication' })

  const tamperedComplete = { ...proposal, complete: false }
  assert.throws(() => adjudicateReorganization(tamperedComplete, []), { message: 'invalid adjudication' })

  // Duplicate decision on same candidateId
  assert.throws(
    () =>
      adjudicateReorganization(proposal, [
        { candidateId: uniq.candidateId, decision: 'accept', decidedBy: 'Dana' },
        { candidateId: uniq.candidateId, decision: 'reject', decidedBy: 'Dana' },
      ]),
    { message: 'conflicting decisions' },
  )

  // Conflicting path reuse across two distinct intact candidates (e.g. overlapping proposals combined)
  const altProposal = proposeBundleReorganization(
    side([doc('unique.md', SECTION_A, 'ku')]),
    side([doc('unique-other.md', SECTION_A, 'ku')]),
  )
  const alt = altProposal.candidates[0]
  const combined = { complete: true, candidates: [uniq, alt], unmatched: { before: [], after: [] } }
  assert.throws(
    () =>
      adjudicateReorganization(combined, [
        { candidateId: uniq.candidateId, decision: 'accept', decidedBy: 'Dana' },
        { candidateId: alt.candidateId, decision: 'accept', decidedBy: 'Dana' },
      ]),
    { message: 'conflicting decisions' },
  )
  const ruled = adjudicateReorganization(combined, [
    { candidateId: uniq.candidateId, decision: 'accept', decidedBy: 'Dana' },
  ])
  assert.deepEqual(ruled.unresolved, [
    {
      candidateId: alt.candidateId,
      before: ['unique.md'],
      after: ['unique-other.md'],
      ambiguous: false,
      ruledOut: true,
    },
  ])
})

test('BD-23: input validation, no caller data leakage, determinism, and bounded work', () => {
  const ok = side([doc('a.md', 'hello')])
  for (const [b, a] of [
    [null, ok],
    [ok, null],
    [{ complete: 'yes', documents: [] }, ok],
    [{ complete: true, documents: 'nope' }, ok],
    [side([{ path: '', content: 'k', text: null }]), ok],
    [side([{ path: 'SECRET.md', content: '', text: null }]), ok],
    [side([{ path: 'SECRET.md', content: 'k', text: 123 }]), ok],
    [side([doc('SECRET.md', 'x'), doc('SECRET.md', 'y')]), ok],
  ]) {
    assert.throws(
      () => proposeBundleReorganization(b, a),
      (err) => err.message === 'invalid reorganization input' && !err.message.includes('SECRET'),
    )
  }

  for (const options of [null, 5, [], { typo: true }, { maxParts: 1 }, { maxParts: 0 }, { maxParts: 2.5 }, { maxParts: '8' }]) {
    assert.throws(() => proposeBundleReorganization(ok, ok, options), { message: 'invalid options' })
  }

  // Order independence / determinism
  const docsB = [doc('z.md', SECTION_C, 'kc'), doc('a.md', SECTION_A, 'ka'), doc('m.md', SECTION_B, 'kb')]
  const docsA = [doc('m2.md', SECTION_B.replace('drip', 'soaker'), 'kb2'), doc('z2.md', SECTION_C, 'kc'), doc('a2.md', SECTION_A, 'ka')]
  const forward = proposeBundleReorganization(side(docsB), side(docsA))
  const reversed = proposeBundleReorganization(side([...docsB].reverse()), side([...docsA].reverse()))
  assert.deepEqual(forward, reversed)

  // Character bound (> 50M chars): falls back to step 1 only without crashing or hanging
  const huge = 'garden '.repeat(4_000_000) // ~28M chars each -> ~56M total
  const bounded = proposeBundleReorganization(
    side([doc('big-a.md', huge, 'same-big'), doc('other-a.md', SECTION_A, 'oa')]),
    side([doc('big-b.md', huge, 'same-big'), doc('other-b.md', SECTION_A.replace('April', 'May'), 'ob')]),
  )
  assert.equal(bounded.candidates.length, 1)
  assert.deepEqual(bounded.candidates[0].before, ['big-a.md'])
  assert.deepEqual(bounded.candidates[0].after, ['big-b.md'])

  // Browser safety: zero node:* imports in src/reorganize.js
  const source = readFileSync(path.join(root, 'src/reorganize.js'), 'utf8')
  assert.equal(/node:/.test(source), false)
})

test('BD-23: edge cases — duplicated split source/part, maxParts, prototype-safe paths, CJK, and synthetic precision/recall suite', () => {
  // Split when two identical copies of the source existed before -> ambiguous
  const dupSplit = proposeBundleReorganization(
    side([doc('g1.md', `${SECTION_A}\n\n${SECTION_B}`, 'kg'), doc('g2.md', `${SECTION_A}\n\n${SECTION_B}`, 'kg')]),
    side([doc('p1.md', SECTION_A), doc('p2.md', SECTION_B)]),
  )
  assert.equal(dupSplit.candidates.length, 1)
  assert.equal(dupSplit.candidates[0].kind, 'split')
  assert.equal(dupSplit.candidates[0].ambiguous, true)
  assert.equal(dupSplit.candidates[0].ambiguity.reason, 'similarAlternative')
  assert.equal(dupSplit.unmatched.before.length, 1)

  // Split when an extra copy of one part exists -> ambiguous
  const dupPart = proposeBundleReorganization(
    side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}`)]),
    side([doc('p1a.md', SECTION_A, 'ka1'), doc('p1b.md', SECTION_A, 'ka2'), doc('p2.md', SECTION_B, 'kb')]),
  )
  assert.equal(dupPart.candidates.length, 1)
  assert.equal(dupPart.candidates[0].kind, 'split')
  assert.equal(dupPart.candidates[0].ambiguous, true)
  assert.ok(dupPart.candidates[0].ambiguity.alternatives.after.length >= 1)

  // maxParts=2 limits a 3-way split and marks it ambiguous because the third part was left out
  const capped = proposeBundleReorganization(
    side([doc('almanac.md', `${SECTION_A}\n\n${SECTION_B}\n\n${SECTION_C}`)]),
    side([doc('p1.md', SECTION_A), doc('p2.md', SECTION_B), doc('p3.md', SECTION_C)]),
    { maxParts: 2 },
  )
  assert.equal(capped.candidates.length, 1)
  assert.equal(capped.candidates[0].after.length, 2)
  assert.equal(capped.candidates[0].ambiguous, true)

  // Renamed file with edited form instance (same month, 1 number corrected) still matches
  const marchV1 =
    'Monthly Weather Observation Log\nStation: North Ridge\nMonth: March 2026\nObserver: Lin\nMean High: 11.4\nMean Low: 2.1\nRainfall: 48\nWind Peak: 34\nSunny Days: 12\nThis log records morning readings from rooftop instruments.'
  const marchV2 = marchV1.replace('11.4', '11.9').replace('48', '49')
  const sameMonth = proposeBundleReorganization(
    side([doc('weather-march-draft.md', marchV1, 'm1')]),
    side([doc('weather-march-final.md', marchV2, 'm2')]),
  )
  assert.equal(sameMonth.candidates.length, 1)
  assert.equal(sameMonth.candidates[0].contentChanged, true)
  assert.equal(sameMonth.candidates[0].ambiguous, false)

  // Different content key with identical normalized words -> contentChanged: false
  const wsOnly = proposeBundleReorganization(
    side([doc('notes.md', SECTION_A, 'w1')]),
    side([doc('notes-clean.md', `  ${SECTION_A.toUpperCase()}  `, 'w2')]),
  )
  assert.equal(wsOnly.candidates.length, 1)
  assert.equal(wsOnly.candidates[0].contentChanged, false)
  assert.equal(wsOnly.candidates[0].similarity, 1)

  // Prototype-safe paths and frozen inputs
  const protoBefore = Object.freeze({
    complete: true,
    documents: Object.freeze([Object.freeze(doc('constructor', SECTION_A, 'kp'))]),
  })
  const protoAfter = Object.freeze({
    complete: true,
    documents: Object.freeze([Object.freeze(doc('__proto__/toString', SECTION_A, 'kp'))]),
  })
  const protoRes = proposeBundleReorganization(protoBefore, protoAfter)
  assert.equal(protoRes.candidates.length, 1)
  assert.equal(protoRes.candidates[0].kind, 'movedAndRenamed')

  // CJK text rename + edit
  const cjkA = '春日园艺计划记录了清晨浇水播种施肥修剪与观察幼苗生长的全过程，并在笔记本中标注每日温度湿度与光照时长。'
  const cjkB = '春日园艺计划记录了清晨浇水播种施肥修剪与观察幼苗生长的全过程，并在笔记本中标注每日气温湿度与光照时长。'
  const cjkRes = proposeBundleReorganization(
    side([doc('garden-cn.md', cjkA, 'c1')]),
    side([doc('notes/garden-cn-v2.md', cjkB, 'c2')]),
  )
  assert.equal(cjkRes.candidates.length, 1)
  assert.equal(cjkRes.candidates[0].kind, 'movedAndRenamed')
  assert.equal(cjkRes.candidates[0].contentChanged, true)

  // Synthetic dev bundle: 20 mixed sure events + 2 negative controls + 1 boilerplate header shared across all files
  const header =
    'Community Trail Handbook Release 2026 | Shared editorial guidelines for volunteer trail stewards across the valley district.'
  const vocab =
    'acorn alder ash aspen beech birch cedar cherry chestnut cypress dogwood elder elm fir hazel hemlock hickory holly juniper larch linden maple oak pine poplar redwood rowan spruce sycamore walnut willow yew'.split(
      ' ',
    )
  const para = (seed) =>
    Array.from(
      { length: 4 },
      (_, i) => {
        const a = vocab[(seed * 5 + i * 3) % vocab.length]
        const b = vocab[(seed * 7 + i * 2 + 1) % vocab.length]
        const c = vocab[(Math.floor(seed / 7) + seed * 11 + i) % vocab.length]
        const d = vocab[(Math.floor(seed / 13) + seed * 13 + i * 5) % vocab.length]
        const tag = `${vocab[seed % vocab.length]}${vocab[(seed * 3 + 5) % vocab.length]}`
        return `Segment ${a} ${tag} winds past ${b} hollow near ${c} fork and crosses ${d} ridge into quiet meadow camp.`
      },
    ).join(' ')

  const bDocs = []
  const aDocs = []
  const truth = new Set()
  const keyOf = (group, b, a) => `${group}|${[...b].sort().join(',')}|${[...a].sort().join(',')}`
  const groupOf = (kind) => (kind === 'split' || kind === 'merged' ? kind : 'one')

  // 8 rename/move + edit events
  for (let i = 0; i < 8; i += 1) {
    const text = `${header}\n${para(i * 10 + 1)}`
    const edited = `${header}\n${para(i * 10 + 1).replace('winds', 'curves')}`
    const bp = i % 2 === 0 ? `old/r${i}.md` : `r${i}.md`
    const ap = i % 2 === 0 ? `new/r${i}-v2.md` : `r${i}-updated.md`
    bDocs.push(doc(bp, text, `rb${i}`))
    aDocs.push(doc(ap, edited, `ra${i}`))
    truth.add(keyOf('one', [bp], [ap]))
  }
  // 4 splits (1->2 and 1->3)
  for (let i = 0; i < 4; i += 1) {
    const parts = i % 2 === 0 ? [para(100 + i * 5), para(101 + i * 5)] : [para(100 + i * 5), para(101 + i * 5), para(102 + i * 5)]
    const bp = `s${i}.md`
    bDocs.push(doc(bp, `${header}\n${parts.join('\n')}`, `sb${i}`))
    const aps = parts.map((p, k) => {
      const ap = i === 0 && k === 0 ? bp : `s${i}-p${k}.md`
      aDocs.push(doc(ap, `${header}\n${p}`, `sa${i}-${k}`))
      return ap
    })
    truth.add(keyOf('split', [bp], aps))
  }
  // 4 merges (2->1 and 3->1)
  for (let i = 0; i < 4; i += 1) {
    const parts = i % 2 === 0 ? [para(200 + i * 5), para(201 + i * 5)] : [para(200 + i * 5), para(201 + i * 5), para(202 + i * 5)]
    const ap = `m${i}.md`
    const bps = parts.map((p, k) => {
      const bp = `m${i}-p${k}.md`
      bDocs.push(doc(bp, `${header}\n${p}`, `mb${i}-${k}`))
      return bp
    })
    aDocs.push(doc(ap, `${header}\n${parts.join('\n')}`, `ma${i}`))
    truth.add(keyOf('merged', bps, [ap]))
  }
  // 4 unrelated removals and 4 unrelated additions
  for (let i = 0; i < 4; i += 1) {
    bDocs.push(doc(`gone-${i}.md`, `${header}\n${para(300 + i * 17)}`, `gb${i}`))
    aDocs.push(doc(`fresh-${i}.md`, `${header}\n${para(400 + i * 19)}`, `fa${i}`))
  }

  const bench = proposeBundleReorganization(side(bDocs), side(aDocs))
  const sure = bench.candidates.filter((c) => !c.ambiguous)
  const right = sure.filter((c) => truth.has(keyOf(groupOf(c.kind), c.before, c.after)))
  assert.equal(right.length, sure.length, `precision drop: ${JSON.stringify(sure.filter((c) => !truth.has(keyOf(groupOf(c.kind), c.before, c.after))))}`)
  assert.ok(right.length / truth.size >= 0.95, `recall=${right.length}/${truth.size}`)
})

test('BD-23: split/merge adjudication, form variants, kept full doc + excerpt, and large copy group bound', () => {
  // Split adjudication and tamper detection on `parts`
  const splitProp = proposeBundleReorganization(
    side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}`)]),
    side([doc('spring.md', SECTION_A), doc('summer.md', SECTION_B)]),
  )
  const sp = splitProp.candidates[0]
  assert.equal(adjudicateReorganization(splitProp, [{ candidateId: sp.candidateId, decision: 'accept', decidedBy: 'Sam' }]).accepted.length, 1)
  const badParts = {
    ...splitProp,
    candidates: [{ ...sp, parts: sp.parts.map((p, i) => (i === 0 ? { ...p, share: 0.5 } : p)) }],
  }
  assert.throws(() => adjudicateReorganization(badParts, []), { message: 'invalid adjudication' })

  // Shared after path between split and rename causes conflict when both are accepted
  const renProp = proposeBundleReorganization(
    side([doc('old-spring.md', SECTION_A)]),
    side([doc('spring.md', SECTION_A)]),
  )
  const combined = { complete: true, candidates: [sp, renProp.candidates[0]], unmatched: { before: [], after: [] } }
  assert.throws(
    () =>
      adjudicateReorganization(combined, [
        { candidateId: sp.candidateId, decision: 'accept', decidedBy: 'Sam' },
        { candidateId: renProp.candidates[0].candidateId, decision: 'accept', decidedBy: 'Sam' },
      ]),
    { message: 'conflicting decisions' },
  )

  // Reading notes template for two distinct books -> not matched
  const book = (title, author, year, pages, rating, start, end) =>
    `# Reading Notes\nTitle: ${title}\nAuthor: ${author}\nYear: ${year}\nPages: ${pages}\nRating: ${rating}\nStarted: ${start}\nFinished: ${end}\nThese structured reading notes summarize every chapter completed during the weekly neighborhood book club meeting.`
  assert.deepEqual(
    proposeBundleReorganization(
      side([doc('b1.md', book('The Quiet Harbor', 'Clara Lin', 1998, 240, 4.5, '2026-01-05', '2026-01-19'))]),
      side([doc('b2.md', book('The Copper Bridge', 'Jonas Reid', 2014, 312, 3.8, '2026-02-02', '2026-02-15'))]),
    ).candidates,
    [],
  )

  // Kept full doc with a tiny edit + new excerpt copy is NOT a split
  assert.deepEqual(
    proposeBundleReorganization(
      side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}`)]),
      side([doc('guide.md', `${SECTION_A}\n\n${SECTION_B}\nExtra closing note.`), doc('excerpt.md', SECTION_A)]),
    ).candidates,
    [],
  )

  // 11-word vs 12-word file boundary with matching name stem
  const s11 = 'pack hiking boots rain jacket wool socks lantern map trail compass'
  const s12 = `${s11} whistle`
  assert.equal(
    proposeBundleReorganization(
      side([doc('pack-list.txt', s11, 's11')]),
      side([doc('pack-list-v2.txt', s12, 's12')]),
    ).candidates.length,
    1,
  )

  // Kept copy + renamed & edited duplicate -> ambiguous
  const keptCopy = proposeBundleReorganization(
    side([doc('keep.md', SECTION_A, 'k1'), doc('old.md', SECTION_A, 'k1')]),
    side([doc('keep.md', SECTION_A, 'k1'), doc('new.md', SECTION_A.replace('cedar', 'redwood'), 'k2')]),
  )
  assert.equal(keptCopy.candidates.length, 1)
  assert.equal(keptCopy.candidates[0].ambiguous, true)
  assert.deepEqual(keptCopy.candidates[0].ambiguity.alternatives.before, ['keep.md'])

  // 300 identical copies stay bounded and cap alternatives cleanly
  const many = proposeBundleReorganization(
    side(Array.from({ length: 300 }, (_, i) => doc(`b/f${i}.txt`, 'same', 'K'))),
    side(Array.from({ length: 300 }, (_, i) => doc(`a/f${i}.txt`, 'same', 'K'))),
  )
  assert.equal(many.candidates.length, 300)
  assert.ok(many.candidates.every((c) => c.ambiguous && c.ambiguity.alternatives.before.length <= 200))
})

test('BD-23 regression: thousands of overlapping short files stay within step and memory budgets', () => {
  const n = 3000
  // 1. Distinct content keys, identical 1-word text, similar names: hits stored-pair cap and falls back to step 1 only.
  const exactBefore = doc('exact-a.md', SECTION_A, 'k-exact')
  const exactAfter = doc('exact-b.md', SECTION_A, 'k-exact')
  const sameWordSimilarName = proposeBundleReorganization(
    side([exactBefore, ...Array.from({ length: n }, (_, i) => doc(`note-${i}.txt`, 'ok', `kb-${i}`))]),
    side([exactAfter, ...Array.from({ length: n }, (_, i) => doc(`note-${i}-v2.txt`, 'ok', `ka-${i}`))]),
  )
  assert.deepEqual(
    sameWordSimilarName.candidates.map((c) => [c.before[0], c.after[0]]),
    [['exact-a.md', 'exact-b.md']],
  )
  assert.equal(sameWordSimilarName.unmatched.before.length, n)
  assert.equal(sameWordSimilarName.unmatched.after.length, n)

  // 2. Distinct content keys, identical short text, unrelated names: stem comparison is budgeted and falls back cleanly.
  const sameWordDiffName = proposeBundleReorganization(
    side([exactBefore, ...Array.from({ length: n }, (_, i) => doc(`alpha-item-${i}.txt`, 'ok', `db-${i}`))]),
    side([exactAfter, ...Array.from({ length: n }, (_, i) => doc(`zebra-entry-${i}.txt`, 'ok', `da-${i}`))]),
  )
  assert.deepEqual(
    sameWordDiffName.candidates.map((c) => [c.before[0], c.after[0]]),
    [['exact-a.md', 'exact-b.md']],
  )

  // 3. Same content key (all handled by step 1) + 1 unique short rename: does not waste budget scanning closed copies.
  const step1Closed = proposeBundleReorganization(
    side([
      doc('pack-list.txt', 'pack boots lantern map compass', 'sp-1'),
      ...Array.from({ length: n }, (_, i) => doc(`old/dup-${i}.txt`, 'ok', 'K-SAME')),
    ]),
    side([
      doc('pack-list-v2.txt', 'pack boots lantern map compass water', 'sp-2'),
      ...Array.from({ length: n }, (_, i) => doc(`new/dup-${i}.txt`, 'ok', 'K-SAME')),
    ]),
  )
  assert.equal(step1Closed.candidates.length, n + 1)
  assert.ok(step1Closed.candidates.some((c) => c.before[0] === 'pack-list.txt' && c.after[0] === 'pack-list-v2.txt' && !c.ambiguous))
})
