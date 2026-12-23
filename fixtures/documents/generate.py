# /// script
# requires-python = "==3.12.*"
# dependencies = [
#   "reportlab==5.1.3", "python-docx==1.2.0", "openpyxl==3.1.5", "XlsxWriter==3.3.6", "pypdf==7.4.0",
#   "pikepdf==10.18.4", "typst==0.15.2", "msoffcrypto-tool==6.1.2", "cryptography==51.0.1", "Pillow==13.0.0",
# ]
# ///
"""Make every file in files/ with a common tool that is independent of this repository, and write provenance.json.

    uv run fixtures/documents/generate.py --node-tools <folder with node_modules>

The folder needs: npm install pdfkit@0.17.1 pdf-lib@1.17.1 docx@9.5.1 exceljs@4.2.1 @expo-google-fonts/noto-sans-sc@0.4.1
Also uses Google Chrome, cupsfilter and textutil from macOS. All text is fictional and written for this repository (MIT).
The tests read the committed files. Nothing here runs in npm test.
"""
import argparse, base64, datetime, hashlib, io, json, pathlib, platform, shutil, subprocess, sys, tempfile
from importlib.metadata import version

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / 'files'
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
PASSWORD = 'lantern'  # A test value, published here on purpose.
FIXED = datetime.datetime(2026, 1, 5, 9, 0, 0)

parser = argparse.ArgumentParser()
parser.add_argument('--node-tools', required=True, type=pathlib.Path)
args = parser.parse_args()
tools = args.node_tools.resolve()
FONT = tools / 'node_modules/@expo-google-fonts/noto-sans-sc/400Regular/NotoSansSC_400Regular.ttf'
records = {}


def record(name, tool, tool_version, command, note, content_license='MIT, written for this repository', fonts=None):
    data = (OUT / name).read_bytes()
    records[name] = {
        'tool': tool, 'version': tool_version, 'command': command, 'shows': note, 'date': datetime.date.today().isoformat(),
        'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'contentLicense': content_license,
        'embeddedFonts': fonts or 'none',
    }


NOTO = 'Noto Sans SC subset, SIL Open Font License 1.1'


# --- PDF ------------------------------------------------------------------

def notice_html(limit):
    font = base64.b64encode(FONT.read_bytes()).decode()
    rows = ''.join(f'<tr><td>{a}</td><td>{b}</td><td>{c}</td></tr>' for a, b, c in [
        ('Reading room 阅览室', 24, 6), ('Map room 地图室', 12, limit), ('Listening booth 试听间', 4, 2)])
    return f'''<!doctype html><meta charset="utf-8"><title>Visitor notice</title><style>
      @font-face {{ font-family: Fixture; src: url(data:font/ttf;base64,{font}) }}
      @page {{ size: A5; margin: 18mm }} body {{ font: 12px/1.5 Fixture }} h2 {{ break-before: page }}
      table {{ border-collapse: collapse }} td {{ border: 1px solid #444; padding: 4px 8px }}</style>
      <h1>Visitor notice 访客须知</h1><p>The library opens at 9:30 on weekdays. 图书馆工作日 9:30 开放。</p>
      <p>Details are at <a href="https://example.com/rooms">example.com/rooms</a>.</p>
      <h2>Room limits 房间人数上限</h2><table>{rows}</table>'''


def chrome(name, html):
    with tempfile.TemporaryDirectory(dir=args.node_tools) as work:
        page = pathlib.Path(work) / 'notice.html'
        page.write_text(html)
        run = subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--no-pdf-header-footer', f'--user-data-dir={work}/profile',
                              f'--print-to-pdf={OUT / name}', page.as_uri()], capture_output=True, text=True, timeout=90)
        # Chrome 160 on macOS can exit with 2 after it has written the file ("Teardown watchdog expired").
        if 'bytes written to file' not in run.stderr:
            sys.exit(run.stderr)


