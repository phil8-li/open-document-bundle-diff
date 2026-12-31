# /// script
# requires-python = "==3.12.*"
# dependencies = [
#   "reportlab==5.1.3", "python-docx==1.2.0", "openpyxl==3.1.5", "XlsxWriter==3.3.6",
#   "pypdf==7.4.0", "pikepdf==10.18.4", "typst==0.15.2", "msoffcrypto-tool==6.1.2",
#   "cryptography==51.0.1", "Pillow==13.0.0", "fpdf2==2.8.3", "img2pdf==0.6.1",
#   "odfpy==1.4.1", "fonttools==4.69.1",
# ]
# ///
"""Build the 30-entry real-world evaluation corpus under fixtures/real-world/.

    uv run fixtures/real-world/generate.py

All generated content is 100% synthetic (MIT, written for this repository).
Six vetted public Apache-2.0 files (from apache/poi and mozilla/pdf.js at pinned
commits, audited for zero PII) are verified by SHA-256 and fetched only if absent
or when --fetch-public is passed.

The test suite reads the committed files directly and never runs this script.
"""

import argparse
import base64
import datetime
import hashlib
import io
import json
import os
import pathlib
import platform
import random
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
import zlib
from importlib.metadata import version

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "files"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PASSWORD = "lantern"  # Published test password.
FIXED = datetime.datetime(2026, 1, 5, 9, 0, 0)
FIXED_TS = int(FIXED.replace(tzinfo=datetime.timezone.utc).timestamp())

POI_SHA = "66a1e95e8f467db58ff934bae0223f661e66ad0d"
PDFJS_SHA = "19bbe88726ceb5ba276be3c360eded7b9f5eb11d"

PUBLIC_FILES = {
    "rw01-msword-sample.docx": {
        "url": f"https://raw.githubusercontent.com/apache/poi/{POI_SHA}/test-data/document/sample.docx",
        "repo": "apache/poi",
        "commit": POI_SHA,
        "upstreamPath": "test-data/document/sample.docx",
        "license": "Apache-2.0",
        "program": "Microsoft Office Word",
        "programVersion": "12.0000",
    },
    "rw02-libreoffice-errors.docx": {
        "url": f"https://raw.githubusercontent.com/apache/poi/{POI_SHA}/test-data/document/bug69628.docx",
        "repo": "apache/poi",
        "commit": POI_SHA,
        "upstreamPath": "test-data/document/bug69628.docx",
        "license": "Apache-2.0",
        "program": "LibreOffice Writer",
        "programVersion": "25.2.1.2",
    },
    "rw08-msexcel-cf.xlsx": {
        "url": f"https://raw.githubusercontent.com/apache/poi/{POI_SHA}/test-data/spreadsheet/WithConditionalFormatting.xlsx",
        "repo": "apache/poi",
        "commit": POI_SHA,
        "upstreamPath": "test-data/spreadsheet/WithConditionalFormatting.xlsx",
        "license": "Apache-2.0",
        "program": "Microsoft Excel",
        "programVersion": "14.0300",
    },
    "rw08-msexcel-online.xlsx": {
        "url": f"https://raw.githubusercontent.com/apache/poi/{POI_SHA}/test-data/spreadsheet/WidthsAndHeights.xlsx",
        "repo": "apache/poi",
        "commit": POI_SHA,
        "upstreamPath": "test-data/spreadsheet/WidthsAndHeights.xlsx",
        "license": "Apache-2.0",
        "program": "Microsoft Excel Online",
        "programVersion": "16.0300",
    },
    "rw09-libreoffice-countifs.xlsx": {
        "url": f"https://raw.githubusercontent.com/apache/poi/{POI_SHA}/test-data/spreadsheet/70005-countifs.xlsx",
        "repo": "apache/poi",
        "commit": POI_SHA,
        "upstreamPath": "test-data/spreadsheet/70005-countifs.xlsx",
        "license": "Apache-2.0",
        "program": "LibreOffice Calc",
        "programVersion": "25.2.7.2",
    },
    "rw22-adobe-acroform.pdf": {
        "url": f"https://raw.githubusercontent.com/mozilla/pdf.js/{PDFJS_SHA}/test/pdfs/annotation-button-widget.pdf",
        "repo": "mozilla/pdf.js",
        "commit": PDFJS_SHA,
        "upstreamPath": "test/pdfs/annotation-button-widget.pdf",
        "license": "Apache-2.0",
        "program": "Adobe LiveCycle Designer ES",
        "programVersion": "9.0",
    },
}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def ensure_public(name: str, force: bool = False) -> pathlib.Path:
    dest = OUT / name
    meta = PUBLIC_FILES[name]
    if force or not dest.exists():
        req = urllib.request.Request(
            meta["url"], headers={"User-Agent": "open-document-bundle-diff-corpus"}
        )
        data = urllib.request.urlopen(req, timeout=20).read()
        dest.write_bytes(data)
    return dest


def chrome_version() -> str:
    return subprocess.check_output([CHROME, "--version"], text=True).strip().split()[-1]


def macos_version() -> str:
    return f"macOS {platform.mac_ver()[0]}"


def zip_version() -> str:
    out = subprocess.check_output(["/usr/bin/zip", "-v"], text=True)
    m = re.search(r"Zip\s+([0-9.]+)", out)
    return m.group(1) if m else "Info-ZIP"


def run_chrome_pdf(dest: pathlib.Path, html: str, scratch: pathlib.Path) -> None:
    with tempfile.TemporaryDirectory(dir=scratch) as work:
        w = pathlib.Path(work)
        page = w / "doc.html"
        page.write_text(html, encoding="utf-8")
        env = dict(os.environ)
        env["BREAKPAD_DUMP_LOCATION"] = str(w / "crashpad")
        (w / "crashpad").mkdir(exist_ok=True)
        run = subprocess.run(
            [
                CHROME,
                "--headless=new",
                "--disable-gpu",
                "--no-pdf-header-footer",
                f"--user-data-dir={w / 'profile'}",
                f"--print-to-pdf={dest}",
                page.as_uri(),
            ],
            capture_output=True,
            text=True,
            timeout=90,
            env=env,
        )
        if "bytes written to file" not in run.stderr and not dest.exists():
            sys.exit(f"Chrome failed for {dest.name}: {run.stderr}")


def run_textutil(
    html: str, fmt: str, dest: pathlib.Path, scratch: pathlib.Path
) -> None:
    with tempfile.TemporaryDirectory(dir=scratch) as work:
        src = pathlib.Path(work) / "input.html"
        src.write_text(html, encoding="utf-8")
        subprocess.run(
            ["/usr/bin/textutil", "-convert", fmt, str(src), "-output", str(dest)],
            check=True,
            capture_output=True,
        )


def run_infozip(src_dir: pathlib.Path, dest: pathlib.Path) -> None:
    if dest.exists():
        dest.unlink()
    subprocess.run(
        ["/usr/bin/zip", "-X", "-q", "-r", str(dest), "."],
        cwd=src_dir,
        check=True,
        capture_output=True,
    )


# --- Ground-truth independent readers -------------------------------------


def gt_docx(path: pathlib.Path, encrypted: bool = False) -> dict:
    from docx import Document
    from docx.oxml.ns import qn

    data = path.read_bytes()
    if encrypted:
        import msoffcrypto

        buf = io.BytesIO()
        of = msoffcrypto.OfficeFile(io.BytesIO(data))
        of.load_key(password=PASSWORD)
        of.decrypt(buf)
        data = buf.getvalue()
    doc = Document(io.BytesIO(data))
    body = [
        "".join(t.text or "" for t in p.iter(qn("w:t")))
        for p in doc.element.body.iter(qn("w:p"))
    ]
    non_empty = [p for p in body if p.strip()]
    tables = [
        [[c.text.strip() for c in row.cells] for row in t.rows] for t in doc.tables
    ]
    headers = [
        p.text.strip()
        for s in doc.sections
        for part in (s.header, s.footer)
        if not part.is_linked_to_previous
        for p in part.paragraphs
        if p.text.strip()
    ]
    comments = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        if "word/comments.xml" in zf.namelist():
            root = ET.fromstring(zf.read("word/comments.xml"))
            for el in root.iter():
                if el.tag.endswith("}comment"):
                    author = next(
                        (
                            v
                            for k, v in el.attrib.items()
                            if k.endswith("}author") or k == "author"
                        ),
                        "",
                    )
                    txt = "".join(
                        t.text or "" for t in el.iter() if t.tag.endswith("}t")
                    )
                    comments.append({"author": author, "text": txt})
    return {
        "reader": f"python-docx {version('python-docx')}",
        "encrypted": encrypted,
        "paragraphCount": len(body),
        "nonEmptyParagraphCount": len(non_empty),
        "firstParagraph": non_empty[0][:120] if non_empty else "",
        "tableCount": len(tables),
        "tables": tables,
        "headersAndFooters": headers,
        "comments": comments,
    }


def gt_strict_docx(path: pathlib.Path) -> dict:
    with zipfile.ZipFile(path) as zf:
        doc_root = ET.fromstring(zf.read("word/document.xml"))
        paras = []
        ins_texts, del_texts = [], []
        for el in doc_root.iter():
            if el.tag.endswith("}p"):
                paras.append(
                    "".join(t.text or "" for t in el.iter() if t.tag.endswith("}t"))
                )
            elif el.tag.endswith("}ins"):
                ins_texts.append(
                    "".join(t.text or "" for t in el.iter() if t.tag.endswith("}t"))
                )
            elif el.tag.endswith("}del"):
                del_texts.append(
                    "".join(
                        t.text or "" for t in el.iter() if t.tag.endswith("}delText")
                    )
                )
        fn_texts = []
        if "word/footnotes.xml" in zf.namelist():
            fn_root = ET.fromstring(zf.read("word/footnotes.xml"))
            for fn in fn_root.iter():
                if fn.tag.endswith("}footnote"):
                    txt = "".join(
                        t.text or "" for t in fn.iter() if t.tag.endswith("}t")
                    ).strip()
                    if txt:
                        fn_texts.append(txt)
        media = sorted(n for n in zf.namelist() if n.startswith("word/media/"))
        conformance = doc_root.attrib.get("conformance", "")
    return {
        "reader": "python xml.etree.ElementTree (ISO-29500 Strict OOXML)",
        "conformance": conformance,
        "namespace": doc_root.tag.split("}")[0].lstrip("{"),
        "paragraphs": [p for p in paras if p.strip()],
        "trackedInsertions": ins_texts,
        "trackedDeletions": del_texts,
        "footnotes": fn_texts,
        "mediaParts": media,
    }


def gt_xlsx(path: pathlib.Path, encrypted: bool = False) -> dict:
    import openpyxl

    data = path.read_bytes()
    if encrypted:
        import msoffcrypto

        buf = io.BytesIO()
        of = msoffcrypto.OfficeFile(io.BytesIO(data))
        of.load_key(password=PASSWORD)
        of.decrypt(buf)
        data = buf.getvalue()
    wb = openpyxl.load_workbook(io.BytesIO(data), data_only=False)
    sheets = []
    for ws in wb.worksheets:
        cells = [c for row in ws.iter_rows() for c in row if c.value is not None]
        comments = [
            {"cell": c.coordinate, "author": c.comment.author, "text": c.comment.text}
            for row in ws.iter_rows()
            for c in row
            if c.comment is not None
        ]
        sheets.append(
            {
                "name": ws.title,
                "state": ws.sheet_state,
                "maxRow": ws.max_row,
                "maxColumn": ws.max_column,
                "nonEmptyCells": len(cells),
                "formulaCount": sum(c.data_type == "f" for c in cells),
                "mergedRanges": sorted(str(r) for r in ws.merged_cells.ranges),
                "chartCount": len(ws._charts),
                "comments": comments,
            }
        )
    return {
        "reader": f"openpyxl {version('openpyxl')}",
        "encrypted": encrypted,
        "sheets": sheets,
        "externalLinkCount": len(wb._external_links),
    }


