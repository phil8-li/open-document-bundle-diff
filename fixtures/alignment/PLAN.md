# Bilingual page alignment: evaluation plan

Written before any alignment code existed. The commit that adds this file also adds both corpora. The aligner comes in a later commit.

## Question

Two PDFs hold the same document in two languages. Can page structure, tables and numbers suggest which pages belong together, so that a person has less to search, without adding wrong suggestions?

## Corpora

| | Development (`dev.json`) | Held out (`heldout.json`) |
| --- | --- | --- |
| Made by | `make-dev.py` | `make-heldout.py` |
| Rendered with | typst | reportlab |
| Languages | Chinese and English | Chinese and English, Spanish and English, in both directions |
| Templates | branch report, price list, maintenance steps, event program, letter, sign-in form | calibration certificate, timetable, canteen portions, house rules, expense summary, garden notes, inspection form |
| Seeds | 1000 to 1023 | 910000 to 910035 |

Both are read back from the rendered PDF with pdfplumber, so the text has the breaks and the character variants of a real extraction. A tiny marker in each paragraph and table row says which page it landed on. The markers give the answer key and are removed from the text.

Each document mixes these cases at fixed rates: a page left out of the translation, a page added by the translator, two pages in another order, a page that needs two pages in the other language, the same form page repeated, two different pages with the same numbers, a page without numbers, a page that cannot be read, and a number copied wrongly.

`heldout.json` is frozen by its SHA-256 in `FROZEN.json`. A test checks it. It is not read while the aligner is written or tuned. It is scored once, by `evaluate.mjs --heldout`. If the code changes after that, the report must say so and give both runs.

## Answer key and counts

A pair of pages is right when they share at least one paragraph or table row. For each document:

- **correct**: suggested pairs that are right
- **false**: suggested pairs that are wrong, including the wrong copy of a repeated page
- **abstained**: right pairs that were not suggested

Counts are reported for each kind of right pair: one to one, split (one page to several), moved, repeated, unreadable. An ambiguous group that is listed without a suggestion counts as abstained.

## Baselines

All baselines get the same number reading as the prototype, including localized separators and removed page numbers, so a win can't come from parsing alone.

- **A, position**: page N with page N when both have the same, non-empty list of numbers.
- **B, in order**: each page with the next unused page that has the same, non-empty list of numbers.
- **C, unique numbers**: pages whose non-empty list of numbers occurs exactly once on each side, in any order.

## Rule for keeping the prototype

Keep it in the package only if, on the held-out corpus, it has

1. more correct pairs than each of A, B and C, and
2. no more false pairs than the lowest count among A, B and C.

If either fails, the code moves out of the package into this folder with its numbers. The rule applies to totals. Counts for each kind are reported but don't decide.

## Limits known in advance

One author wrote both corpora and the aligner. The documents are synthetic. A pass shows that the method beats simple rules on this kind of page. It doesn't show how it does on real translations.