chrome_version = subprocess.check_output([CHROME, '--version'], text=True).strip().split()[-1]
for name, limit, note in [
    ('chrome-notice-1.pdf', 8, 'Two bilingual pages, a table and a web link'),
    ('chrome-notice-1-again.pdf', 8, 'The same HTML printed a second time'),
    ('chrome-notice-2.pdf', 9, 'One number changed in the table on page 2'),
]:
    chrome(name, notice_html(limit))
    record(name, 'Google Chrome (Skia/PDF)', chrome_version, 'chrome --headless=new --print-to-pdf, notice_html() in generate.py', note, fonts=NOTO)


def scan_image(kind):
    from PIL import Image, ImageDraw
    image = Image.new('L', (300, 400), 255)
    draw = ImageDraw.Draw(image)
    draw.rectangle((20, 20, 280, 60), outline=0)
    for i in range(12):
        draw.line((20, 100 + 20 * i, 120 + (i * 53) % 150, 100 + 20 * i), fill=0, width=3)
    data = io.BytesIO()
    image.save(data, kind)
    return data.getvalue()


with tempfile.TemporaryDirectory(dir=args.node_tools) as work:
    png = pathlib.Path(work) / 'scan.png'
    png.write_bytes(scan_image('PNG'))
    quartz = subprocess.run(['cupsfilter', '-i', 'image/png', '-m', 'application/pdf', str(png)], check=True, capture_output=True).stdout
    (OUT / 'quartz-scan.pdf').write_bytes(quartz)
macos = f'macOS {platform.mac_ver()[0]}'
record('quartz-scan.pdf', 'cupsfilter (Quartz PDFContext)', macos, 'cupsfilter -i image/png -m application/pdf', 'One page that is only a picture, like a scan')


def reportlab_rota(name, hours):
    from reportlab import rl_config
    rl_config.invariant = 1
    from reportlab.lib.pagesizes import A5
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas
    pdf = canvas.Canvas(str(OUT / name), pagesize=A5)
    pdf.drawString(50, 540, 'Volunteer rota')
    for i, (who, count) in enumerate([('Front desk', 12), ('Book sorting', hours), ('Story hour', 3)]):
        pdf.drawString(50, 500 - 20 * i, f'{who}: {count} hours')
    pdf.showPage()
    pdf.drawString(50, 540, 'Floor plan')
    pdf.drawImage(ImageReader(io.BytesIO(scan_image('JPEG'))), 50, 200, 150, 200)
    pdf.setPageRotation(90)
    pdf.showPage()
    pdf.save()


for name, hours, note in [('reportlab-rota-1.pdf', 7, 'ASCII85 page streams, which the adapter does not decode, a JPEG picture and a turned page'),
                          ('reportlab-rota-2.pdf', 8, 'One number changed on page 1')]:
    reportlab_rota(name, hours)
    record(name, 'reportlab', version('reportlab'), 'reportlab.pdfgen.canvas, reportlab_rota() in generate.py, invariant=1', note)

import typst
TYPST = '''#set page("a5"); #set text(font: "Libertinus Serif", size: 11pt)
= Loan report
Loans rose to 1,482 in March. #table(columns: 3, [Shelf], [Loans], [Days], [Travel], [312], [14], [Music], [205], [7])
#pagebreak()
= Repairs
Nine books were rebound.'''
(OUT / 'typst-loans.pdf').write_bytes(typst.compile(TYPST.encode(), timestamp=int(FIXED.replace(tzinfo=datetime.timezone.utc).timestamp()), ignore_system_fonts=True))
record('typst-loans.pdf', 'typst', version('typst'), 'typst.compile(TYPST) in generate.py', 'Two pages with a table', fonts='Libertinus Serif subset, SIL Open Font License 1.1')

subprocess.run(['node', str(HERE / 'generate-node.mjs'), str(tools), str(OUT)], check=True)
node_versions = {name: json.loads((tools / f'node_modules/{name}/package.json').read_text())['version'] for name in ['pdfkit', 'pdf-lib', 'docx', 'exceljs']}
record('pdfkit-map.pdf', 'pdfkit', node_versions['pdfkit'], 'generate-node.mjs', 'Three pages with text and lines')
record('pdf-lib-map-edited.pdf', 'pdf-lib', node_versions['pdf-lib'], 'generate-node.mjs', 'pdfkit-map.pdf saved again with object streams, page 2 turned and one page added at the front')