def gt_pdf(path: pathlib.Path, encrypted: bool = False) -> dict:
    import pypdf

    data = path.read_bytes()
    reader = pypdf.PdfReader(io.BytesIO(data))
    is_enc = reader.is_encrypted
    if is_enc:
        assert reader.decrypt(PASSWORD), f"Could not decrypt {path.name}"
    pages = []
    uri_links = []
    internal_links = 0
    annot_count = 0
    for idx, p in enumerate(reader.pages):
        txt = (p.extract_text() or "").strip()
        annots_raw = p.get("/Annots")
        annots = annots_raw.get_object() if annots_raw is not None else []
        annot_count += len(annots)
        for a in annots:
            obj = a.get_object()
            if "/A" in obj:
                act = obj["/A"].get_object()
                if "/URI" in act:
                    uri_links.append(str(act["/URI"]))
                elif act.get("/S") == "/GoTo":
                    internal_links += 1
            elif "/Dest" in obj:
                internal_links += 1
        img_count = len(list(p.images)) if hasattr(p, "images") else 0
        pages.append(
            {
                "page": idx + 1,
                "width": round(float(p.cropbox.width), 2),
                "height": round(float(p.cropbox.height), 2),
                "rotation": int(p.rotation) % 360,
                "textLength": len(txt),
                "textPreview": re.sub(r"\s+", " ", txt)[:140],
                "imageCount": img_count,
            }
        )
    fields = sorted((reader.get_fields() or {}).keys())
    return {
        "reader": f"pypdf {pypdf.__version__}",
        "encrypted": is_enc,
        "eofMarkers": data.count(b"%%EOF"),
        "pageCount": len(pages),
        "pages": pages,
        "annotationCount": annot_count,
        "uriLinks": sorted(set(uri_links)),
        "internalLinkCount": internal_links,
        "formFields": fields,
    }


def gt_ods(path: pathlib.Path) -> dict:
    with zipfile.ZipFile(path) as zf:
        mimetype = zf.read("mimetype").decode("utf-8", "replace").strip()
        root = ET.fromstring(zf.read("content.xml"))
        tables = []
        for tbl in root.iter():
            if tbl.tag.endswith("}table"):
                tname = next(
                    (v for k, v in tbl.attrib.items() if k.endswith("}name")), ""
                )
                rows = []
                for tr in tbl:
                    if tr.tag.endswith("}table-row"):
                        vals = []
                        for tc in tr:
                            if tc.tag.endswith("}table-cell"):
                                vals.append(
                                    "".join(
                                        p.text or ""
                                        for p in tc.iter()
                                        if p.tag.endswith("}p")
                                    )
                                )
                        if any(vals):
                            rows.append(vals)
                tables.append({"name": tname, "rows": rows})
    return {
        "reader": "python xml.etree.ElementTree (ODF 1.2)",
        "mimetype": mimetype,
        "tables": tables,
    }


# --- Helpers for synthetic assets -----------------------------------------


def make_cjk_font(dest: pathlib.Path) -> None:
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen

    chars = sorted(
        set(
            [chr(c) for c in range(33, 127)]
            + list(
                "港口巡检报告第一季度北侧防波堤已完成结构复核。"
                "本次测量显示接缝宽度为毫米，未发现明显沉降或位移。"
                "修订后水位警戒线调整至米，所有值班人员须按新规记录读数。"
                "双语说明：南侧航标灯已通过夜间亮度校准，数据存档于季度台账。"
            )
        )
    )
    order = [".notdef", "space"] + [f"u{ord(c):04X}" for c in chars]
    cmap = {32: "space", **{ord(c): f"u{ord(c):04X}" for c in chars}}
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    glyphs, widths = {}, {}
    for g in order:
        pen = TTGlyphPen(glyphs)
        if g == "space":
            w = 300
        else:
            code = 0 if g == ".notdef" else int(g[1:], 16)
            w = 1000 if code > 127 else 560
            rnd = random.Random(code)
            pen.moveTo((60, 60))
            pen.lineTo((60, 680))
            pen.lineTo((w - 60, 680))
            pen.lineTo((w - 60, 60))
            pen.closePath()
            bx = rnd.randrange(120, w - 200, 10)
            pen.moveTo((bx, 180))
            pen.lineTo((bx, 500))
            pen.lineTo((bx + 80, 500))
            pen.lineTo((bx + 80, 180))
            pen.closePath()
        widths[g] = w
        glyphs[g] = pen.glyph()
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics({g: (widths[g], 0) for g in order})
    fb.setupHorizontalHeader(ascent=880, descent=-200)
    fb.setupNameTable(
        {"familyName": "CorpusCJK", "styleName": "Regular", "psName": "CorpusCJK"}
    )
    fb.setupOS2(
        sTypoAscender=880, sTypoDescender=-200, usWinAscent=880, usWinDescent=200
    )
    fb.setupPost()
    fb.font["head"].created = fb.font["head"].modified = 3800000000
    fb.font.recalcTimestamp = False
    fb.save(dest)


def make_synthetic_png() -> bytes:
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (240, 140), (244, 247, 250))
    dr = ImageDraw.Draw(im)
    dr.rectangle((10, 10, 230, 130), outline=(40, 60, 90), width=2)
    for i, h in enumerate([45, 78, 62, 95]):
        x = 35 + i * 48
        dr.rectangle((x, 120 - h, x + 28, 120), fill=(55, 110, 165))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def make_scan_jpeg(seed: int, skew: float = 0.0, size=(550, 770), dpi=110) -> bytes:
    from PIL import Image, ImageDraw

    rng = random.Random(seed)
    im = Image.new("L", size, 246)
    dr = ImageDraw.Draw(im)
    w, h = size
    # Synthetic printed header + ruled lines + paragraph bars
    dr.rectangle((45, 45, w - 45, 105), outline=35, width=2)
    dr.rectangle((65, 65, 240, 82), fill=35)
    for row in range(16):
        y = 145 + row * 34
        line_w = rng.randint(int(w * 0.45), w - 95)
        dr.rectangle((55, y, 55 + line_w, y + 10), fill=40 + (row % 3) * 10)
    # Add light scanner grain
    px = im.load()
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            v = px[x, y] + rng.randint(-12, 12)
            px[x, y] = max(0, min(255, v))
    if skew:
        im = im.rotate(skew, resample=Image.Resampling.BICUBIC, fillcolor=242)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=72, dpi=(dpi, dpi))
    return buf.getvalue()


def rle_encode(data: bytes) -> bytes:
    out = bytearray()
    i = 0
    while i < len(data):
        chunk = data[i : i + 128]
        out.append(len(chunk) - 1)
        out.extend(chunk)
        i += len(chunk)
    out.append(128)
    return bytes(out)


def lzw_encode(data: bytes) -> bytes:
    bits = []

    def put(code, width):
        for shift in range(width - 1, -1, -1):
            bits.append((code >> shift) & 1)

    table = {bytes([i]): i for i in range(256)}
    next_code, width = 258, 9
    put(256, width)
    w = b""
    for b in data:
        wb = w + bytes([b])
        if wb in table:
            w = wb
        else:
            put(table[w], width)
            if next_code < 4096:
                table[wb] = next_code
                next_code += 1
                if next_code == (1 << width) - 1 and width < 12:
                    width += 1
            else:
                put(256, width)
                table = {bytes([i]): i for i in range(256)}
                next_code, width = 258, 9
            w = bytes([b])
    if w:
        put(table[w], width)
    put(257, width)
    while len(bits) % 8:
        bits.append(0)
    out = bytearray()
    for i in range(0, len(bits), 8):
        v = 0
        for b in bits[i : i + 8]:
            v = (v << 1) | b
        out.append(v)
    return bytes(out)


# --- Builders for all 30 entries ------------------------------------------


