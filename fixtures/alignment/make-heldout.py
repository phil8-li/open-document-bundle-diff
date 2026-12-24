# /// script
# requires-python = "==3.12.*"
# dependencies = ["reportlab==5.1.3", "pdfplumber==0.11.11"]
# ///
"""Write heldout.json: uv run fixtures/alignment/make-heldout.py <folder with NotoSansSC_400Regular.ttf>

Do not print or inspect the documents while the aligner is tuned. This script prints counts only."""
import io, json, pathlib, random, sys
from reportlab import rl_config
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import LongTable, PageBreak, Paragraph, SimpleDocTemplate, TableStyle
from corpus import make, save, summarize

HERE = pathlib.Path(__file__).resolve().parent
rl_config.invariant = 1
pdfmetrics.registerFont(TTFont('Noto', str(pathlib.Path(sys.argv[1]) / 'NotoSansSC_400Regular.ttf')))


def certificate(rng, say, twin):
    code, room, humidity = f'KT-{rng.randint(1000, 9999)}', rng.randint(180, 240) / 10, rng.randint(35, 60)
    y, m, d = rng.randint(2024, 2026), rng.randint(1, 12), rng.randint(1, 28)
    rows = []
    for k in range(rng.randint(4, 9)):
        nominal, error = 25 * (k + 1), rng.randint(-40, 40) / 100
        rows.append((say.int(nominal), say.dec(nominal + error), say.dec(abs(error))))
    return [
        ('heading', say(zh='校准证书' if not twin else '校准证书（副本）', en='Calibration certificate' if not twin else 'Calibration certificate, copy', es='Certificado de calibración' if not twin else 'Certificado de calibración, copia')),
        ('text', say(zh=f'仪器编号 {code}，校准日期 {say.date(y, m, d)}。', en=f'Instrument {code}, calibrated on {say.date(y, m, d)}.', es=f'Instrumento {code}, calibrado el {say.date(y, m, d)}.')),
        ('table', rows),
        ('text', say(zh=f'室温 {say.dec(room, 1)} ℃，相对湿度 {humidity}%。', en=f'Room temperature {say.dec(room, 1)} °C, relative humidity {humidity}%.', es=f'Temperatura ambiente {say.dec(room, 1)} °C, humedad relativa {humidity} %.')),
    ]