import pikepdf
with pikepdf.open(OUT / 'typst-loans.pdf') as pdf:
    pdf.save(OUT / 'pikepdf-locked.pdf', encryption=pikepdf.Encryption(owner=PASSWORD, user=PASSWORD, R=6), deterministic_id=False)
    pdf.save(OUT / 'pikepdf-linearized.pdf', linearize=True, deterministic_id=True)
with pikepdf.open(OUT / 'pdfkit-map.pdf') as pdf:
    pdf.attachments['notes.txt'] = pikepdf.AttachedFileSpec(pdf, b'opening notes', filename='notes.txt', description='Notes')
    pdf.Root.OpenAction = pikepdf.Dictionary(S=pikepdf.Name.JavaScript, JS=pikepdf.String('app.alert("hello")'))
    pdf.save(OUT / 'pikepdf-active.pdf', deterministic_id=True)
typst_font = 'Libertinus Serif subset, SIL Open Font License 1.1'
record('pikepdf-locked.pdf', 'pikepdf', version('pikepdf'), f'Pdf.save(encryption=R6), password "{PASSWORD}"', 'typst-loans.pdf with AES-256 encryption', fonts=typst_font)
record('pikepdf-linearized.pdf', 'pikepdf', version('pikepdf'), 'Pdf.save(linearize=True)', 'typst-loans.pdf arranged for web viewing, so its page list comes first', fonts=typst_font)
record('pikepdf-active.pdf', 'pikepdf', version('pikepdf'), 'Pdf.attachments, Root.OpenAction', 'pdfkit-map.pdf with an attached file and a script that runs on opening')


# --- Word -----------------------------------------------------------------

LETTER = 'Dear neighbors\nThe book sale is on May 16 at 10:00.\nPrices start at 0.50.\n'
with tempfile.TemporaryDirectory(dir=args.node_tools) as work:
    source = pathlib.Path(work) / 'letter.txt'
    source.write_text(LETTER)
    subprocess.run(['textutil', '-convert', 'docx', str(source), '-output', str(OUT / 'textutil-letter.docx')], check=True)
record('textutil-letter.docx', 'textutil', macos, 'textutil -convert docx letter.txt', 'Three plain paragraphs')


def small_workbook():
    from openpyxl import Workbook
    book = Workbook()
    book.active.append(['Table', 'Seats'])
    book.active.append(['North', 6])
    data = io.BytesIO()
    book.save(data)
    return data.getvalue()


