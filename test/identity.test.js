import test from 'node:test'
import assert from 'node:assert/strict'
import { adjudicateCandidates, compare, proposeIdentityCandidates } from '../index.js'

const flat = (version, items, extra = {}) => ({ scope: 's', bundle: 'b', version, complete: true, items, ...extra })
const item = (id, label, content) => ({ id, label, content })
const signal = (candidate, name) => candidate.signals.find((s) => s.signal === name)

test('BD-12: one identical file under a new ID is a strong, explained suggestion and changes nothing', () => {
  const before = Object.freeze(flat('1', [item('old', 'Plans/Budget.xlsx', 'k1'), item('keep', 'K', 'k0')]))
  const after = Object.freeze(flat('2', [item('new', 'Archive/Budget 2025.xlsx', 'k1'), item('keep', 'K', 'k0')]))
  const proposal = proposeIdentityCandidates(before, after)
  assert.equal(proposal.candidates.length, 1)
  const [candidate] = proposal.candidates
  assert.equal(candidate.beforeId, 'old')
  assert.equal(candidate.afterId, 'new')
  assert.equal(candidate.strength, 'strong')
  assert.equal(candidate.status, 'proposed')
  assert.deepEqual(candidate.impliedReasons, ['renamed'])
  assert.equal(signal(candidate, 'content').match, true)
  assert.ok(signal(candidate, 'label').similarity > 0.4)
  assert.ok(signal(candidate, 'label').similarity < 1)
  assert.deepEqual(signal(candidate, 'copies'), { signal: 'copies', of: 'content', before: 1, after: 1 })
  assert.deepEqual(compare(before, after).changes.map((c) => c.kind), ['added', 'removed'])
})

test('BD-12: duplicate content is flagged and never paired by itself, including copies already matched by ID', () => {
  const before = flat('1', [item('x1', 'A.pdf', 'same'), item('x2', 'B.pdf', 'same')])
  const after = flat('2', [item('y1', 'A.pdf', 'same'), item('y2', 'B.pdf', 'same')])
  const proposal = proposeIdentityCandidates(before, after)
  assert.equal(proposal.candidates.length, 4)
  assert.ok(proposal.candidates.every((c) => c.ambiguous && c.strength === 'weak'))
  assert.deepEqual(proposal.duplicateGroups, [
    { of: 'content', key: 'same', beforeIds: ['x1', 'x2'], afterIds: ['y1', 'y2'], candidatesOmitted: 0 },
  ])
  const { accepted, unresolved } = adjudicateCandidates(proposal, [])
  assert.deepEqual(accepted, [])
  assert.equal(unresolved.length, 4)

  // One copy kept its ID, so the new item may just be another copy of it.
  const stable = proposeIdentityCandidates(
    flat('1', [item('keep', 'A.pdf', 'same'), item('old', 'B.pdf', 'same')]),
    flat('2', [item('keep', 'A.pdf', 'same'), item('new', 'C.pdf', 'same')]),
  )
  assert.equal(stable.candidates.length, 1)
  assert.equal(stable.candidates[0].ambiguous, true)
})

test('BD-12: an incomplete listing prevents a strong suggestion', () => {
  const proposal = proposeIdentityCandidates(
    flat('1', [item('old', 'A', 'k')]),
    flat('2', [item('new', 'A', 'k')], { complete: false }),
  )
  assert.equal(proposal.candidates[0].strength, 'weak')
  assert.equal(signal(proposal.candidates[0], 'coverage').complete, false)
})

test('BD-12: moves carry partitions, edited files are weak, and local IDs ignore coincidental matches', () => {
  const parts = (version, a, b) => ({
    scope: 's', bundle: 'b', version, complete: true,
    partitions: [{ id: 'a', complete: true, items: a }, { id: 'b', complete: true, items: b }],
  })
  const moved = proposeIdentityCandidates(parts('1', [item('old', 'M.pdf', 'k')], []), parts('2', [], [item('new', 'M.pdf', 'k')]))
  assert.deepEqual(moved.candidates[0].impliedReasons, ['moved'])
  assert.equal(moved.candidates[0].strength, 'strong')

  const edited = proposeIdentityCandidates(flat('1', [item('old', 'M.pdf', 'k1')]), flat('2', [item('new', 'M.pdf', 'k2')]))
  assert.deepEqual(edited.candidates[0].impliedReasons, ['replaced'])
  assert.equal(edited.candidates[0].strength, 'weak')

  // Row numbers used as IDs: "1" means a different file on each side.
  const before = flat('1', [item('1', 'A', 'ka'), item('2', 'B', 'kb')])
  const after = flat('2', [item('1', 'B', 'kb'), item('2', 'A', 'ka')])
  assert.deepEqual(proposeIdentityCandidates(before, after).candidates, [])
  assert.deepEqual(
    proposeIdentityCandidates(before, after, { ids: 'local' }).candidates.map((c) => [c.beforeId, c.afterId]),
    [['1', '2'], ['2', '1']],
  )
})

