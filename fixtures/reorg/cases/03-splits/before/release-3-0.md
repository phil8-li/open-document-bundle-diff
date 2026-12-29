## Parser Changes

Streaming XML reader now skips optional whitespace tokens without allocating arrays.
Header validation reports the exact line number when an unexpected quote appears.

## Formatter Changes

Markdown tables align numeric columns cleanly to the right by default.
Long section headings are preserved verbatim without forcing line wraps.
