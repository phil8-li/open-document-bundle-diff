# /// script
# requires-python = "==3.12.*"
# dependencies = ["typst==0.15.2", "pdfplumber==0.11.11"]
# ///
"""Write dev.json: uv run fixtures/alignment/make-dev.py <folder with NotoSansSC_400Regular.ttf>"""
import json, pathlib, sys
import typst
from corpus import make, save, summarize

HERE = pathlib.Path(__file__).resolve().parent
FONTS = sys.argv[1]


def report(rng, say, twin):
    loans, share, visits = rng.randrange(8000, 90000, 100), rng.randint(11, 96), rng.randint(120, 4800)
    y, m, d = 2026, rng.randint(1, 12), rng.randint(1, 28)
    year = [('table', [(say(zh=f'{k}月', en=['January', 'February', 'March', 'April', 'May', 'June'][k - 1]), say.int(rng.randint(300, 9800)), say.int(rng.randint(20, 900))) for k in range(1, 7)])]
    return [
        ('heading', say(zh='分馆年报' if not twin else '分馆年报（修订）', en='Branch report' if not twin else 'Branch report, revised')),
        ('text', say(zh=f'截至{say.date(y, m, d)}，共借出{say.int(loans)}册图书，其中{share}%为儿童读物。', en=f'By {say.date(y, m, d)}, readers borrowed {say.int(loans)} books. Children’s books were {share}% of them.')),
        ('text', say(zh=f'活动共吸引{say.int(visits)}位访客。', en=f'Events brought in {say.int(visits)} visitors.')), *year,
    ]


def prices(rng, say, twin):
    names = [('帆布包', 'Canvas bag'), ('明信片', 'Postcard'), ('马克杯', 'Mug'), ('地图册', 'Atlas'), ('书签', 'Bookmark'), ('海报', 'Poster'), ('笔记本', 'Notebook'), ('徽章', 'Badge')]
    rows = [(say(zh=a, en=b), f'A{rng.randint(100, 999)}', say.dec(rng.randint(100, 9900) / 100)) for a, b in rng.sample(names, 8) + rng.choices(names, k=rng.choice([0, 0, 14, 22]))]
    return [('heading', say(zh='会员价目表' if twin else '商店价目表', en='Member prices' if twin else 'Shop prices')), ('table', rows),
            ('text', say(zh='价格含税。', en='Prices include tax.'))]


def steps(rng, say, twin):
    t, mins, bar, months = rng.randint(40, 95), rng.randint(5, 55), rng.randint(10, 60) / 10, rng.randint(2, 9)
    lines = [
        say(zh=f'将水加热到{t}℃，保持{mins}分钟。', en=f'Heat the water to {t}°C and hold it for {mins} minutes.'),
        say(zh=f'压力不得超过{say.dec(bar, 1)}巴。', en=f'Keep the pressure under {say.dec(bar, 1)} bar.'),
        say(zh=f'每{months}个月更换一次滤芯。', en=f'Change the filter every {months} months.'),
        say(zh='完成后关闭阀门并签字。', en='Close the valve when you finish, then sign.'),
    ]
    return [('heading', say(zh='清洗步骤' if twin else '锅炉保养', en='Cleaning steps' if twin else 'Boiler care'))] + [('text', line) for line in lines]


def program(rng, say, twin):
    talks = [('开幕', 'Opening'), ('故事会', 'Story hour'), ('茶歇', 'Tea break'), ('工作坊', 'Workshop'), ('朗读', 'Reading'), ('闭幕', 'Closing')]
    hour, rows = rng.randint(8, 11), []
    for a, b in talks:
        minute, hall = rng.choice([0, 15, 30, 45]), rng.randint(1, 9)
        rows.append((say.time(hour, minute), say(zh=a, en=b), say(zh=f'{hall}号厅', en=f'Hall {hall}')))
        hour += rng.randint(1, 2)
    return [('heading', say(zh='周日活动' if twin else '周六活动', en='Sunday program' if twin else 'Saturday program')), ('table', rows)]


def letter(rng, say, twin):
    lines = [('感谢各位志愿者的支持。', 'Thank you to every volunteer.'), ('我们重新布置了阅览区，座位更舒适。', 'We rearranged the reading area, and the seats are more comfortable.'),
             ('欢迎大家提出建议。', 'We welcome your ideas.'), ('孩子们最喜欢新的画架。', 'The children like the new easels best.'), ('花园将在春天开放。', 'The garden opens in spring.')]
    return [('heading', say(zh='再次致谢' if twin else '致读者', en='Thanks again' if twin else 'To our readers'))] + [('text', say(zh=a, en=b)) for a, b in rng.sample(lines, 3)]


def sign_in(rng, say, twin):
    return [('heading', say(zh='签到表', en='Sign-in sheet')), ('text', say(zh='请填写姓名和到达时间。', en='Write your name and arrival time.')),
            ('table', [(str(i), '', '') for i in range(1, 11)])]


def render(pages, lang, rng):
    q = lambda value: json.dumps(value, ensure_ascii=False)
    mark = lambda ids: ''.join(f'#text(size: 1pt, fill: white)[\\@{i}\\@]' for i in ids)
    out = [f'#set page(width: 148mm, height: {rng.choice([150, 180, 210])}mm, margin: 15mm{", numbering: " + q("1") if rng.random() < 0.5 else ""})',
           '#set text(font: ("Noto Sans SC",), size: 10pt)']
    for n, page in enumerate(pages):
        if n:
            out.append('#pagebreak()')
        for kind, content, ids in page:
            if kind == 'heading':
                out.append(f'#text(size: 15pt)[#{q(content)}]{mark(ids)}\n')
            elif kind == 'text':
                out.append(f'#{q(content)}{mark(ids)}\n')
            else:
                cells = ', '.join(f'[#{q(c)}{mark(ids[r:r + 1]) if i == 0 else ""}]' for r, row in enumerate(content) for i, c in enumerate(row))
                out.append(f'#table(columns: {len(content[0])}, inset: 6pt, {cells})\n')
    return typst.compile('\n'.join(out).encode(), font_paths=[FONTS], ignore_system_fonts=True)


documents = make(range(1000, 1024), [report, prices, steps, program, letter], [sign_in], [['zh', 'en'], ['en', 'zh']], render)
save(HERE / 'dev.json', documents)
print(json.dumps(summarize(documents)))
