# Bilingual page alignment: tried, not kept

This prototype suggests which pages of a document and of its translation belong together. It is not part of the package, because it did not meet the rule set in [PLAN.md](PLAN.md) before the work began.

## Result on the held-out corpus

36 documents, 680 pages, 348 right pairs. Scored once, right after the commit "Tune the page alignment prototype on the development corpus only (BD-15)".

| Method | Correct | False | Not suggested |
| --- | ---: | ---: | ---: |
| Prototype | 203 | **0** | 145 |
| Position, same numbers | 179 | 5 | 169 |
| In order, same numbers | **219** | 6 | 129 |
| Unique numbers | 146 | 0 | 202 |

- Rule 2 holds: no method has fewer false pairs.
- Rule 1 fails: the in-order baseline found 16 more correct pairs.

The in-order baseline wins by guessing. It pairs copies of a form and pages with equal numbers by their order, which is usually right and was wrong 6 times. The prototype refuses to guess there, as the requirement asks. It finds what the baselines can't: 33 of 45 split pairs, and pages without numbers between two known pairs.

By kind of pair (correct / not suggested):

| Kind | Prototype | In order |
| --- | ---: | ---: |
| One to one | 151 / 85 | 176 / 60 |
| Split over several pages | 33 / 12 | 0 / 45 |
| Moved | 19 / 6 | 13 / 12 |
| Repeated form | 0 / 35 | 30 / 5 |
| Unreadable | 0 / 7 | 0 / 7 |

On the development corpus the prototype had 130 correct and 0 false; the in-order baseline had 142 and 7.

## After the held-out run

The pairing rules and thresholds did not change. The file moved here from `src/`, gained suggestions with evidence and decisions, and now ignores the text of a page whose `content` is `null`. It also no longer treats pages as neighbors when a page between them is missing from the list. Neither corpus has such a page or such a gap, and both scores are the same as before. `npm test` runs both again and compares them with `results/`.

## What it does

- `aligner.js`: `proposePageAlignment` lists candidates with their evidence, ambiguous groups without a suggestion, and unmatched pages with a reason. `adjudicatePageAlignment` needs a named person for every pair, and an extra confirmation for an ambiguous one. A decision fails if either page, version or the evidence changed. Pages without an accepted pair stay in `open`.
- `view.mjs`: prints the candidate view, for example `node fixtures/alignment/view.mjs doc-1000`.
- `evaluate.mjs`: scores all four methods.

## Known weaknesses

- One author wrote both corpora and the aligner, and every document is synthetic. Nothing here was tried on a real translation.
- A page split into two equal halves looks like two rival pages, so it gets no suggestion.
- Two pages about different subjects with the same three or more numbers are suggested as a pair when nothing else has those numbers. Only the person's decision stops them.
- Numbers written as words, such as 第三章 for "Chapter 3", are not read.

## If someone tries again

Make a new held-out corpus with new seeds and templates. This one has been seen. A useful next step would be evidence that tells apart two pages with the same numbers, because those are most of the missed pairs.
