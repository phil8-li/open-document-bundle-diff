"""Shared by make-dev.py and make-heldout.py: localized numbers, page mixing, reading back and the answer key."""
import io, json, random, re

MONTHS = {
    'en': 'January February March April May June July August September October November December'.split(),
    'es': 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(),
}


TABLES = {'table', 'plain'}  # `plain` is a table drawn without lines.


class Say:
    """Writes one fact in one language. `loose` allows forms that differ between languages, such as 1.2万."""

    def __init__(self, lang, loose):
        self.lang, self.loose = lang, loose

    def __call__(self, **texts):
        return texts[self.lang]

    def int(self, n):
        if self.lang == 'zh' and self.loose and n >= 10000 and n % 100 == 0:
            return f'{n / 10000:g}万'
        return f'{n:,}'.replace(',', '.') if self.lang == 'es' else f'{n:,}'

    def dec(self, x, places=2):
        text = f'{x:.{places}f}'
        return text.replace('.', ',') if self.lang == 'es' else text

    def date(self, y, m, d):
        if self.lang == 'zh':
            return f'{y}年{m}月{d}日'
        if self.lang == 'es':
            return f'{d} de {MONTHS["es"][m - 1]} de {y}'
        return f'{MONTHS["en"][m - 1]} {d}, {y}'

    def time(self, h, m):
        if self.lang == 'en' and self.loose:
            return f'{(h - 1) % 12 + 1}:{m:02d} {"a.m." if h < 12 else "p.m."}'
        return f'{h}:{m:02d}'


def mix(rng, templates, forms, langs):
    """Choose logical pages for one document and apply the cases of PLAN.md. A block is (kind, {lang: content})."""
    pages = []
    for template in rng.sample(templates, k=min(len(templates), rng.randint(4, 6))) + rng.choices(templates, k=rng.randint(0, 3)):
        state = rng.getrandbits(64)
        said = {lang: template(random.Random(state), Say(lang, loose=False), 0) for lang in langs}
        loose = random.Random(state + 1).random() < 0.4
        if loose:
            said = {lang: template(random.Random(state), Say(lang, loose=True), 0) for lang in langs}
        pages.append(said)
        if rng.random() < 0.18:  # Another page with the same numbers and another heading.
            pages.append({lang: template(random.Random(state), Say(lang, loose=loose), 1) for lang in langs})
    if rng.random() < 0.45:
        form = rng.choice(forms)
        for _ in range(rng.randint(2, 3)):
            pages.insert(rng.randint(0, len(pages)), {lang: form(random.Random(0), Say(lang, loose=False), 0) for lang in langs} | {'form': True})
    units = [0]
    forms_units = set()

    def label(page):
        """Give each paragraph and row one number that both languages share."""
        out = {lang: [] for lang in langs}
        for parts in zip(*(page[lang] for lang in langs)):
            kind = parts[0][0]
            assert all(part[0] == kind for part in parts)
            count = len(parts[0][1]) if kind in TABLES else 1
            ids = list(range(units[0], units[0] + count))
            units[0] += count
            if page.get('form'):
                forms_units.update(ids)
            for lang, part in zip(langs, parts):
                assert kind not in TABLES or len(part[1]) == count
                out[lang].append((kind, part[1], ids))
        return out

    pages = [label(page) for page in pages]
    left = [page[langs[0]] for page in pages]
    right = [page[langs[1]] for page in pages]
    if len(right) > 3 and rng.random() < 0.3:
        del right[rng.randrange(1, len(right))]
    if rng.random() < 0.2:
        template, state = rng.choice(templates), rng.getrandbits(64)
        extra = [(kind, content, []) for kind, content in template(random.Random(state), Say(langs[1], loose=False), 0)]
        right.insert(rng.randint(0, len(right)), extra)
    if len(right) > 3 and rng.random() < 0.3:
        i = rng.randrange(0, len(right) - 1)
        right[i], right[i + 1] = right[i + 1], right[i]
    if rng.random() < 0.25:  # A digit copied wrongly somewhere on one page.
        page = rng.randrange(len(right))
        right[page] = [(kind, misprint(rng, content), ids) for kind, content, ids in right[page]]
    return (left, right), forms_units