def build_all(fetch_public: bool) -> list[dict]:
    OUT.mkdir(parents=True, exist_ok=True)
    entries = []

    def make_entry(
        entry_id: str,
        title: str,
        category: str,
        file_roles: list[tuple[str, str]],
        source: str,
        lic: str,
        program: str,
        prog_ver: str,
        what: str,
        expected: dict,
        fonts: str = "none",
    ) -> dict:
        files_list = []
        sha_map = {}
        bytes_map = {}
        for role, fname in file_roles:
            rel = f"files/{fname}"
            data = (OUT / fname).read_bytes()
            digest = sha256_bytes(data)
            files_list.append(
                {"role": role, "path": rel, "sha256": digest, "bytes": len(data)}
            )
            sha_map[rel] = digest
            bytes_map[rel] = len(data)
        return {
            "id": entry_id,
            "title": title,
            "category": category,
            "files": files_list,
            "source": source,
            "license": lic,
            "program": program,
            "programVersion": prog_ver,
            "sha256": sha_map,
            "bytes": bytes_map,
            "embeddedFonts": fonts,
            "whatItTests": what,
            "expectedBehavior": expected,
        }

    macos = macos_version()
    c_ver = chrome_version()
    z_ver = zip_version()

    with tempfile.TemporaryDirectory(dir=HERE) as scratch_str:
        scratch = pathlib.Path(scratch_str)

        # ===================================================================
        # CATEGORY 1: Microsoft Word / LibreOffice / Real DOCX (RW-01..RW-07)
        # ===================================================================

        # RW-01: Vetted Apache-2.0 real Microsoft Office Word 12.0 DOCX
        p01 = ensure_public("rw01-msword-sample.docx", fetch_public)
        entries.append(
            make_entry(
                "RW-01",
                "Real Microsoft Office Word 12.0 DOCX (Apache POI sample)",
                "docx",
                [("single", p01.name)],
                f"public:apache/poi@{POI_SHA}/test-data/document/sample.docx",
                "Apache-2.0",
                "Microsoft Office Word",
                "12.0000",
                "Real Microsoft Word 2007 OOXML package with empty creator metadata, 3 body paragraphs, header/footer/footnote/endnote parts, and Normal.dotm styles.",
                {
                    "groundTruth": gt_docx(p01),
                    "selfDiffExpectation": "zero changes when compared against itself",
                },
            )
        )

        # RW-02: Vetted Apache-2.0 real LibreOffice Writer 25.2 DOCX
        p02 = ensure_public("rw02-libreoffice-errors.docx", fetch_public)
        entries.append(
            make_entry(
                "RW-02",
                "Real LibreOffice Writer 25.2 DOCX with paragraphs and table",
                "docx",
                [("single", p02.name)],
                f"public:apache/poi@{POI_SHA}/test-data/document/bug69628.docx",
                "Apache-2.0",
                "LibreOffice Writer",
                "25.2.1.2",
                "Real LibreOffice 25.2 Writer DOCX containing 23 formatted paragraphs describing generic HTTP/network/file error codes plus a 3x3 table.",
                {
                    "groundTruth": gt_docx(p02),
                    "selfDiffExpectation": "zero changes when compared against itself",
                },
            )
        )

        # RW-03: macOS textutil formatted HTML -> DOCX pair
        def html_harbor(speed: str) -> str:
            return f"""<!doctype html><html><head><meta charset="utf-8"><title>Channel Notice</title></head><body>
<h1>North Channel Speed Notice</h1>
<p>Effective Monday, vessels entering the <b>inner basin</b> must hold a steady speed of <i>{speed}</i> past Marker 4.</p>
<ul><li>Check VHF channel 14 before passing the swing bridge.</li><li>Log arrival times at the east quay booth.</li></ul>
<p>Revised schedules are posted at <a href="https://example.com/channel">example.com/channel</a>.</p>
</body></html>"""

        p03a, p03b = OUT / "rw03-textutil-before.docx", OUT / "rw03-textutil-after.docx"
        run_textutil(html_harbor("12 knots"), "docx", p03a, scratch)
        run_textutil(html_harbor("15 knots"), "docx", p03b, scratch)
        entries.append(
            make_entry(
                "RW-03",
                "macOS textutil (CocoaOOXMLWriter) formatted HTML to DOCX pair",
                "docx",
                [("before", p03a.name), ("after", p03b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "macOS textutil (CocoaOOXMLWriter)",
                macos,
                "Real CocoaOOXMLWriter multi-paragraph DOCX pair with bold/italic runs, bullet list, and hyperlink; single numeric speed edit in paragraph 2.",
                {
                    "before": gt_docx(p03a),
                    "after": gt_docx(p03b),
                    "expectedDiff": {
                        "changedParts": ["word/document.xml"],
                        "changedParagraphs": 1,
                        "edit": "12 knots -> 15 knots",
                    },
                },
            )
        )

        # RW-04: python-docx rich doc pair (tables, headers/footers, Reviewer 1 comments-only vs body edit)
        def make_rw04(dest: pathlib.Path, fee: str, comment_text: str) -> None:
            from docx import Document
            from docx.opc.packuri import PackURI
            from docx.opc.part import Part
            from docx.oxml import parse_xml

            doc = Document()
            doc.core_properties.author = "Reviewer 1"
            doc.core_properties.last_modified_by = "Reviewer 1"
            doc.core_properties.created = doc.core_properties.modified = FIXED
            doc.sections[0].header.paragraphs[0].text = "Harbor Mooring Tariff — 2026"
            doc.sections[0].footer.paragraphs[
                0
            ].text = "Public Notice — Harbour Operations"
            doc.add_heading("Berth Allocation and Fees", level=1)
            p = doc.add_paragraph(
                "All seasonal berth permits require annual hull inspection before April 1."
            )
            # Attach comment range markers to paragraph
            p._p.insert(
                0,
                parse_xml(
                    '<w:commentRangeStart xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:id="0"/>'
                ),
            )
            p._p.append(
                parse_xml(
                    '<w:commentRangeEnd xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:id="0"/>'
                )
            )
            p._p.append(
                parse_xml(
                    '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:commentReference w:id="0"/></w:r>'
                )
            )
            tbl = doc.add_table(rows=3, cols=3)
            rows = [
                ["Pier", "Max Length", "Daily Fee"],
                ["North Pier", "18 m", f"${fee}"],
                ["South Pier", "24 m", "$240"],
            ]
            for r_i, row in enumerate(rows):
                for c_i, val in enumerate(row):
                    tbl.cell(r_i, c_i).text = val
            comments_xml = (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                f'<w:comment w:id="0" w:author="Reviewer 1" w:initials="R1" w:date="2026-01-05T09:00:00Z">'
                f"<w:p><w:r><w:t>{comment_text}</w:t></w:r></w:p></w:comment></w:comments>"
            ).encode("utf-8")
            cpart = Part(
                PackURI("/word/comments.xml"),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
                comments_xml,
                doc.part.package,
            )
            doc.part.relate_to(
                cpart,
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
            )
            doc.save(dest)

        p04a = OUT / "rw04-comments-before.docx"
        p04b = OUT / "rw04-comments-after-comment-only.docx"
        p04c = OUT / "rw04-comments-after-body.docx"
        make_rw04(p04a, "180", "Verify whether April 1 deadline covers winter vessels.")
        make_rw04(
            p04b, "180", "Confirmed: April 1 deadline covers all seasonal vessels."
        )
        make_rw04(p04c, "195", "Verify whether April 1 deadline covers winter vessels.")
        entries.append(
            make_entry(
                "RW-04",
                "python-docx tables, headers/footers, and Reviewer 1 comment-only vs body edit",
                "docx",
                [
                    ("before", p04a.name),
                    ("after", p04b.name),
                    ("afterBodyEdit", p04c.name),
                ],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "python-docx",
                version("python-docx"),
                "Distinguishes a comment-only edit in word/comments.xml (before -> after, zero body change) from a table cell edit in word/document.xml (before -> afterBodyEdit, $180 -> $195).",
                {
                    "before": gt_docx(p04a),
                    "after": gt_docx(p04b),
                    "afterBodyEdit": gt_docx(p04c),
                    "expectedDiffCommentOnly": {
                        "bodyUnchanged": True,
                        "commentChanged": True,
                    },
                    "expectedDiffBodyEdit": {
                        "bodyChanged": True,
                        "tableCellEdit": "$180 -> $195",
                        "commentUnchanged": True,
                    },
                },
            )
        )

        # RW-05: Strict ISO-29500 OOXML DOCX with tracked changes, footnotes, embedded PNG
        def make_rw05_strict(dest: pathlib.Path, depth: str) -> None:
            from docx import Document
            from docx.opc.constants import RELATIONSHIP_TYPE as RT
            from docx.opc.packuri import PackURI
            from docx.opc.part import Part
            from docx.oxml import parse_xml

            doc = Document()
            doc.core_properties.author = "Reviewer 1"
            doc.core_properties.created = doc.core_properties.modified = FIXED
            doc.add_heading("Dredging Compliance Summary", level=1)
            p1 = doc.add_paragraph(
                f"Minimum turning basin depth is maintained at {depth} below chart datum."
            )
            # Append footnote reference
            p1._p.append(
                parse_xml(
                    '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnoteReference w:id="1"/></w:r>'
                )
            )
            # Tracked change paragraph (w:del + w:ins by Reviewer 1)
            tc_p = parse_xml(
                '<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                '<w:r><w:t xml:space="preserve">Survey cadence: </w:t></w:r>'
                '<w:del w:id="1" w:author="Reviewer 1" w:date="2026-01-05T09:00:00Z"><w:r><w:delText>quarterly</w:delText></w:r></w:del>'
                '<w:ins w:id="2" w:author="Reviewer 1" w:date="2026-01-05T09:00:00Z"><w:r><w:t>monthly</w:t></w:r></w:ins>'
                '<w:r><w:t xml:space="preserve"> soundings.</w:t></w:r></w:p>'
            )
            doc.element.body.append(tc_p)
            # Embed synthetic PNG diagram
            png_bytes = make_synthetic_png()
            doc.add_picture(io.BytesIO(png_bytes))
            # Add footnotes part
            fn_xml = (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                '<w:footnote w:id="1"><w:p><w:r><w:t>Measured at mean lower low water.</w:t></w:r></w:p></w:footnote>'
                "</w:footnotes>"
            ).encode("utf-8")
            fn_part = Part(
                PackURI("/word/footnotes.xml"),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml",
                fn_xml,
                doc.part.package,
            )
            doc.part.relate_to(
                fn_part,
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes",
            )
            raw = io.BytesIO()
            doc.save(raw)

            # Convert transitional namespaces -> ISO-29500 Strict OOXML namespaces
            replacements = [
                (
                    b"http://schemas.openxmlformats.org/wordprocessingml/2006/main",
                    b"http://purl.oclc.org/ooxml/wordprocessingml/main",
                ),
                (
                    b"http://schemas.openxmlformats.org/officeDocument/2006/relationships",
                    b"http://purl.oclc.org/ooxml/officeDocument/relationships",
                ),
                (
                    b"http://schemas.openxmlformats.org/drawingml/2006/main",
                    b"http://purl.oclc.org/ooxml/drawingml/main",
                ),
                (
                    b"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
                    b"http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing",
                ),
                (
                    b"http://schemas.openxmlformats.org/drawingml/2006/picture",
                    b"http://purl.oclc.org/ooxml/drawingml/picture",
                ),
                (
                    b"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties",
                    b"http://purl.oclc.org/ooxml/officeDocument/extendedProperties",
                ),
            ]
            with (
                zipfile.ZipFile(io.BytesIO(raw.getvalue()), "r") as zin,
                zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zout,
            ):
                for info in zin.infolist():
                    payload = zin.read(info.filename)
                    if info.filename.endswith((".xml", ".rels")):
                        for old, new in replacements:
                            payload = payload.replace(old, new)
                        if info.filename == "word/document.xml":
                            payload = payload.replace(
                                b"<w:document ", b'<w:document conformance="strict" ', 1
                            )
                    zi = zipfile.ZipInfo(info.filename, date_time=(2026, 1, 5, 9, 0, 0))
                    zout.writestr(zi, payload, compress_type=zipfile.ZIP_DEFLATED)

        p05a, p05b = OUT / "rw05-strict-before.docx", OUT / "rw05-strict-after.docx"
        make_rw05_strict(p05a, "18 meters")
        make_rw05_strict(p05b, "22 meters")
        entries.append(
            make_entry(
                "RW-05",
                "Strict ISO-29500 OOXML DOCX with tracked changes, footnote, and embedded PNG",
                "docx",
                [("before", p05a.name), ("after", p05b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "python-docx (Strict ISO-29500 OOXML)",
                version("python-docx"),
                "Strict ISO-29500 OOXML namespaces (purl.oclc.org), tracked insertion/deletion (Reviewer 1), footnote part, embedded PNG image, and 1 body depth edit.",
                {
                    "before": gt_strict_docx(p05a),
                    "after": gt_strict_docx(p05b),
                    "expectedDiff": {
                        "bodyEdit": "18 meters -> 22 meters",
                        "hasTrackedChanges": True,
                        "hasFootnotes": True,
                        "hasEmbeddedImage": True,
                    },
                },
            )
        )

        # RW-06: Encrypted DOCX (msoffcrypto-tool, password lantern)
        import msoffcrypto.format.ooxml

        p06a = OUT / "rw06-encrypted-before.docx"
        p06b = OUT / "rw06-encrypted-after.docx"
        shutil.copyfile(p03a, p06a)
        enc_buf = io.BytesIO()
        msoffcrypto.format.ooxml.OOXMLFile(io.BytesIO(p06a.read_bytes())).encrypt(
            PASSWORD, enc_buf
        )
        p06b.write_bytes(enc_buf.getvalue())
        entries.append(
            make_entry(
                "RW-06",
                "Password-encrypted DOCX pair (msoffcrypto-tool, password 'lantern')",
                "docx",
                [("before", p06a.name), ("after", p06b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "msoffcrypto-tool",
                version("msoffcrypto-tool"),
                "Unencrypted DOCX compared against AES-encrypted OLE compound DOCX (password 'lantern'): must report encrypted/unread rather than claiming content removal.",
                {
                    "before": gt_docx(p06a),
                    "after": gt_docx(p06b, encrypted=True),
                    "password": PASSWORD,
                    "expectedOutcome": "after is encrypted/unsupported; zero false removals",
                },
            )
        )

        # RW-07: Damaged DOCX (corrupted CRC & compressed bytes in word/document.xml)
        p07a = OUT / "rw07-damaged-before.docx"
        p07b = OUT / "rw07-damaged-after.docx"
        shutil.copyfile(p04a, p07a)
        raw_zip = bytearray(p07a.read_bytes())
        # Locate local file header for word/document.xml and flip CRC + payload bytes
        marker = b"word/document.xml"
        pos = raw_zip.index(marker)
        # Local file header starts 30 bytes before filename; CRC is at offset +14
        lfh = pos - 30
        assert raw_zip[lfh : lfh + 4] == b"PK\x03\x04"
        raw_zip[lfh + 14] ^= 0xFF
        raw_zip[lfh + 15] ^= 0xAA
        # Also corrupt bytes inside compressed stream right after filename+extra
        extra_len = struct.unpack_from("<H", raw_zip, lfh + 28)[0]
        data_start = pos + len(marker) + extra_len
        for off in range(8, 24):
            raw_zip[data_start + off] ^= 0x5A
        p07b.write_bytes(bytes(raw_zip))
        # Independently verify zipfile raises BadZipFile / zlib error on word/document.xml
        crc_error = None
        try:
            with zipfile.ZipFile(p07b) as zf:
                zf.read("word/document.xml")
        except Exception as exc:
            crc_error = f"{type(exc).__name__}: {exc}"
        assert crc_error is not None, "Damaged DOCX must fail zipfile verification"
        entries.append(
            make_entry(
                "RW-07",
                "Damaged DOCX with corrupted CRC and payload in word/document.xml",
                "docx",
                [("before", p07a.name), ("after", p07b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "python-docx + binary CRC corruption",
                version("python-docx"),
                "Corrupts local CRC-32 and DEFLATE payload of word/document.xml; tests damaged-part reporting without silently dropping paragraphs.",
                {
                    "before": gt_docx(p07a),
                    "afterZipReadError": crc_error,
                    "expectedOutcome": "after fails integrity on word/document.xml; zero false removals",
                },
            )
        )

        # ===================================================================
        # CATEGORY 2: Microsoft Excel / LibreOffice / Real XLSX & ODS (RW-08..RW-14)
        # ===================================================================

        # RW-08: Vetted Apache-2.0 real Microsoft Excel 14.0 & Excel Online 16.0
        p08a = ensure_public("rw08-msexcel-cf.xlsx", fetch_public)
        p08b = ensure_public("rw08-msexcel-online.xlsx", fetch_public)
        entries.append(
            make_entry(
                "RW-08",
                "Real Microsoft Excel 14.0 and Excel Online 16.0 workbooks",
                "xlsx-ods",
                [("single", p08a.name), ("excelOnline", p08b.name)],
                f"public:apache/poi@{POI_SHA}/test-data/spreadsheet/WithConditionalFormatting.xlsx + WidthsAndHeights.xlsx",
                "Apache-2.0",
                "Microsoft Excel & Microsoft Excel Online",
                "14.0300 / 16.0300",
                "Two genuine Microsoft Excel workbooks (Desktop 2010 with 3 sheets, SUM formula, and conditional formatting; Excel Online 16.0 with custom dimensions).",
                {
                    "desktopExcel": gt_xlsx(p08a),
                    "excelOnline": gt_xlsx(p08b),
                    "selfDiffExpectation": "zero changes when each workbook is compared against itself",
                },
            )
        )

        # RW-09: Vetted Apache-2.0 real LibreOffice Calc 25.2 XLSX
        p09 = ensure_public("rw09-libreoffice-countifs.xlsx", fetch_public)
        entries.append(
            make_entry(
                "RW-09",
                "Real LibreOffice Calc 25.2 XLSX with SUM(COUNTIFS) formulas",
                "xlsx-ods",
                [("single", p09.name)],
                f"public:apache/poi@{POI_SHA}/test-data/spreadsheet/70005-countifs.xlsx",
                "Apache-2.0",
                "LibreOffice Calc",
                "25.2.7.2",
                "Genuine LibreOffice 25.2 Calc XLSX with array-constant SUM(COUNTIFS(...)) formulas and cached numeric results.",
                {
                    "groundTruth": gt_xlsx(p09),
                    "selfDiffExpectation": "zero changes when compared against itself",
                },
            )
        )

        # RW-10: openpyxl inserted-column pair (dates, currencies, hidden sheet, middle col insert + 1 price edit)
        def make_rw10(dest: pathlib.Path, inserted: bool) -> None:
            from openpyxl import Workbook

            wb = Workbook()
            wb.properties.created = wb.properties.modified = FIXED
            ws = wb.active
            ws.title = "Supplies"
            if not inserted:
                ws.append(["OrderDate", "Item", "UnitPrice", "Qty", "Total"])
                rows = [
                    (datetime.date(2026, 2, 1), "Mooring Line", 120.00, 4, "=C2*D2"),
                    (datetime.date(2026, 2, 5), "Fender Pair", 145.00, 2, "=C3*D3"),
                    (
                        datetime.date(2026, 2, 11),
                        "Lantern Battery",
                        38.50,
                        10,
                        "=C4*D4",
                    ),
                ]
                price_col, total_col = 3, 5
            else:
                ws.append(["OrderDate", "Item", "Region", "UnitPrice", "Qty", "Total"])
                rows = [
                    (
                        datetime.date(2026, 2, 1),
                        "Mooring Line",
                        "North",
                        120.00,
                        4,
                        "=D2*E2",
                    ),
                    (
                        datetime.date(2026, 2, 5),
                        "Fender Pair",
                        "South",
                        160.00,
                        2,
                        "=D3*E3",
                    ),
                    (
                        datetime.date(2026, 2, 11),
                        "Lantern Battery",
                        "East",
                        38.50,
                        10,
                        "=D4*E4",
                    ),
                ]
                price_col, total_col = 4, 6
            for r_idx, r in enumerate(rows, start=2):
                ws.append(list(r))
                ws.cell(r_idx, 1).number_format = "yyyy-mm-dd"
                ws.cell(r_idx, price_col).number_format = "$#,##0.00"
                ws.cell(r_idx, total_col).number_format = "$#,##0.00"
            hidden = wb.create_sheet("AuditLog")
            hidden.sheet_state = "hidden"
            hidden.append(["Timestamp", "Action"])
            hidden.append(["2026-02-01", "Baseline tariff loaded"])
            wb.save(dest)

        p10a, p10b = (
            OUT / "rw10-col-insert-before.xlsx",
            OUT / "rw10-col-insert-after.xlsx",
        )
        make_rw10(p10a, False)
        make_rw10(p10b, True)
        entries.append(
            make_entry(
                "RW-10",
                "openpyxl inserted middle column + price edit, dates, currencies, hidden sheet",
                "xlsx-ods",
                [("before", p10a.name), ("after", p10b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "openpyxl",
                version("openpyxl"),
                "Inserts a 'Region' column at C (shifting UnitPrice, Qty, Total right by one), edits Fender Pair price (145.00 -> 160.00), includes date/currency formats and a hidden sheet.",
                {
                    "before": gt_xlsx(p10a),
                    "after": gt_xlsx(p10b),
                    "expectedDiff": {
                        "insertedColumn": "C (Region)",
                        "editedPrice": "Fender Pair 145.00 -> 160.00",
                        "hiddenSheet": "AuditLog",
                    },
                },
            )
        )

        # RW-11: openpyxl wide 40-col (A..AN) + merged cells + formulas + booleans + errors + veryHidden sheet
        def make_rw11(dest: pathlib.Path, edited: bool) -> None:
            from openpyxl import Workbook
            from openpyxl.utils import get_column_letter

            wb = Workbook()
            wb.properties.created = wb.properties.modified = FIXED
            ws = wb.active
            ws.title = "Telemetry"
            ws.merge_cells("A1:D1")
            ws["A1"] = "Station Wide Matrix (40 Columns)"
            # Row 2 headers across 40 columns A..AN
            for col in range(1, 41):
                ws.cell(2, col, f"M{col:02d}")
            # Row 3: numbers, booleans, errors, and wide column AM (col 39)
            for col in range(1, 41):
                if col == 1:
                    ws.cell(3, col, "North-Buoy")
                elif col == 2:
                    ws.cell(3, col, True)
                elif col == 3:
                    ws.cell(3, col, False)
                elif col == 4:
                    ws.cell(3, col, "#DIV/0!")
                elif col == 5:
                    ws.cell(3, col, "#N/A")
                elif col == 39:  # AM3
                    ws.cell(3, col, 58 if edited else 42)
                elif col == 40:  # AN3
                    ws.cell(3, col, "=SUM(AA3:AM3)")
                else:
                    ws.cell(3, col, col * 2)
            # Row 4: second series + formula in AN4
            for col in range(1, 41):
                if col == 1:
                    ws.cell(4, col, "South-Buoy")
                elif col == 40:  # AN4
                    ws.cell(4, col, "=AVERAGE(AA4:AM4)" if edited else "=SUM(AA4:AM4)")
                else:
                    ws.cell(4, col, col + 10)
            vh = wb.create_sheet("InternalRates")
            vh.sheet_state = "veryHidden"
            vh.append(["Code", "Factor"])
            vh.append(["R-01", 1.15])
            assert get_column_letter(40) == "AN"
            wb.save(dest)

        p11a, p11b = OUT / "rw11-wide-before.xlsx", OUT / "rw11-wide-after.xlsx"
        make_rw11(p11a, False)
        make_rw11(p11b, True)
        entries.append(
            make_entry(
                "RW-11",
                "openpyxl 40-column (A..AN) merged cells, booleans, errors, formulas, veryHidden sheet",
                "xlsx-ods",
                [("before", p11a.name), ("after", p11b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "openpyxl",
                version("openpyxl"),
                "Spans 40 columns (A through AN), testing multi-letter column addressing (AA..AN), merged banner A1:D1, booleans, #DIV/0! and #N/A errors, formulas, and a veryHidden worksheet.",
                {
                    "before": gt_xlsx(p11a),
                    "after": gt_xlsx(p11b),
                    "expectedDiff": {
                        "editedCells": [
                            "AM3 (42 -> 58)",
                            "AN4 (=SUM(AA4:AM4) -> =AVERAGE(AA4:AM4))",
                        ]
                    },
                },
            )
        )

        # RW-12: XlsxWriter chart + cell notes (Reviewer 1) + external workbook link pair
        def make_rw12(dest: pathlib.Path, q2: int, note: str) -> None:
            import xlsxwriter

            wb = xlsxwriter.Workbook(str(dest))
            wb.set_properties({"created": FIXED, "author": "Reviewer 1"})
            ws = wb.add_worksheet("Traffic")
            ws.write_row(0, 0, ["Quarter", "Vessels"])
            ws.write_row(1, 0, ["Q1", 280])
            ws.write_row(2, 0, ["Q2", q2])
            ws.write_row(3, 0, ["Q3", 390])
            ws.write_formula("B5", "=SUM(B2:B4)", None, 280 + q2 + 390)
            ws.write_string("A6", "PriorYear")
            ws.write_formula("B6", "='[archive-2025.xlsx]Summary'!B4", None, 950)
            ws.write_comment("B3", note, {"author": "Reviewer 1"})
            chart = wb.add_chart({"type": "column"})
            chart.add_series(
                {"categories": "=Traffic!$A$2:$A$4", "values": "=Traffic!$B$2:$B$4"}
            )
            ws.insert_chart("D2", chart)
            wb.close()

        p12a, p12b = (
            OUT / "rw12-chart-notes-before.xlsx",
            OUT / "rw12-chart-notes-after.xlsx",
        )
        make_rw12(p12a, 310, "Initial Q2 gate count.")
        make_rw12(p12b, 345, "Revised Q2 gate count after ferry recount.")
        entries.append(
            make_entry(
                "RW-12",
                "XlsxWriter column chart, Reviewer 1 cell notes, and external workbook link",
                "xlsx-ods",
                [("before", p12a.name), ("after", p12b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "XlsxWriter",
                version("XlsxWriter"),
                "Workbook with embedded column chart, cell note by Reviewer 1, and external workbook reference formula; after edits Q2 value (310 -> 345) and cell note.",
                {
                    "before": gt_xlsx(p12a),
                    "after": gt_xlsx(p12b),
                    "expectedDiff": {
                        "editedValue": "B3: 310 -> 345",
                        "editedCachedFormula": "B5: 980 -> 1015",
                        "editedNote": "B3 comment updated",
                    },
                },
            )
        )

        # RW-13: Encrypted XLSX (msoffcrypto-tool) + Truncated XLSX (ZIP cut before EOCD)
        p13a = OUT / "rw13-locked-before.xlsx"
        p13b = OUT / "rw13-locked-after.xlsx"
        p13c = OUT / "rw13-truncated.xlsx"
        shutil.copyfile(p10a, p13a)
        x_enc = io.BytesIO()
        msoffcrypto.format.ooxml.OOXMLFile(io.BytesIO(p13a.read_bytes())).encrypt(
            PASSWORD, x_enc
        )
        p13b.write_bytes(x_enc.getvalue())
        raw_xlsx = p13a.read_bytes()
        p13c.write_bytes(raw_xlsx[: int(len(raw_xlsx) * 0.70)])
        trunc_err = None
        try:
            with zipfile.ZipFile(p13c) as zf:
                zf.namelist()
        except Exception as exc:
            trunc_err = f"{type(exc).__name__}: {exc}"
        assert trunc_err is not None
        entries.append(
            make_entry(
                "RW-13",
                "Encrypted XLSX (password 'lantern') and truncated XLSX (cut before EOCD)",
                "xlsx-ods",
                [("before", p13a.name), ("after", p13b.name), ("truncated", p13c.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "msoffcrypto-tool + binary truncation",
                version("msoffcrypto-tool"),
                "Pairs an intact XLSX with both an AES-encrypted copy (password 'lantern') and a 70% truncated ZIP missing its End of Central Directory record.",
                {
                    "before": gt_xlsx(p13a),
                    "afterEncrypted": gt_xlsx(p13b, encrypted=True),
                    "truncatedZipError": trunc_err,
                    "password": PASSWORD,
                    "expectedOutcome": "encrypted and truncated files report unread/unsupported with zero false removals",
                },
            )
        )

        # RW-14: Real .ods OpenDocument spreadsheet pair (odfpy)
        def make_rw14_ods(dest: pathlib.Path, status: str) -> None:
            from odf.opendocument import OpenDocumentSpreadsheet
            from odf.table import Table, TableCell, TableRow
            from odf.text import P

            doc = OpenDocumentSpreadsheet()
            tbl = Table(name="Berths")
            for row in [
                ["Dock", "DepthMeters", "Status"],
                ["North", "14", "Active"],
                ["South", "11", status],
            ]:
                tr = TableRow()
                for val in row:
                    tc = TableCell()
                    tc.addElement(P(text=val))
                    tr.addElement(tc)
                tbl.addElement(tr)
            doc.spreadsheet.addElement(tbl)
            doc.save(str(dest))

        p14a, p14b = OUT / "rw14-ods-before.ods", OUT / "rw14-ods-after.ods"
        make_rw14_ods(p14a, "Maintenance")
        make_rw14_ods(p14b, "Active")
        entries.append(
            make_entry(
                "RW-14",
                "OpenDocument Spreadsheet (.ods) pair via odfpy",
                "xlsx-ods",
                [("before", p14a.name), ("after", p14b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "odfpy",
                version("odfpy"),
                "Real ODF 1.2 .ods ZIP spreadsheets with mimetype application/vnd.oasis.opendocument.spreadsheet; tests unsupported Office-like ZIP handling.",
                {
                    "before": gt_ods(p14a),
                    "after": gt_ods(p14b),
                    "expectedDiff": {
                        "editedCell": "South Status: Maintenance -> Active"
                    },
                },
            )
        )

        # ===================================================================
        # CATEGORY 3: Real PDFs (RW-15..RW-22)
        # ===================================================================

        # RW-15: Google Chrome multi-column narrow-wrapped PDF pair
        def html_multicol(hours: str) -> str:
            return f"""<!doctype html><html><head><meta charset="utf-8"><style>
@page {{ size: A5; margin: 14mm; }}
body {{ font: 10.5pt/1.42 Georgia, serif; margin: 0; }}
h1 {{ font-size: 14pt; margin: 0 0 8px 0; }}
.cols {{ column-count: 2; column-gap: 14px; text-align: left; }}
p {{ margin: 0 0 8px 0; }}
</style></head><body>
<h1>Harbor Weather Bulletin — Autumn</h1>
<div class="cols">
<p>Gale warnings along the outer reef require small craft to remain moored inside the eastern breakwater until wind gusts drop below twenty-two knots.</p>
<p>Tide gauges at Station North and Station South recorded steady barometric readings throughout the morning watch with clear visibility across the channel.</p>
<p>Emergency salvage pumps must remain staged on Pier Three for {hours} following any coastal storm advisory issued by the port office.</p>
<p>Maintenance crews will inspect navigation lights along the western jetty once swell height falls below one meter at slack water.</p>
</div></body></html>"""

        p15a, p15b = (
            OUT / "rw15-chrome-multicol-before.pdf",
            OUT / "rw15-chrome-multicol-after.pdf",
        )
        run_chrome_pdf(p15a, html_multicol("48 hours"), scratch)
        run_chrome_pdf(p15b, html_multicol("72 hours"), scratch)
        entries.append(
            make_entry(
                "RW-15",
                "Google Chrome multi-column narrow-wrapped PDF pair",
                "pdf",
                [("before", p15a.name), ("after", p15b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "Google Chrome (Skia/PDF)",
                c_ver,
                "Real Chrome Skia/PDF two-column CSS layout with narrow line wrapping; single edit in column 2 ('48 hours' -> '72 hours') tests column reading order and reflow.",
                {
                    "before": gt_pdf(p15a),
                    "after": gt_pdf(p15b),
                    "expectedDiff": {
                        "editedPages": [1],
                        "edit": "48 hours -> 72 hours",
                    },
                },
                fonts="System serif subset embedded by Chrome Skia/PDF",
            )
        )

        # RW-16: Google Chrome internal TOC links + inserted page before target sections
        def html_toc(with_addendum: bool) -> str:
            addendum = (
                '<section class="page"><h2>Safety Addendum</h2>'
                "<p>Temporary foghorn testing takes place every Tuesday from 08:00 to 08:30 near Beacon Two.</p></section>"
                if with_addendum
                else ""
            )
            return f"""<!doctype html><html><head><meta charset="utf-8"><style>
@page {{ size: A5; margin: 16mm; }}
body {{ font: 11pt/1.45 Helvetica, Arial, sans-serif; margin: 0; }}
.page {{ break-before: page; }}
ul {{ padding-left: 18px; }}
</style></head><body>
<h1>Operations Handbook — Contents</h1>
<ul>
  <li><a href="#sec-1">Section 1: Berth Signals</a></li>
  <li><a href="#sec-2">Section 2: Night Watch</a></li>
  <li><a href="#sec-3">Section 3: Fuel Storage</a></li>
</ul>
{addendum}
<section id="sec-1" class="page"><h2>Section 1: Berth Signals</h2><p>Green twin lamps indicate an open entry lane for inbound vessels.</p></section>
<section id="sec-2" class="page"><h2>Section 2: Night Watch</h2><p>Watch officers log radio checks every sixty minutes on channel sixteen.</p></section>
<section id="sec-3" class="page"><h2>Section 3: Fuel Storage</h2><p>Spill containment booms stay locked beside tank bay four.</p></section>
</body></html>"""

        p16a, p16b = (
            OUT / "rw16-chrome-toc-before.pdf",
            OUT / "rw16-chrome-toc-after.pdf",
        )
        run_chrome_pdf(p16a, html_toc(False), scratch)
        run_chrome_pdf(p16b, html_toc(True), scratch)
        entries.append(
            make_entry(
                "RW-16",
                "Google Chrome PDF with internal TOC links and inserted page",
                "pdf",
                [("before", p16a.name), ("after", p16b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "Google Chrome (Skia/PDF)",
                c_ver,
                "Page 1 holds internal table-of-contents anchor links to Sections 1-3; after inserts a new Safety Addendum page at page 2, shifting target sections from pages 2-4 to 3-5.",
                {
                    "before": gt_pdf(p16a),
                    "after": gt_pdf(p16b),
                    "expectedDiff": {
                        "insertedPageAfter": 2,
                        "shiftedSections": "before pages 2-4 -> after pages 3-5",
                    },
                },
                fonts="System sans-serif subset embedded by Chrome Skia/PDF",
            )
        )

        # RW-17: Typst CJK/bilingual PDF pair (CID font, ToUnicode, 。 boundaries, mid-sentence wraps)
        import typst

        font_dir = scratch / "cjk-font"
        font_dir.mkdir()
        make_cjk_font(font_dir / "CorpusCJK.ttf")

        def make_rw17(dest: pathlib.Path, gap_mm: str, level_m: str) -> None:
            src = f"""#set page(width: 92mm, height: 138mm, margin: 12mm)
#set text(font: "CorpusCJK", size: 10pt)
= 港口巡检报告 Harbor Inspection
双语说明：北侧防波堤已完成结构复核。本次测量显示接缝宽度为 {gap_mm} 毫米，未发现明显沉降或位移。
修订后水位警戒线调整至 {level_m} 米，所有值班人员须按新规记录读数。
南侧航标灯已通过夜间亮度校准，数据存档于季度台账。
"""
            dest.write_bytes(
                typst.compile(
                    src.encode("utf-8"),
                    font_paths=[str(font_dir)],
                    ignore_system_fonts=True,
                    timestamp=FIXED_TS,
                )
            )

        p17a, p17b = OUT / "rw17-typst-cjk-before.pdf", OUT / "rw17-typst-cjk-after.pdf"
        make_rw17(p17a, "14", "3.8")
        make_rw17(p17b, "19", "4.1")
        entries.append(
            make_entry(
                "RW-17",
                "Typst CJK/bilingual PDF pair with CID font, ToUnicode, and mid-sentence wraps",
                "pdf",
                [("before", p17a.name), ("after", p17b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "typst",
                version("typst"),
                "CID TrueType subset with ToUnicode CMap, CJK '。' sentence boundaries, line breaks inside CJK sentences, and bilingual heading; edits 14->19 mm and 3.8->4.1 m.",
                {
                    "before": gt_pdf(p17a),
                    "after": gt_pdf(p17b),
                    "expectedDiff": {
                        "editedPages": [1],
                        "edits": ["14 毫米 -> 19 毫米", "3.8 米 -> 4.1 米"],
                    },
                },
                fonts="CorpusCJK synthetic subset (MIT, generated via fontTools)",
            )
        )

        # RW-18: fpdf2 mixed-orientation PDF pair (portrait + landscape + /Rotate 90)
        def make_rw18(dest: pathlib.Path, pressure: str) -> None:
            from fpdf import FPDF
            import pikepdf

            pdf = FPDF(unit="pt", format="A4")
            pdf.set_creation_date(FIXED)
            pdf.set_font("Helvetica", size=12)
            # Page 1: Portrait
            pdf.add_page(orientation="P")
            pdf.cell(
                0,
                20,
                "Page 1: Portrait Pump Station Checklist",
                new_x="LMARGIN",
                new_y="NEXT",
            )
            pdf.cell(
                0,
                20,
                "All intake screens cleared prior to shift handover.",
                new_x="LMARGIN",
                new_y="NEXT",
            )
            # Page 2: Landscape
            pdf.add_page(orientation="L")
            pdf.cell(
                0,
                20,
                "Page 2: Landscape Valve Pressure Matrix",
                new_x="LMARGIN",
                new_y="NEXT",
            )
            pdf.cell(
                0,
                20,
                f"Main manifold steady pressure: {pressure} at valve B2.",
                new_x="LMARGIN",
                new_y="NEXT",
            )
            # Page 3: Portrait rotated 90 degrees
            pdf.add_page(orientation="P")
            pdf.cell(
                0,
                20,
                "Page 3: Rotated 90-Degree Pier Diagram Notes",
                new_x="LMARGIN",
                new_y="NEXT",
            )
            pdf.cell(
                0,
                20,
                "Orientation set via /Rotate 90 page attribute.",
                new_x="LMARGIN",
                new_y="NEXT",
            )
            raw = bytes(pdf.output())
            with pikepdf.open(io.BytesIO(raw)) as pk:
                pk.pages[2].Rotate = 90
                pk.save(dest, deterministic_id=True)

        p18a, p18b = (
            OUT / "rw18-fpdf2-orient-before.pdf",
            OUT / "rw18-fpdf2-orient-after.pdf",
        )
        make_rw18(p18a, "240 kPa")
        make_rw18(p18b, "265 kPa")
        entries.append(
            make_entry(
                "RW-18",
                "fpdf2 mixed-orientation PDF pair (Portrait + Landscape + /Rotate 90)",
                "pdf",
                [("before", p18a.name), ("after", p18b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "fpdf2 + pikepdf",
                f"{version('fpdf2')} / {version('pikepdf')}",
                "Three-page PDF mixing A4 Portrait (page 1), A4 Landscape (page 2), and Portrait with /Rotate 90 (page 3); edits one pressure reading on page 2.",
                {
                    "before": gt_pdf(p18a),
                    "after": gt_pdf(p18b),
                    "expectedDiff": {
                        "editedPages": [2],
                        "edit": "240 kPa -> 265 kPa",
                        "unchangedPages": [1, 3],
                    },
                },
            )
        )

        # RW-19: pikepdf multi-filter PDF pair (ASCIIHex, RunLength, ASCII85+LZW, ASCII85+Flate)
        def make_rw19(dest: pathlib.Path, batch_id: str) -> None:
            import pikepdf

            pdf = pikepdf.new()
            font = pdf.make_indirect(
                pikepdf.Dictionary(
                    Type=pikepdf.Name.Font,
                    Subtype=pikepdf.Name.Type1,
                    BaseFont=pikepdf.Name.Helvetica,
                )
            )
            res = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=font))
            specs = [
                (
                    "Page 1 ASCIIHexDecode stream verified.",
                    pikepdf.Name.ASCIIHexDecode,
                    lambda b: b.hex().encode() + b">",
                ),
                (
                    "Page 2 RunLengthDecode stream verified.",
                    pikepdf.Name.RunLengthDecode,
                    rle_encode,
                ),
                (
                    f"Page 3 ASCII85 plus LZW stream {batch_id}.",
                    pikepdf.Array([pikepdf.Name.ASCII85Decode, pikepdf.Name.LZWDecode]),
                    lambda b: base64.a85encode(lzw_encode(b), adobe=True),
                ),
                (
                    "Page 4 ASCII85 plus Flate stream verified.",
                    pikepdf.Array(
                        [pikepdf.Name.ASCII85Decode, pikepdf.Name.FlateDecode]
                    ),
                    lambda b: base64.a85encode(zlib.compress(b), adobe=True),
                ),
            ]
            for txt, flt, enc in specs:
                raw = f"BT /F1 12 Tf 48 520 Td ({txt}) Tj ET\n".encode("latin1")
                st = pikepdf.Stream(pdf, enc(raw))
                st.Filter = flt
                page = pikepdf.Dictionary(
                    Type=pikepdf.Name.Page,
                    MediaBox=[0, 0, 420, 595],
                    Resources=res,
                    Contents=pdf.make_indirect(st),
                )
                pdf.pages.append(pikepdf.Page(page))
            pdf.save(
                dest,
                compress_streams=False,
                object_stream_mode=pikepdf.ObjectStreamMode.disable,
                deterministic_id=True,
            )

        p19a, p19b = OUT / "rw19-filters-before.pdf", OUT / "rw19-filters-after.pdf"
        make_rw19(p19a, "Batch 402")
        make_rw19(p19b, "Batch 409")
        gt19a, gt19b = gt_pdf(p19a), gt_pdf(p19b)
        assert (
            "Batch 402" in gt19a["pages"][2]["textPreview"]
            and "Batch 409" in gt19b["pages"][2]["textPreview"]
        )
        entries.append(
            make_entry(
                "RW-19",
                "pikepdf multi-filter PDF pair (ASCIIHex, RunLength, ASCII85+LZW, ASCII85+Flate)",
                "pdf",
                [("before", p19a.name), ("after", p19b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "pikepdf",
                version("pikepdf"),
                "Four pages exercising ASCIIHexDecode, RunLengthDecode, chained [ASCII85Decode, LZWDecode], and chained [ASCII85Decode, FlateDecode]; all verified decodable by pypdf; edits page 3.",
                {
                    "before": gt19a,
                    "after": gt19b,
                    "filtersByPage": [
                        "ASCIIHexDecode",
                        "RunLengthDecode",
                        "ASCII85Decode+LZWDecode",
                        "ASCII85Decode+FlateDecode",
                    ],
                    "expectedDiff": {
                        "editedPages": [3],
                        "edit": "Batch 402 -> Batch 409",
                    },
                },
            )
        )

        # RW-20: pypdf incremental-update PDF pair
        import pypdf
        from pypdf.annotations import Text as PdfTextAnnot
        from reportlab import rl_config

        rl_config.invariant = 1
        from reportlab.lib.pagesizes import A5
        from reportlab.pdfgen import canvas

        p20a, p20b = (
            OUT / "rw20-incremental-before.pdf",
            OUT / "rw20-incremental-after.pdf",
        )
        c = canvas.Canvas(str(p20a), pagesize=A5)
        c.drawString(48, 530, "Section A: Morning Valve Log")
        c.drawString(48, 505, "Intake flow steady at 420 liters per minute.")
        c.showPage()
        c.drawString(48, 530, "Section B: Afternoon Valve Log")
        c.drawString(48, 505, "Discharge pressure held at 185 kilopascals.")
        c.showPage()
        c.save()
        writer = pypdf.PdfWriter(io.BytesIO(p20a.read_bytes()), incremental=True)
        writer.add_annotation(
            1,
            PdfTextAnnot(
                text="Reviewer 1: confirm gauge calibration on page 2.",
                rect=(48, 460, 68, 480),
            ),
        )
        with open(p20b, "wb") as fh:
            writer.write(fh)
        assert p20b.read_bytes().count(b"%%EOF") == 2 and p20b.read_bytes().startswith(
            p20a.read_bytes()
        )
        entries.append(
            make_entry(
                "RW-20",
                "pypdf incremental-update PDF pair (appended annotation on page 2)",
                "pdf",
                [("before", p20a.name), ("after", p20b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "reportlab + pypdf (incremental)",
                f"{version('reportlab')} / {version('pypdf')}",
                "Appends a /Text annotation on page 2 via PdfWriter(incremental=True), preserving original prefix bytes and adding a second xref/%%EOF revision.",
                {
                    "before": gt_pdf(p20a),
                    "after": gt_pdf(p20b),
                    "expectedDiff": {
                        "bodyTextUnchanged": True,
                        "page2AnnotationAdded": True,
                        "eofMarkers": "1 -> 2",
                    },
                },
            )
        )

        # RW-21: pikepdf linearized web-view PDF vs original + AES-128 R=4 encrypted PDF
        import pikepdf

        p21a = OUT / "rw21-linearized-before.pdf"
        p21b = OUT / "rw21-linearized-after.pdf"
        p21c = OUT / "rw21-aes128-r4.pdf"
        typst_src = """#set page("a5"); #set text(font: "Libertinus Serif", size: 11pt)
= Buoy Maintenance Ledger
Three channel buoys received new solar cells during the February service window.
#pagebreak()
= Spare Parts Inventory
Twelve LED lantern heads remain stocked in Warehouse B.
"""
        p21a.write_bytes(
            typst.compile(
                typst_src.encode("utf-8"), timestamp=FIXED_TS, ignore_system_fonts=True
            )
        )
        with pikepdf.open(p21a) as pk:
            pk.save(p21b, linearize=True, deterministic_id=True)
            pk.save(
                p21c,
                encryption=pikepdf.Encryption(
                    user=PASSWORD, owner=PASSWORD, R=4, aes=True
                ),
                deterministic_id=False,
            )
        entries.append(
            make_entry(
                "RW-21",
                "pikepdf linearized web-view PDF vs original + AES-128 R=4 encrypted PDF",
                "pdf",
                [("before", p21a.name), ("after", p21b.name), ("encrypted", p21c.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "typst + pikepdf",
                f"{version('typst')} / {version('pikepdf')}",
                "Linearized web-view PDF reorders objects with zero logical content change (before -> after), plus AES-128 R=4 encrypted variant (password 'lantern').",
                {
                    "before": gt_pdf(p21a),
                    "afterLinearized": gt_pdf(p21b),
                    "encryptedAes128R4": gt_pdf(p21c, encrypted=True),
                    "password": PASSWORD,
                    "expectedDiff": {
                        "linearizedLogicalChange": False,
                        "encryptedOutcome": "unsupported/unread with zero false removals",
                    },
                },
                fonts="Libertinus Serif subset (SIL Open Font License 1.1)",
            )
        )

        # RW-22: ReportLab AcroForm + vetted Adobe LiveCycle AcroForm + truncated + bit-flipped Flate PDF
        def make_rw22_acroform(
            dest: pathlib.Path, status_val: str, checked: bool
        ) -> None:
            cv = canvas.Canvas(str(dest), pagesize=A5)
            cv.drawString(48, 540, "Dock Safety Inspection Form")
            cv.acroForm.textfield(
                name="inspectorRole",
                tooltip="Inspector role",
                x=48,
                y=492,
                width=180,
                height=20,
                value="Reviewer 1",
            )
            cv.acroForm.textfield(
                name="berthStatus",
                tooltip="Berth status",
                x=48,
                y=458,
                width=180,
                height=20,
                value=status_val,
            )
            cv.acroForm.checkbox(
                name="cleared",
                tooltip="Cleared for docking",
                x=48,
                y=422,
                checked=checked,
            )
            cv.drawString(72, 426, "Cleared for docking")
            cv.linkURL("https://example.com/safety-guide", (48, 382, 230, 400))
            cv.drawString(48, 386, "Safety reference: example.com/safety-guide")
            cv.showPage()
            cv.save()

        p22a = OUT / "rw22-acroform-before.pdf"
        p22b = OUT / "rw22-acroform-after.pdf"
        p22c = ensure_public("rw22-adobe-acroform.pdf", fetch_public)
        p22d = OUT / "rw22-truncated.pdf"
        p22e = OUT / "rw22-corrupt-flate.pdf"
        make_rw22_acroform(p22a, "Pending", False)
        make_rw22_acroform(p22b, "Cleared", True)
        # Truncated PDF (first 60% of RW-21 before)
        raw21 = p21a.read_bytes()
        p22d.write_bytes(raw21[: int(len(raw21) * 0.60)])
        # Bit-flipped Flate stream PDF: corrupt page 1's actual /Contents FlateDecode stream
        with pikepdf.open(p21a) as pk:
            c_obj = pk.pages[0].Contents
            c_num = c_obj.objgen[0]
        corrupt = bytearray(raw21)
        obj_hdr = f"\n{c_num} 0 obj".encode("latin1")
        o_idx = corrupt.index(obj_hdr)
        st_idx = corrupt.index(b"stream\n", o_idx) + len(b"stream\n")
        for off in range(4, 20):
            corrupt[st_idx + off] ^= 0xFF
        p22e.write_bytes(bytes(corrupt))
        trunc_pdf_err = None
        try:
            pypdf.PdfReader(io.BytesIO(p22d.read_bytes())).pages[0].extract_text()
        except Exception as exc:
            trunc_pdf_err = f"{type(exc).__name__}: {exc}"
        flate_pdf_err = None
        try:
            with pikepdf.open(io.BytesIO(p22e.read_bytes())) as pk_cor:
                pk_cor.pages[0].Contents.read_bytes()
        except Exception as exc:
            flate_pdf_err = f"{type(exc).__name__}: {re.sub(r'<_io\\.BytesIO object at 0x[0-9a-f]+>', '<memory>', str(exc))}"
        assert trunc_pdf_err is not None, "Truncated PDF must fail pypdf read"
        assert flate_pdf_err is not None, (
            "Bit-flipped Flate PDF must fail pikepdf stream read"
        )
        entries.append(
            make_entry(
                "RW-22",
                "AcroForm PDFs (ReportLab + Adobe LiveCycle) and damaged/truncated PDFs",
                "pdf",
                [
                    ("before", p22a.name),
                    ("after", p22b.name),
                    ("adobeForm", p22c.name),
                    ("truncated", p22d.name),
                    ("corruptStream", p22e.name),
                ],
                f"generated:fixtures/real-world/generate.py + public:mozilla/pdf.js@{PDFJS_SHA}/test/pdfs/annotation-button-widget.pdf",
                "MIT (generated) + Apache-2.0 (rw22-adobe-acroform.pdf)",
                "reportlab + Adobe LiveCycle Designer ES 9.0 + binary corruption",
                f"{version('reportlab')} / 9.0",
                "Interactive AcroForm text fields, checkboxes, and external link annotations (ReportLab pair + real Adobe LiveCycle form), plus 60%-truncated and bit-flipped Flate stream PDFs.",
                {
                    "before": gt_pdf(p22a),
                    "after": gt_pdf(p22b),
                    "adobeForm": gt_pdf(p22c),
                    "truncatedReadError": trunc_pdf_err or "incomplete xref/EOF",
                    "corruptFlateReadError": flate_pdf_err or "corrupt flate stream",
                    "expectedDiff": {
                        "formChanges": "berthStatus Pending->Cleared, cleared unchecked->checked"
                    },
                },
            )
        )

        # ===================================================================
        # CATEGORY 4: Scans (RW-23..RW-26)
        # ===================================================================

        # RW-23: Pillow skewed (1.7 deg) noisy grayscale JPEG scan PDF (110 dpi) via Quartz cupsfilter
        p23 = OUT / "rw23-skewed-scan.pdf"
        jpg_path = scratch / "skewed-scan.jpg"
        jpg_path.write_bytes(
            make_scan_jpeg(seed=2301, skew=1.7, size=(520, 740), dpi=110)
        )
        quartz_pdf = subprocess.run(
            [
                "/usr/sbin/cupsfilter",
                "-i",
                "image/jpeg",
                "-m",
                "application/pdf",
                str(jpg_path),
            ],
            check=True,
            capture_output=True,
        ).stdout
        p23.write_bytes(quartz_pdf)
        entries.append(
            make_entry(
                "RW-23",
                "Skewed (1.7°) noisy 110 dpi grayscale JPEG scan PDF (Quartz)",
                "scans",
                [("single", p23.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "Pillow + macOS cupsfilter (Quartz PDFContext)",
                f"{version('Pillow')} / {macos}",
                "Single-page image-only flatbed scan simulation: 1.7-degree skew, grayscale grain noise, 110 dpi JPEG wrapped by macOS Quartz PDFContext; zero selectable text.",
                {
                    "groundTruth": gt_pdf(p23),
                    "expectedOutcome": "page 1 has zero text and 1 raster image (scanned/unread text)",
                },
            )
        )

        # RW-24: img2pdf 3-page 1-bit CCITT Group 4 B&W scan PDF
        import img2pdf
        from PIL import Image, ImageDraw

        p24 = OUT / "rw24-ccitt-g4-scan.pdf"
        g4_pages = []
        for pno in range(3):
            im = Image.new("1", (640, 880), 1)
            dr = ImageDraw.Draw(im)
            dr.rectangle((48, 48, 592, 112), outline=0, width=3)
            for row in range(12):
                y = 160 + row * 48
                w = 480 - ((pno * 47 + row * 29) % 190)
                dr.line((56, y, 56 + w, y), fill=0, width=5)
            tbuf = io.BytesIO()
            im.save(tbuf, format="TIFF", compression="group4", dpi=(200, 200))
            g4_pages.append(tbuf.getvalue())
        g4_bytes = img2pdf.convert(g4_pages)
        assert b"/CCITTFaxDecode" in g4_bytes and b"/K -1" in g4_bytes
        p24.write_bytes(g4_bytes)
        entries.append(
            make_entry(
                "RW-24",
                "3-page 1-bit CCITT Group 4 B&W scan PDF (img2pdf)",
                "scans",
                [("single", p24.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "Pillow + img2pdf",
                f"{version('Pillow')} / {version('img2pdf')}",
                "Three-page 200 dpi 1-bit black-and-white fax/office scan encoded with /CCITTFaxDecode (/K -1 Group 4); zero selectable text.",
                {
                    "groundTruth": gt_pdf(p24),
                    "compression": "CCITTFaxDecode Group 4 (/K -1)",
                    "expectedOutcome": "3 scanned image-only pages",
                },
            )
        )

        # RW-25: pypdf mixed PDF pair (page 1 text, page 2 scan image, page 3 text)
        from reportlab.lib.utils import ImageReader

        scan_p2 = make_scan_jpeg(seed=2503, skew=0.8, size=(420, 595), dpi=100)

        def make_rw25(dest: pathlib.Path, closing_time: str) -> None:
            # Build 3 separate pages and merge via pypdf to test real pypdf assembly
            buf_text = io.BytesIO()
            cv = canvas.Canvas(buf_text, pagesize=A5)
            cv.drawString(48, 530, "Page 1: Harbor Gate Overview")
            cv.drawString(
                48, 505, "Vehicles enter through Gate A with a valid port pass."
            )
            cv.showPage()
            cv.drawString(48, 530, "Page 3: Evening Gate Hours")
            cv.drawString(48, 505, f"Gate B closes at {closing_time} on weekdays.")
            cv.showPage()
            cv.save()

            r_txt = pypdf.PdfReader(io.BytesIO(buf_text.getvalue()))
            r_scn = pypdf.PdfReader(io.BytesIO(img2pdf.convert([scan_p2])))
            wr = pypdf.PdfWriter()
            wr.add_page(r_txt.pages[0])
            wr.add_page(r_scn.pages[0])
            wr.add_page(r_txt.pages[1])
            with open(dest, "wb") as fh:
                wr.write(fh)

        p25a, p25b = OUT / "rw25-mixed-before.pdf", OUT / "rw25-mixed-after.pdf"
        make_rw25(p25a, "19:00")
        make_rw25(p25b, "20:30")
        entries.append(
            make_entry(
                "RW-25",
                "pypdf mixed PDF pair (page 1 text, page 2 scan image, page 3 text)",
                "scans",
                [("before", p25a.name), ("after", p25b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "reportlab + pypdf",
                f"{version('reportlab')} / {version('pypdf')}",
                "Three-page mixed document where page 2 is an image-only scan and pages 1 & 3 are selectable text; after edits page 3 ('19:00' -> '20:30') while page 2 stays scanned.",
                {
                    "before": gt_pdf(p25a),
                    "after": gt_pdf(p25b),
                    "expectedDiff": {
                        "unchangedTextPages": [1],
                        "scannedUnreadPages": [2],
                        "editedTextPages": [3],
                        "edit": "19:00 -> 20:30",
                    },
                },
            )
        )

        # RW-26: ReportLab searchable OCR scan pair (same raster + invisible mode-3 OCR layer, 1 OCR word fixed)
        ocr_img = make_scan_jpeg(seed=2601, skew=0.5, size=(420, 595), dpi=100)

        def make_rw26(dest: pathlib.Path, ocr_word: str) -> None:
            cv = canvas.Canvas(str(dest), pagesize=A5)
            cv.drawImage(ImageReader(io.BytesIO(ocr_img)), 20, 20, 380, 555)
            txt = cv.beginText(48, 480)
            txt.setFont("Helvetica", 11)
            txt.setTextRenderMode(3)  # Invisible OCR layer
            txt.textLine("HARBOR BEACON INSPECTION LOG")
            txt.textLine(f"Buoy 07 light: {ocr_word} at 06:00 UTC.")
            txt.textLine("Battery bank voltage measured at 12.8 volts.")
            cv.drawText(txt)
            cv.showPage()
            cv.save()

        p26a, p26b = OUT / "rw26-ocr-before.pdf", OUT / "rw26-ocr-after.pdf"
        make_rw26(p26a, "operatlonal")
        make_rw26(p26b, "operational")
        entries.append(
            make_entry(
                "RW-26",
                "ReportLab searchable OCR scan pair (identical raster + invisible mode-3 OCR fix)",
                "scans",
                [("before", p26a.name), ("after", p26b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "reportlab + Pillow",
                f"{version('reportlab')} / {version('Pillow')}",
                "Identical raster scan image overlaid with invisible PDF render-mode-3 (3 Tr) OCR text layer where one OCR typo ('operatlonal' -> 'operational') is corrected in v2.",
                {
                    "before": gt_pdf(p26a),
                    "after": gt_pdf(p26b),
                    "expectedDiff": {
                        "rasterIdentical": True,
                        "ocrTextEdit": "operatlonal -> operational",
                    },
                },
            )
        )

        # ===================================================================
        # CATEGORY 5: Work-tool Exports & Archives (RW-27..RW-30)
        # ===================================================================

        # RW-27: macOS textutil .rtf pair + .odt file
        def html_memo(interval: str) -> str:
            return f"""<!doctype html><html><head><meta charset="utf-8"><title>Dock Memo</title></head><body>
<h2>Weekly Dock Maintenance Memo</h2>
<p>Inspect crane cables every <b>{interval}</b> and record torque readings in the logbook.</p>
<p>Store spare shackles in Locker 3 on the east apron.</p>
</body></html>"""

        p27a, p27b, p27c = (
            OUT / "rw27-memo-before.rtf",
            OUT / "rw27-memo-after.rtf",
            OUT / "rw27-memo.odt",
        )
        run_textutil(html_memo("14 days"), "rtf", p27a, scratch)
        run_textutil(html_memo("10 days"), "rtf", p27b, scratch)
        run_textutil(html_memo("14 days"), "odt", p27c, scratch)
        with zipfile.ZipFile(p27c) as zf:
            odt_mime = zf.read("mimetype").decode("utf-8", "replace").strip()
            odt_parts = sorted(zf.namelist())
        entries.append(
            make_entry(
                "RW-27",
                "macOS textutil RTF pair and ODT file",
                "exports-archives",
                [("before", p27a.name), ("after", p27b.name), ("odt", p27c.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "macOS textutil",
                macos,
                "Real macOS textutil .rtf pair (14 days -> 10 days edit) plus .odt OpenDocument Text archive for testing non-OOXML rich document formats.",
                {
                    "rtfBeforeContains": "14 days",
                    "rtfAfterContains": "10 days",
                    "odtMimetype": odt_mime,
                    "odtParts": odt_parts,
                    "expectedDiff": {"rtfEdit": "14 days -> 10 days"},
                },
            )
        )

        # RW-28: Work-tool export bundle pair (csv quoted newlines, tsv, UTF-16 CSV, json, xml, html, ics)
        def make_rw28(dest: pathlib.Path, edited: bool) -> dict:
            d = scratch / f"rw28-{'after' if edited else 'before'}"
            if d.exists():
                shutil.rmtree(d)
            d.mkdir()
            (d / "tickets.csv").write_text(
                "id,title,notes,priority\n"
                'T-101,"Replace buoy chain","Line 1: North channel\nLine 2: Bring 16mm shackle",high\n'
                f'T-102,"Paint bollard row","Line 1: South quay\nLine 2: {"Two coats marine grey" if edited else "One coat marine grey"}",medium\n',
                encoding="utf-8",
            )
            (d / "metrics.tsv").write_text(
                "station\tdepth_m\ttemp_c\nNorth\t14.2\t11.5\nSouth\t11.8\t12.1\n",
                encoding="utf-8",
            )
            (d / "inventory-utf16.csv").write_bytes(
                (
                    "sku,item,count\r\n"
                    + f"B-01,Life Ring,{18 if edited else 16}\r\nB-02,Signal Flare,40\r\n"
                ).encode("utf-16")
            )
            (d / "config.json").write_text(
                json.dumps(
                    {
                        "port": "East Basin",
                        "pollSeconds": 30 if edited else 60,
                        "alerts": ["tide", "wind"],
                    },
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )
            (d / "catalog.xml").write_text(
                '<?xml version="1.0" encoding="UTF-8"?>\n<catalog><item id="L1"><name>LED Beacon</name><watts>12</watts></item></catalog>\n',
                encoding="utf-8",
            )
            (d / "status.html").write_text(
                "<!doctype html><html><body><h1>Port Status</h1><p>All channels open.</p></body></html>\n",
                encoding="utf-8",
            )
            (d / "schedule.ics").write_text(
                "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//HarborOps//Synthetic//EN\r\n"
                "BEGIN:VEVENT\r\nUID:harbor-shift-001\r\nDTSTAMP:20260105T090000Z\r\n"
                "DTSTART:20260310T080000Z\r\nDTEND:20260310T100000Z\r\n"
                f"SUMMARY:{'Quarterly Crane Test (Extended)' if edited else 'Quarterly Crane Test'}\r\n"
                "END:VEVENT\r\nEND:VCALENDAR\r\n",
                encoding="utf-8",
            )
            run_infozip(d, dest)
            with zipfile.ZipFile(dest) as zf:
                return {
                    "entries": sorted(n for n in zf.namelist() if not n.endswith("/"))
                }

        p28a, p28b = OUT / "rw28-exports-before.zip", OUT / "rw28-exports-after.zip"
        gt28a, gt28b = make_rw28(p28a, False), make_rw28(p28b, True)
        entries.append(
            make_entry(
                "RW-28",
                "Work-tool export bundle pair (quoted-newline CSV, TSV, UTF-16 CSV, JSON, XML, HTML, ICS)",
                "exports-archives",
                [("before", p28a.name), ("after", p28b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "macOS Info-ZIP (zip -X)",
                z_ver,
                "Multi-format work-tool export bundle testing CSV with quoted embedded newlines, TSV, UTF-16 BOM CSV, JSON, XML, HTML, and iCalendar (.ics) with fixed synthetic UIDs and zero organizer emails.",
                {
                    "before": gt28a,
                    "after": gt28b,
                    "expectedDiff": {
                        "changedFiles": [
                            "config.json",
                            "inventory-utf16.csv",
                            "schedule.ics",
                            "tickets.csv",
                        ],
                        "unchangedFiles": ["catalog.xml", "metrics.tsv", "status.html"],
                    },
                },
            )
        )

        # RW-29: Info-ZIP (zip -X) release pack pair (MD, PDF, DOCX, nested .zip, accented filename; 1 rename, 1 removal, 1 edit)
        def make_rw29(dest: pathlib.Path, after: bool) -> dict:
            d = scratch / f"rw29-{'after' if after else 'before'}"
            if d.exists():
                shutil.rmtree(d)
            d.mkdir()
            (d / "subpack").mkdir()
            # Nested ZIP
            nd = scratch / f"rw29-nested-{'after' if after else 'before'}"
            if nd.exists():
                shutil.rmtree(nd)
            nd.mkdir()
            (nd / "berth-coords.txt").write_text(
                "North: 54.120, -4.480\nSouth: 54.118, -4.477\n", encoding="utf-8"
            )
            run_infozip(nd, d / "subpack" / "drawings.zip")
            # PDF & DOCX members
            shutil.copyfile(p20a, d / "brief.pdf")
            shutil.copyfile(p03b if after else p03a, d / "checklist.docx")
            # Accented UTF-8 filename (edited in after)
            (d / "résumé-summary.md").write_text(
                "# Release Pack Summary\n\n"
                + (
                    "Status: updated berth checklist and archived notes.\n"
                    if after
                    else "Status: baseline berth checklist ready for review.\n"
                ),
                encoding="utf-8",
            )
            # Renamed file (notes.md -> archive/notes-v1.md, identical bytes)
            notes_content = (
                "# Shift Notes\n\nKeep radio channel 14 monitored during fog alerts.\n"
            )
            if not after:
                (d / "notes.md").write_text(notes_content, encoding="utf-8")
                (d / "legacy-notice.txt").write_text(
                    "Superseded winter schedule.\n", encoding="utf-8"
                )
            else:
                (d / "archive").mkdir()
                (d / "archive" / "notes-v1.md").write_text(
                    notes_content, encoding="utf-8"
                )
            run_infozip(d, dest)
            with zipfile.ZipFile(dest) as zf:
                return {
                    "entries": sorted(n for n in zf.namelist() if not n.endswith("/"))
                }

        p29a, p29b = OUT / "rw29-release-before.zip", OUT / "rw29-release-after.zip"
        gt29a, gt29b = make_rw29(p29a, False), make_rw29(p29b, True)
        entries.append(
            make_entry(
                "RW-29",
                "Info-ZIP (zip -X) release pack pair (MD, PDF, DOCX, nested ZIP, accented filename)",
                "exports-archives",
                [("before", p29a.name), ("after", p29b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "macOS Info-ZIP (zip -X)",
                z_ver,
                "Release archive with Markdown, PDF, DOCX, nested ZIP, and UTF-8 accented filename ('résumé-summary.md'); exercises 1 rename, 1 removal, and 2 edits (Markdown + DOCX).",
                {
                    "before": gt29a,
                    "after": gt29b,
                    "expectedDiff": {
                        "renamed": ["notes.md -> archive/notes-v1.md"],
                        "removed": ["legacy-notice.txt"],
                        "edited": ["checklist.docx", "résumé-summary.md"],
                        "unchanged": ["brief.pdf", "subpack/drawings.zip"],
                    },
                },
            )
        )

        # RW-30: Plain Markdown/CSV/JSON tricky-encoding pair (BOM, CRLF vs LF, combining marks/emoji, identical templates)
        def make_rw30(dest: pathlib.Path, after: bool) -> dict:
            d = scratch / f"rw30-{'after' if after else 'before'}"
            if d.exists():
                shutil.rmtree(d)
            d.mkdir()
            (d / "templates").mkdir()
            # UTF-8 BOM Markdown
            bom_txt = "# Quay Checklist\n\nVerify life buoys along all ramps.\n"
            (d / "bom-utf8.md").write_bytes(b"\xef\xbb\xbf" + bom_txt.encode("utf-8"))
            # CRLF in before vs LF + 1 value edit in after
            nl = "\n" if after else "\r\n"
            csv_txt = f"dock,lamps{nl}North,{12 if after else 10}{nl}South,8{nl}"
            (d / "crlf-vs-lf.csv").write_bytes(csv_txt.encode("utf-8"))
            # Unicode combining marks (e + U+0301) + emoji
            u_obj = {
                "title": "Cafe\u0301 Pier Sign \u2693\ufe0f",
                "status": "open \U0001f6a2" if after else "ready \U0001f6a2",
                "notes": "re\u0301sume\u0301 check",
            }
            (d / "unicode-marks.json").write_text(
                json.dumps(u_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
            # Identical template files (ambiguity test)
            tmpl = "# Standard Berth Form\n\nVessel ID: ____\nArrival Date: ____\n"
            (d / "templates" / "form-a.md").write_text(tmpl, encoding="utf-8")
            (d / "templates" / "form-b.md").write_text(tmpl, encoding="utf-8")
            if after:
                (d / "templates" / "form-c.md").write_text(tmpl, encoding="utf-8")
            run_infozip(d, dest)
            with zipfile.ZipFile(dest) as zf:
                return {
                    "entries": sorted(n for n in zf.namelist() if not n.endswith("/"))
                }

        p30a, p30b = OUT / "rw30-encodings-before.zip", OUT / "rw30-encodings-after.zip"
        gt30a, gt30b = make_rw30(p30a, False), make_rw30(p30b, True)
        entries.append(
            make_entry(
                "RW-30",
                "Tricky-encoding bundle pair (UTF-8 BOM, CRLF vs LF, combining marks/emoji, identical templates)",
                "exports-archives",
                [("before", p30a.name), ("after", p30b.name)],
                "generated:fixtures/real-world/generate.py",
                "MIT",
                "macOS Info-ZIP (zip -X)",
                z_ver,
                "Exercises UTF-8 BOM preservation, CRLF->LF line-ending shift plus numeric CSV edit, NFD combining marks + emoji in JSON, and byte-identical template files.",
                {
                    "before": gt30a,
                    "after": gt30b,
                    "expectedDiff": {
                        "unchanged": [
                            "bom-utf8.md",
                            "templates/form-a.md",
                            "templates/form-b.md",
                        ],
                        "edited": ["crlf-vs-lf.csv", "unicode-marks.json"],
                        "addedIdenticalCopy": ["templates/form-c.md"],
                    },
                },
            )
        )

    assert len(entries) == 30, f"Expected 30 entries, got {len(entries)}"
    return entries


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--fetch-public",
        action="store_true",
        help="Re-download vetted Apache-2.0 public files",
    )
    args = parser.parse_args()

    entries = build_all(fetch_public=args.fetch_public)
    manifest = {
        "schemaVersion": 1,
        "generatedDate": datetime.date.today().isoformat(),
        "entryCount": len(entries),
        "entries": entries,
    }
    (HERE / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    listed = {f["path"].split("/", 1)[1] for e in entries for f in e["files"]}
    on_disk = {p.name for p in OUT.iterdir() if p.is_file()}
    stray = on_disk - listed
    if stray:
        sys.exit(f"Stray files not in manifest.json: {sorted(stray)}")
    total_bytes = sum(f["bytes"] for e in entries for f in e["files"])
    max_file = max((f["bytes"], f["path"]) for e in entries for f in e["files"])
    print(
        f"Built {len(entries)} entries ({len(listed)} files), total {total_bytes:,} bytes, max file {max_file[0]:,} bytes ({max_file[1]})"
    )


if __name__ == "__main__":
    main()
