# /// script
# dependencies = ["fonttools==4.69.1"]
# ///
"""Make two small fonts with made-up shapes for generate.mjs: uv run fixtures/subsets/make-fonts.py <folder>

Every character is a few seeded boxes and one curve, so nothing here comes from an existing typeface. `subset.ttf` has
composite glyphs and hinting programs, `subset.otf` has the same characters as CFF outlines."""
import random, sys, pathlib
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.ttLib.tables import ttProgram
from fontTools.ttLib import newTable
import array

out = pathlib.Path(sys.argv[1])
LATIN = [chr(c) for c in range(33, 127)] + ['é', 'Ω']
CJK = sorted(set('第页外堤检查结果潜水员清洁了北坡道附近的接缝剩余厚度为毫米本次由张伟李娜负责未发现位移标记与首相差以内。，'))
ACCENTED = {'ü': 'u', 'ë': 'e', 'Ö': 'O'}

def shapes(char, wide):
    rnd = random.Random(ord(char))
    width = 1000 if wide else rnd.randrange(420, 760, 10)
    boxes = []
    for _ in range(rnd.randrange(2, 5)):
        x, y = rnd.randrange(40, width - 160, 10), rnd.randrange(0, 560, 10)
        boxes.append((x, y, x + rnd.randrange(40, 120, 10), y + rnd.randrange(60, 200, 10)))
    return width, boxes, (rnd.randrange(60, 200, 10), rnd.randrange(300, 600, 10))

def draw(pen, char, wide, curve):
    width, boxes, (cx, cy) = shapes(char, wide)
    for x0, y0, x1, y1 in boxes:
        pen.moveTo((x0, y0)); pen.lineTo((x0, y1)); pen.lineTo((x1, y1)); pen.lineTo((x1, y0)); pen.closePath()
    pen.moveTo((cx, cy))
    if curve == 'q': pen.qCurveTo((cx + 160, cy + 200), (cx + 200, cy))
    else: pen.curveTo((cx + 60, cy + 160), (cx + 160, cy + 160), (cx + 200, cy))
    pen.closePath()
    return width

name = lambda char: f'u{ord(char):04X}'
chars = LATIN + CJK
order = ['.notdef', 'space', 'dieresis'] + [name(c) for c in chars] + [name(c) for c in ACCENTED]
cmap = {32: 'space', **{ord(c): name(c) for c in [*chars, *ACCENTED]}}

for kind in ('ttf', 'otf'):
    build = FontBuilder(1000, isTTF=kind == 'ttf')
    build.setupGlyphOrder(order)
    build.setupCharacterMap(cmap)
    glyphs, widths = {}, {}
    def add(glyph, painter):
        # A CFF outline starts with its width, so it is drawn a second time.
        widths[glyph] = painter(TTGlyphPen(glyphs))
        pen = TTGlyphPen(glyphs) if kind == 'ttf' else T2CharStringPen(widths[glyph], None)
        painter(pen)
        glyphs[glyph] = pen.glyph() if kind == 'ttf' else pen.getCharString()
    def box(pen, x0, y0, x1, y1):
        pen.moveTo((x0, y0)); pen.lineTo((x0, y1)); pen.lineTo((x1, y1)); pen.lineTo((x1, y0)); pen.closePath()
    def dots(pen):
        box(pen, 60, 640, 140, 720); box(pen, 240, 640, 320, 720)
        return 400
    curve = 'q' if kind == 'ttf' else 'c'
    add('.notdef', lambda pen: (box(pen, 50, 0, 450, 700), 500)[1])
    add('space', lambda pen: 300)
    add('dieresis', dots)
    for char in chars: add(name(char), lambda pen, char=char: draw(pen, char, char in CJK, curve))
    for char, base in ACCENTED.items():
        def accented(pen, base=base):
            if kind == 'ttf':
                pen.addComponent(name(base), (1, 0, 0, 1, 0, 0)); pen.addComponent('dieresis', (1, 0, 0, 1, 40, 60))
            else:
                draw(pen, base, False, curve); box(pen, 100, 700, 180, 780); box(pen, 280, 700, 360, 780)
            return shapes(base, False)[0]
        add(name(char), accented)
    if kind == 'ttf':
        for glyph in glyphs.values():
            if glyph.numberOfContours > 0:
                glyph.program = ttProgram.Program()
                glyph.program.fromAssembly(['SVTCA[0]', 'PUSHB[ ]', '1 0', 'CALL[ ]', 'MDAP[1]', 'IUP[0]'])
        build.setupGlyf(glyphs)
    else:
        build.setupCFF('SubsetFixture', {'FullName': 'Subset Fixture', 'FamilyName': 'Subset Fixture'}, glyphs, {'BlueValues': [-10, 0, 700, 710], 'StdHW': 60})
    glyf = build.font['glyf'] if kind == 'ttf' else None
    build.setupHorizontalMetrics({g: (widths[g], getattr(glyf[g], 'xMin', 0) if glyf else 0) for g in order})
    build.setupHorizontalHeader(ascent=900, descent=-200)
    build.setupNameTable({'familyName': f'Subset Fixture {kind.upper()}', 'styleName': 'Regular', 'psName': f'SubsetFixture{kind.upper()}'})
    build.setupOS2(sTypoAscender=900, sTypoDescender=-200, usWinAscent=900, usWinDescent=200, sxHeight=500, sCapHeight=700)
    build.setupPost()
    if kind == 'ttf':
        font = build.font
        for tag, code in (('fpgm', ['PUSHB[ ]', '1', 'FDEF[ ]', 'ENDF[ ]']), ('prep', ['PUSHB[ ]', '0', 'RCVT[ ]', 'POP[ ]'])):
            font[tag] = newTable(tag); font[tag].program = ttProgram.Program(); font[tag].program.fromAssembly(code)
        font['cvt '] = newTable('cvt '); font['cvt '].values = array.array('h', [0, 700])
        font['maxp'].maxFunctionDefs = 2; font['maxp'].maxStackElements = 16; font['maxp'].maxStorage = 1
    build.font['head'].created = build.font['head'].modified = 3800000000
    build.font.recalcTimestamp = False
    build.save(out / f'subset.{kind}')