def word(name, seats, macro=False):
    from docx import Document
    from docx.opc.constants import RELATIONSHIP_TYPE as RT
    from docx.opc.packuri import PackURI
    from docx.opc.part import Part
    document = Document()
    document.core_properties.created = document.core_properties.modified = FIXED
    document.sections[0].header.paragraphs[0].text = 'Seating plan'
    document.add_heading('Tables', 1)
    table = document.add_table(rows=2, cols=2)
    for cell, text in zip([c for row in table.rows for c in row.cells], ['Table', 'Seats', 'North', str(seats)]):
        cell.text = text
    document.add_paragraph('Doors open at 18:30.')
    if macro:
        # A placeholder, not a real VBA project: no tool here can write one, and the adapter never opens it.
        document.part.relate_to(Part(PackURI('/word/vbaProject.bin'), 'application/vnd.ms-office.vbaProject', b'placeholder macro bytes', document.part.package),
                                'http://schemas.microsoft.com/office/2006/relationships/vbaProject')
        document.part._content_type = 'application/vnd.ms-word.document.macroEnabled.main+xml'
    else:
        document.part.relate_to(Part(PackURI('/word/embeddings/seats.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', small_workbook(), document.part.package), RT.PACKAGE)
        document.part.relate_to('https://example.com/seating', RT.HYPERLINK, is_external=True)
    document.save(OUT / name)


for name, seats, macro, note in [
    ('python-docx-seating-1.docx', 6, False, 'A header, a table, an embedded workbook and a web link'),
    ('python-docx-seating-2.docx', 8, False, 'One table cell changed'),
    ('python-docx-macro.docm', 6, True, 'A macro part that holds placeholder bytes, not a real macro'),
]:
    word(name, seats, macro)
    record(name, 'python-docx', version('python-docx'), 'word() in generate.py', note)
record('docxjs-minutes.docx', 'docx (npm)', node_versions['docx'], 'generate-node.mjs', 'Tracked insertion and deletion, a footnote and a footer')


# --- Excel ----------------------------------------------------------------

def sheets_openpyxl(name, price):
    from openpyxl import Workbook
    from openpyxl.packaging.relationship import Relationship
    from openpyxl.workbook.external_link.external import ExternalBook, ExternalLink, ExternalSheetNames
    book = Workbook()
    book.properties.created = book.properties.modified = FIXED
    sheet = book.active
    sheet.title = 'Prices'
    for row in [['Item', 'Price'], ['Atlas', price], ['Poster', 4.5], ['Total', '=SUM(B2:B3)'], ['Last year', "='[1]Prices'!B4"]]:
        sheet.append(row)
    link = ExternalLink(externalBook=ExternalBook(sheetNames=ExternalSheetNames(sheetName=['Prices'])))
    link.file_link = Relationship(type='externalLinkPath', Target='last-year.xlsx', TargetMode='External')
    book._external_links.append(link)
    book.create_sheet('Hidden').sheet_state = 'hidden'
    book.save(OUT / name)


for name, price, note in [('openpyxl-prices-1.xlsx', 12, 'Formulas without saved results, a hidden sheet and a link to another workbook'), ('openpyxl-prices-2.xlsx', 13, 'One price changed')]:
    sheets_openpyxl(name, price)
    record(name, 'openpyxl', version('openpyxl'), 'sheets_openpyxl() in generate.py', note)

import xlsxwriter
book = xlsxwriter.Workbook(str(OUT / 'xlsxwriter-visits.xlsm'))
book.set_properties({'created': FIXED})
book.add_vba_project(io.BytesIO(b'placeholder macro bytes'), True)
sheet = book.add_worksheet('Visits')
for i, row in enumerate([['Month', 'Visits'], ['March', 410], ['April', 395]]):
    sheet.write_row(i, 0, row)
sheet.write_formula('B4', '=SUM(B2:B3)', None, 805)
sheet.write_url('A6', 'https://example.com/visits')
chart = book.add_chart({'type': 'column'})
chart.add_series({'values': '=Visits!$B$2:$B$3'})
sheet.insert_chart('D2', chart)
book.close()
record('xlsxwriter-visits.xlsm', 'XlsxWriter', version('XlsxWriter'), 'xlsxwriter in generate.py', 'A chart, a web link and a macro part that holds placeholder bytes')
record('exceljs-stock.xlsx', 'exceljs', node_versions['exceljs'], 'generate-node.mjs', 'Two sheets, rich text and a formula')

import msoffcrypto.format.ooxml
for source, name in [('textutil-letter.docx', 'msoffcrypto-locked.docx'), ('exceljs-stock.xlsx', 'msoffcrypto-locked.xlsx')]:
    data = io.BytesIO()
    msoffcrypto.format.ooxml.OOXMLFile(io.BytesIO((OUT / source).read_bytes())).encrypt(PASSWORD, data)
    (OUT / name).write_bytes(data.getvalue())
    record(name, 'msoffcrypto-tool', version('msoffcrypto-tool'), f'OOXMLFile.encrypt("{PASSWORD}")', f'{source} with a password to open')

(HERE / 'provenance.json').write_text(json.dumps(dict(sorted(records.items())), indent=2, ensure_ascii=False) + '\n')
stray = {p.name for p in OUT.iterdir()} - set(records)
if stray:
    sys.exit(f'files without provenance: {sorted(stray)}')
print(f'{len(records)} files, {sum(r["bytes"] for r in records.values())} bytes')
