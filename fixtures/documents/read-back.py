# /// script
# requires-python = "==3.12.*"
# dependencies = ["pypdf==7.4.0", "cryptography==51.0.1", "python-docx==1.2.0", "openpyxl==3.1.5", "msoffcrypto-tool==6.1.2"]
# ///
"""Read files/ with parsers that share no code with this repository and write what they saw to expected.json.

    uv run fixtures/documents/read-back.py            write expected.json
    uv run fixtures/documents/read-back.py --check    fail if expected.json or a file hash no longer matches

test/real-files.test.js compares the adapters with expected.json, so npm test needs none of these packages.
"""
import hashlib, io, json, pathlib, sys
from importlib.metadata import version

HERE = pathlib.Path(__file__).resolve().parent
PASSWORD = 'lantern'


def pdf(data):
    import pypdf
    reader = pypdf.PdfReader(io.BytesIO(data))
    encrypted = reader.is_encrypted
    if encrypted:
        assert reader.decrypt(PASSWORD)
    pages = [{'width': round(float(p.cropbox.width), 2), 'height': round(float(p.cropbox.height), 2), 'rotation': p.rotation % 360,
              'text': p.extract_text()} for p in reader.pages]
    links = [a.get_object()['/A'].get('/URI') for p in reader.pages for a in p.get('/Annots') or [] if '/A' in a.get_object()]
    return {'reader': f'pypdf {pypdf.__version__}', 'encrypted': encrypted, 'pages': pages, 'links': links, 'attachments': sorted(reader.attachments)}


def unlock(data):
    if data[:4] == b'PK\x03\x04':
        return data, False
    import msoffcrypto
    out = io.BytesIO()
    office = msoffcrypto.OfficeFile(io.BytesIO(data))
    office.load_key(password=PASSWORD)
    office.decrypt(out)
    return out.getvalue(), True


def docx(data):
    from docx import Document
    from docx.oxml.ns import qn
    data, encrypted = unlock(data)
    if b'macroEnabled' in data or 'vbaProject' in str(data):
        # python-docx refuses .docm, so change only the declared type in a copy. The text is the same.
        import zipfile
        source, copy = zipfile.ZipFile(io.BytesIO(data)), io.BytesIO()
        with zipfile.ZipFile(copy, 'w') as target:
            for name in source.namelist():
                target.writestr(name, source.read(name).replace(b'application/vnd.ms-word.document.macroEnabled.main+xml', b'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'))
        data = copy.getvalue()
    document = Document(io.BytesIO(data))
    body = [''.join(t.text or '' for t in p.iter(qn('w:t'))) for p in document.element.body.iter(qn('w:p'))]
    headers = [p.text for s in document.sections for part in (s.header, s.footer) if not part.is_linked_to_previous for p in part.paragraphs]
    return {'reader': f'python-docx {version("python-docx")}', 'encrypted': encrypted, 'body': body, 'headersAndFooters': headers}


def xlsx(data):
    import openpyxl
    data, encrypted = unlock(data)
    book = openpyxl.load_workbook(io.BytesIO(data))
    sheets = []
    for sheet in book.worksheets:
        cells = [c for row in sheet.iter_rows() for c in row if c.value is not None]
        sheets.append({'name': sheet.title, 'state': sheet.sheet_state, 'cells': len(cells), 'formulas': sum(c.data_type == 'f' for c in cells),
                       'charts': len(sheet._charts)})
    return {'reader': f'openpyxl {version("openpyxl")}', 'encrypted': encrypted, 'sheets': sheets, 'externalLinks': len(book._external_links)}


provenance = json.loads((HERE / 'provenance.json').read_text())
seen = {}
for path in sorted((HERE / 'files').iterdir()):
    data = path.read_bytes()
    assert hashlib.sha256(data).hexdigest() == provenance[path.name]['sha256'], path.name
    read = pdf if path.suffix == '.pdf' else docx if path.suffix.startswith('.doc') else xlsx
    seen[path.name] = {'sha256': provenance[path.name]['sha256'], **read(data)}
assert set(seen) == set(provenance)
text = json.dumps(seen, indent=2, ensure_ascii=False) + '\n'
target = HERE / 'expected.json'
if '--check' in sys.argv:
    if target.read_text() != text:
        sys.exit('expected.json does not match what the readers see')
else:
    target.write_text(text)
print(f'{len(seen)} files read')
