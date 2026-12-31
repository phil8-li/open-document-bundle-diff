# Third-Party Licenses (`fixtures/real-world/`)

All generated files in `fixtures/real-world/files/` are synthetic fixtures created by `fixtures/real-world/generate.py` under this repository's MIT license.

Six files in `fixtures/real-world/files/` are unmodified, vetted public test files from open-source repositories licensed under the **Apache License, Version 2.0**. Every file below was inspected across all raw bytes, ZIP/OOXML parts (`docProps/core.xml`, `docProps/app.xml`, body/sheet XML, binary parts), and PDF `/Info`/XMP/streams to verify zero personal names, zero email addresses, zero employer/client names, and zero local file paths.

## Included Third-Party Files

| Local File | Entry | Upstream Repository | Pinned Commit | Upstream Path | Producer | License |
| --- | --- | --- | --- | --- | --- | --- |
| `files/rw01-msword-sample.docx` | `RW-01` | `apache/poi` | `66a1e95e8f467db58ff934bae0223f661e66ad0d` | `test-data/document/sample.docx` | Microsoft Office Word 12.0000 | Apache-2.0 |
| `files/rw02-libreoffice-errors.docx` | `RW-02` | `apache/poi` | `66a1e95e8f467db58ff934bae0223f661e66ad0d` | `test-data/document/bug69628.docx` | LibreOffice Writer 25.2.1.2 | Apache-2.0 |
| `files/rw08-msexcel-cf.xlsx` | `RW-08` | `apache/poi` | `66a1e95e8f467db58ff934bae0223f661e66ad0d` | `test-data/spreadsheet/WithConditionalFormatting.xlsx` | Microsoft Excel 14.0300 | Apache-2.0 |
| `files/rw08-msexcel-online.xlsx` | `RW-08` | `apache/poi` | `66a1e95e8f467db58ff934bae0223f661e66ad0d` | `test-data/spreadsheet/WidthsAndHeights.xlsx` | Microsoft Excel Online 16.0300 | Apache-2.0 |
| `files/rw09-libreoffice-countifs.xlsx` | `RW-09` | `apache/poi` | `66a1e95e8f467db58ff934bae0223f661e66ad0d` | `test-data/spreadsheet/70005-countifs.xlsx` | LibreOffice Calc 25.2.7.2 | Apache-2.0 |
| `files/rw22-adobe-acroform.pdf` | `RW-22` | `mozilla/pdf.js` | `19bbe88726ceb5ba276be3c360eded7b9f5eb11d` | `test/pdfs/annotation-button-widget.pdf` | Adobe LiveCycle Designer ES 9.0 | Apache-2.0 |

### Upstream URLs

- `https://github.com/apache/poi/blob/66a1e95e8f467db58ff934bae0223f661e66ad0d/test-data/document/sample.docx`
- `https://github.com/apache/poi/blob/66a1e95e8f467db58ff934bae0223f661e66ad0d/test-data/document/bug69628.docx`
- `https://github.com/apache/poi/blob/66a1e95e8f467db58ff934bae0223f661e66ad0d/test-data/spreadsheet/WithConditionalFormatting.xlsx`
- `https://github.com/apache/poi/blob/66a1e95e8f467db58ff934bae0223f661e66ad0d/test-data/spreadsheet/WidthsAndHeights.xlsx`
- `https://github.com/apache/poi/blob/66a1e95e8f467db58ff934bae0223f661e66ad0d/test-data/spreadsheet/70005-countifs.xlsx`
- `https://github.com/mozilla/pdf.js/blob/19bbe88726ceb5ba276be3c360eded7b9f5eb11d/test/pdfs/annotation-button-widget.pdf`

## Embedded Fonts

- `files/rw17-typst-cjk-before.pdf` and `files/rw17-typst-cjk-after.pdf` embed a synthetic CJK/Latin TrueType subset (`CorpusCJK`) built inline by `generate.py` with `fontTools` (MIT, written for this repository).
- `files/rw21-linearized-before.pdf`, `files/rw21-linearized-after.pdf`, `files/rw21-aes128-r4.pdf`, `files/rw22-truncated.pdf`, and `files/rw22-corrupt-flate.pdf` embed subsets of **Libertinus Serif** bundled by Typst, licensed under the **SIL Open Font License 1.1**.

## Apache License, Version 2.0 Attribution

### Apache POI

Copyright The Apache Software Foundation.
Licensed under the Apache License, Version 2.0 (the "License"); you may not use these files except in compliance with the License. You may obtain a copy of the License at:

http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.

### Mozilla PDF.js

Copyright Mozilla Foundation.
Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at:

http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