def misprint(rng, content):
    if isinstance(content, list):
        row = rng.randrange(len(content))
        return [misprint(rng, r) if i == row else r for i, r in enumerate(content)]
    if isinstance(content, tuple):
        cell = len(content) - 1
        return tuple(misprint(rng, c) if i == cell else c for i, c in enumerate(content))
    digits = [m.start() for m in re.finditer(r'\d', content)]
    if not digits or rng.random() < 0.5:
        return content
    at = rng.choice(digits)
    return content[:at] + str((int(content[at]) + 1) % 10) + content[at + 1:]


MARKER = re.compile(r'@(\d+)@')


def read_back(pdf):
    """What an extractor reports for each page, and which units each page holds."""
    import pdfplumber
    pages, units = [], []
    with pdfplumber.open(io.BytesIO(pdf)) as document:
        for index, page in enumerate(document.pages):
            small = ''.join(c['text'] for c in page.chars if c['size'] < 2)
            clean = page.filter(lambda o: o['object_type'] != 'char' or o['size'] >= 2)
            sizes = [c['size'] for c in clean.chars]
            body = max(set(sizes), key=sizes.count) if sizes else 0
            lines = clean.extract_text_lines() if sizes else []
            tables = [t for t in clean.extract_tables() if len(t) > 1 and len(t[0]) > 1]
            pages.append({
                'index': index,
                'text': clean.extract_text(),
                'headings': sum(line['chars'][0]['size'] > body * 1.15 for line in lines),
                'tables': [{'rows': len(t), 'columns': len(t[0])} for t in tables],
            })
            units.append({int(n) for n in MARKER.findall(small)})
    return pages, units


def answer_key(left, right, left_units, right_units, form_units):
    pairs = [(i, j) for i, a in enumerate(left_units) for j, b in enumerate(right_units) if a & b]
    def kind(i, j):
        if left[i]['text'] is None or right[j]['text'] is None:
            return 'unreadable'
        if left_units[i] & right_units[j] & form_units:
            return 'repeated'
        if sum(a == i for a, _ in pairs) > 1 or sum(b == j for _, b in pairs) > 1:
            return 'split'
        if any((a < i) != (b < j) for a, b in pairs if a != i and b != j):
            return 'moved'
        return 'oneToOne'
    return [{'left': i, 'right': j, 'kind': kind(i, j)} for i, j in pairs]


def make(seeds, templates, forms, languages, render):
    documents = []
    for seed in seeds:
        rng = random.Random(seed)
        langs = rng.choice(languages)
        sides = []
        logical, form_units = mix(rng, templates, forms, langs)
        for lang, pages in zip(langs, logical):
            # A page is sized for its language, so a long table can fit on one page there and need two here.
            sides.append(read_back(render(pages, lang, rng)))
        (left, left_units), (right, right_units) = sides
        if rng.random() < 0.15:
            page = rng.choice(rng.choice([left, right]))
            page.update(text=None, headings=None, tables=None)
        documents.append({
            'id': f'doc-{seed}', 'languages': langs, 'left': left, 'right': right,
            'pairs': answer_key(left, right, left_units, right_units, form_units),
        })
    return documents


def summarize(documents):
    kinds = {}
    for document in documents:
        for pair in document['pairs']:
            kinds[pair['kind']] = kinds.get(pair['kind'], 0) + 1
    lonely = sum(len(d['left']) + len(d['right']) - len({p['left'] for p in d['pairs']}) - len({p['right'] for p in d['pairs']}) for d in documents)
    return {'documents': len(documents), 'pages': sum(len(d['left']) + len(d['right']) for d in documents), 'pairs': kinds, 'pagesWithoutCounterpart': lonely}


def save(path, documents):
    rows = ',\n'.join(json.dumps(d, ensure_ascii=False, separators=(',', ':')) for d in documents)
    path.write_text(f'[\n{rows}\n]\n')
