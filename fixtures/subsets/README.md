# PDF files whose font subset changes

Ten small PDF files in five pairs. In the second file of each pair, one name on one page is different, and it brings new characters into the font subset of the whole file. Tests use them to check `fontKeys: 'glyphs'`. The package does not include them.

- `files/`: the pairs, from Google Chrome, Quartz (macOS) and pdfkit. `provenance.json` has the tool, its version, the date and the SHA-256 of each file.
- `make-fonts.py`: makes the two fonts. Every character is a few boxes and a curve from a fixed seed, so nothing comes from an existing typeface. The files and fonts are under this repository's MIT license.
- `generate.mjs` and `quartz.js`: make the files. The first lines say how to run them.

Making a file again changes its hash when the tool writes a date, as Chrome and Quartz do.
