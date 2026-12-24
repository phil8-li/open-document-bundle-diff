# Files made by common tools

23 small files that no code in this repository wrote. Tests read them to check the adapters against real output. The package does not include them.

- `files/`: the files. All text is fictional and written for this repository, under its MIT license.
- `provenance.json`: for each file, the tool, its exact version, the command, the date, the SHA-256 and any embedded font.
- `expected.json`: what pypdf, python-docx and openpyxl read in the same bytes. `test/real-files.test.js` compares the adapters with it.
- `generate.py` and `generate-node.mjs`: make the files. The first lines say how to run them.
- `read-back.py`: writes `expected.json`, or checks it with `--check`.

Making a file again changes its hash when the tool writes a date or a random ID, as Chrome, textutil and pikepdf encryption do. Commit all three outputs together.

## Limits

- No file was saved by Microsoft Office or LibreOffice. Neither is installed on the machine that made these.
- The two macro parts hold placeholder bytes, not a real VBA project. The adapters never open that part.
- The password of the locked files is `lantern`. It is a test value.
- Chrome and typst embed subsets of Noto Sans SC and Libertinus Serif, both under the SIL Open Font License 1.1.