test('BD-12: only explicit, named, non-conflicting decisions are accepted', () => {
  const proposal = proposeIdentityCandidates(
    flat('1', [item('x1', 'A', 'same'), item('x2', 'B', 'same'), item('u', 'U', 'only')]),
    flat('2', [item('y1', 'A', 'same'), item('y2', 'B', 'same'), item('v', 'V', 'only')]),
  )
  const id = (b, a) => proposal.candidates.find((c) => c.beforeId === b && c.afterId === a).candidateId
  const accept = (candidateId, extra) => ({ candidateId, decision: 'accept', decidedBy: 'Dana', ...extra })
  const result = adjudicateCandidates(proposal, [
    accept(id('x1', 'y1'), { acknowledgeAmbiguity: true }),
    { candidateId: id('u', 'v'), decision: 'reject', decidedBy: 'Dana' },
  ])
  assert.deepEqual(result.accepted, [
    { candidateId: id('x1', 'y1'), beforeId: 'x1', afterId: 'y1', ambiguous: true, decidedBy: 'Dana' },
  ])
  assert.equal(result.rejected.length, 1)
  assert.deepEqual(result.unresolved.map((c) => [c.beforeId, c.afterId, c.ruledOut]).sort(), [
    ['x1', 'y2', true], ['x2', 'y1', true], ['x2', 'y2', false],
  ])

  for (const [decisions, message] of [
    [[accept(id('x1', 'y1'))], 'ambiguous candidate needs acknowledgement'],
    [[accept(id('x1', 'y1'), { acknowledgeAmbiguity: true }), accept(id('x1', 'y2'), { acknowledgeAmbiguity: true })], 'conflicting decisions'],
    [[accept(id('x1', 'y1'), { acknowledgeAmbiguity: true }), accept(id('x2', 'y1'), { acknowledgeAmbiguity: true })], 'conflicting decisions'],
    [[accept(id('u', 'v')), { ...accept(id('u', 'v')), decision: 'reject' }], 'conflicting decisions'],
    [[accept('SECRET')], 'unknown candidate'],
    [[{ candidateId: id('u', 'v'), decision: 'accept' }], 'invalid decision'],
    [[{ ...accept(id('u', 'v')), decision: 'maybe' }], 'invalid decision'],
    [null, 'invalid adjudication'],
  ]) {
    assert.throws(() => adjudicateCandidates(proposal, decisions), { message })
  }
  assert.throws(() => adjudicateCandidates({ candidates: [{ candidateId: 'x' }] }, []), { message: 'invalid adjudication' })
})

test('BD-12 regression: a decision cannot be replayed on another version or on changed evidence', () => {
  const before = flat('1', [item('x', 'Plan.pdf', 'a')])
  const first = proposeIdentityCandidates(before, flat('2', [item('y', 'Other.pdf', 'a')]))
  assert.equal(first.candidates[0].strength, 'strong')
  const decision = { candidateId: first.candidates[0].candidateId, decision: 'accept', decidedBy: 'Dana' }
  assert.equal(adjudicateCandidates(first, [decision]).accepted.length, 1)
  // Decisions still apply to the same proposal built again.
  const again = proposeIdentityCandidates(before, flat('2', [item('y', 'Other.pdf', 'a')]))
  assert.equal(adjudicateCandidates(again, [decision]).accepted.length, 1)

  for (const after of [
    flat('3', [item('y', 'Plan.pdf', 'b')]),
    flat('3', [item('y', 'Other.pdf', 'a')]),
    flat('2', [item('y', 'Renamed.pdf', 'a')]),
    flat('2', [item('y', 'Other.pdf', 'a')], { complete: false }),
    flat('2', [item('y', 'Other.pdf', 'a'), item('z', 'Copy.pdf', 'a')]),
  ]) {
    const later = proposeIdentityCandidates(before, after)
    assert.ok(later.candidates.some((c) => c.beforeId === 'x' && c.afterId === 'y'))
    assert.throws(() => adjudicateCandidates(later, [decision]), { message: 'unknown candidate' })
  }

  // A candidate copied into another proposal, or with its warning removed, is rejected.
  const moved = { ...proposeIdentityCandidates(before, flat('3', [])), candidates: first.candidates }
  assert.throws(() => adjudicateCandidates(moved, [decision]), { message: 'invalid adjudication' })
  const twins = proposeIdentityCandidates(before, flat('2', [item('y', 'P', 'a'), item('z', 'Q', 'a')]))
  const unflagged = { ...twins, candidates: twins.candidates.map((c) => ({ ...c, ambiguous: false })) }
  assert.throws(() => adjudicateCandidates(unflagged, []), { message: 'invalid adjudication' })
})

test('BD-12: output is order independent, and huge duplicate groups are cut with the omission reported', () => {
  const many = (prefix) => Array.from({ length: 50 }, (_, i) => item(`${prefix}${i}`, `L${i}`, 'same'))
  const before = many('b')
  const after = many('a')
  const forward = proposeIdentityCandidates(flat('1', before), flat('2', after))
  const reversed = proposeIdentityCandidates(flat('1', [...before].reverse()), flat('2', [...after].reverse()))
  assert.deepEqual(forward, reversed)
  assert.equal(forward.candidates.length, 100)
  assert.equal(forward.duplicateGroups[0].candidatesOmitted, 2400)
  assert.throws(() => proposeIdentityCandidates(flat('1', []), flat('2', []), { typo: 1 }), { message: 'invalid options' })
  assert.throws(() => proposeIdentityCandidates(flat('1', []), flat('1', [])), { message: 'incompatible manifests' })
})