def timetable(rng, say, twin):
    stops = [('码头', 'Pier', 'Muelle'), ('集市', 'Market', 'Mercado'), ('学校', 'School', 'Escuela'), ('公园', 'Park', 'Parque'), ('医院', 'Hospital', 'Hospital'), ('终点站', 'Terminus', 'Terminal')]
    start, gaps = rng.randint(6, 9) * 60 + rng.randint(0, 59), [rng.randint(3, 14) for _ in stops]
    runs = [start + 95 * k for k in range(3)]
    rows = []
    for (zh, en, es), gap in zip(stops, gaps):
        rows.append((say(zh=zh, en=en, es=es), *(say.time(t // 60, t % 60) for t in runs)))
        runs = [t + gap for t in runs]
    return [('heading', say(zh='周末班次' if twin else '工作日班次', en='Weekend service' if twin else 'Weekday service', es='Servicio de fin de semana' if twin else 'Servicio de lunes a viernes')),
            ('plain', rows), ('text', say(zh='节假日停运。', en='No service on public holidays.', es='Sin servicio en días festivos.'))]


def portions(rng, say, twin):
    foods = [('大米', 'Rice', 'Arroz'), ('胡萝卜', 'Carrots', 'Zanahorias'), ('鸡蛋', 'Eggs', 'Huevos'), ('牛奶', 'Milk', 'Leche'), ('苹果', 'Apples', 'Manzanas'), ('豆腐', 'Tofu', 'Tofu'), ('面粉', 'Flour', 'Harina')]
    people, minutes = rng.randint(4, 60) * 10, rng.randint(12, 90)
    lines = [(say(zh=f'{zh}：{say.dec(kg, 1)} 公斤', en=f'{en}: {say.dec(kg, 1)} kg', es=f'{es}: {say.dec(kg, 1)} kg')) for (zh, en, es), kg in
             [(food, rng.randint(12, 480) / 10) for food in rng.sample(foods, rng.randint(3, 6))]]
    return [('heading', say(zh='晚餐用量' if twin else '午餐用量', en='Dinner portions' if twin else 'Lunch portions', es='Raciones de cena' if twin else 'Raciones de almuerzo')),
            ('text', say(zh=f'供 {people} 人，烹煮 {minutes} 分钟。', en=f'Serves {people}. Cook for {minutes} minutes.', es=f'Para {people} personas. Cocinar {minutes} minutos.'))] + [('text', line) for line in lines]


def rules(rng, say, twin):
    first = rng.randint(1, 30)
    texts = [('楼道内请勿停放自行车', 'Do not leave bicycles in the hallway', 'No deje bicicletas en el pasillo'), ('垃圾须分类投放', 'Sort your waste before you leave it', 'Separe los residuos antes de dejarlos'),
             ('夜间请降低音量', 'Keep the noise down at night', 'Baje el volumen por la noche'), ('宠物须牵绳', 'Keep pets on a leash', 'Lleve las mascotas con correa'), ('阳台禁止烧烤', 'Do not grill on balconies', 'No haga barbacoas en los balcones')]
    out = [('heading', say(zh='庭院守则' if twin else '楼宇守则', en='Courtyard rules' if twin else 'House rules', es='Normas del patio' if twin else 'Normas de la casa'))]
    for k, (zh, en, es) in enumerate(rng.sample(texts, 4)):
        fine = rng.randint(2, 50) * 5
        out.append(('text', say(zh=f'第{first + k}条 {zh}，违者罚款{fine}元。', en=f'Article {first + k}. {en}. The fine is {fine}.', es=f'Artículo {first + k}. {es}. La multa es de {fine}.')))
    return out


def expenses(rng, say, twin):
    names = [('差旅', 'Travel', 'Viajes'), ('租金', 'Rent', 'Alquiler'), ('设备', 'Equipment', 'Equipos'), ('培训', 'Training', 'Formación'), ('清洁', 'Cleaning', 'Limpieza'), ('印刷', 'Printing', 'Impresión'), ('保险', 'Insurance', 'Seguros')]
    rows, total = [], 0
    for k in range(rng.choice([6, 7, 24, 30])):
        zh, en, es = names[k % 7]
        amount = rng.randrange(400, 60000, rng.choice([1, 100]))
        total += amount
        rows.append((f'{k + 1}', say(zh=zh, en=en, es=es), say.int(amount)))
    return [('heading', say(zh='费用预算' if twin else '费用汇总', en='Expense budget' if twin else 'Expense summary', es='Presupuesto de gastos' if twin else 'Resumen de gastos')), ('table', rows),
            ('text', say(zh=f'合计 {say.int(total)}。', en=f'Total: {say.int(total)}.', es=f'Total: {say.int(total)}.'))]


def garden(rng, say, twin):
    lines = [('玫瑰已经修剪。', 'The roses are pruned.', 'Los rosales están podados.'), ('池塘边新种了鸢尾。', 'New irises grow by the pond.', 'Hay nuevos lirios junto al estanque.'),
             ('请勿踩踏苗床。', 'Please keep off the seedbeds.', 'No pise los semilleros.'), ('长椅刚刷过漆。', 'The benches have fresh paint.', 'Los bancos están recién pintados.'), ('温室每天通风。', 'The greenhouse is aired every day.', 'El invernadero se ventila cada día.')]
    return [('heading', say(zh='花园随记（续）' if twin else '花园随记', en='Garden notes, continued' if twin else 'Garden notes', es='Notas del jardín, continuación' if twin else 'Notas del jardín'))] + [('text', say(zh=a, en=b, es=c)) for a, b, c in rng.sample(lines, 4)]


def inspection(rng, say, twin):
    return [('heading', say(zh='检查表', en='Inspection form', es='Formulario de inspección')), ('text', say(zh='逐项打勾，并在第 12 项签字。', en='Tick each item and sign at item 12.', es='Marque cada punto y firme en el punto 12.')),
            ('table', [(f'{k}', say(zh='合格', en='Pass', es='Correcto'), '') for k in range(1, 13)])]


def render(pages, lang, rng):
    height, margin, numbered = rng.choice([150, 175, 200]), 14, rng.random() < 0.5
    body = ParagraphStyle('body', fontName='Noto', fontSize=10, leading=15, wordWrap='CJK' if lang == 'zh' else None, spaceAfter=5)
    head = ParagraphStyle('head', parent=body, fontSize=15, leading=21)
    mark = lambda ids: ''.join(f'<font size="1" color="#fefefe">@{i}@</font>' for i in ids)
    title = {'zh': '合订本', 'en': 'Collected pages', 'es': 'Páginas reunidas'}[lang]
    story = []
    for n, page in enumerate(pages):
        if n:
            story.append(PageBreak())
        for kind, content, ids in page:
            if kind in ('heading', 'text'):
                story.append(Paragraph(content + mark(ids), head if kind == 'heading' else body))
                continue
            cells = [[Paragraph(c + (mark(ids[r:r + 1]) if i == 0 else ''), body) for i, c in enumerate(row)] for r, row in enumerate(content)]
            # `plain` tables have no lines, so an extractor finds no table there.
            style = [('VALIGN', (0, 0), (-1, -1), 'TOP')] + ([] if kind == 'plain' else [('GRID', (0, 0), (-1, -1), 0.5, '#555555')])
            story.append(LongTable(cells, style=TableStyle(style)))

    def furniture(canvas, doc):
        if numbered:
            canvas.setFont('Noto', 8)
            canvas.drawString(margin * mm, 6 * mm, f'{title}   {doc.page} / {len(pages)}')

    out = io.BytesIO()
    SimpleDocTemplate(out, pagesize=(140 * mm, height * mm), leftMargin=margin * mm, rightMargin=margin * mm, topMargin=margin * mm, bottomMargin=margin * mm).build(story, onFirstPage=furniture, onLaterPages=furniture)
    return out.getvalue()


if __name__ == '__main__':
    documents = make(range(910000, 910036), [certificate, timetable, portions, rules, expenses, garden], [inspection], [['zh', 'en'], ['en', 'zh'], ['es', 'en'], ['en', 'es']], render)
    save(HERE / 'heldout.json', documents)
    print(json.dumps(summarize(documents)))
