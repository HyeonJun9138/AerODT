"""Two results of the tour side by side: a table, a JSON and one contact sheet for each area."""
import json
import os
import re
from pathlib import Path

import answers
from wording import as_now

# What the tour saw in the old program, which does not change any more: kept, so that a check of the new one needs one tour, not two.
# 8 MB that belong to one computer and one state of the program: beside the other kept answers, not in the repository.
KEPT_FOLDER = Path(os.environ.get('AERODT_PARITY_DATA') or Path(__file__).resolve().parents[3] / 'data/workspace/native_parity') / 'screens'
KEPT = KEPT_FOLDER / 'old_program.json'
KEPT_ANSWERS = KEPT_FOLDER / 'old_answers.json.xz'
# The browser's own echo of a refused request (the request itself is listed), and the limit of the program for its reports of speed.
NOISE = re.compile(r"Failed to read the 'sessionStorage' property|"  # an empty frame while a page goes, seen in both
                   r'Failed to load resource|429 POST /api/v1/host/performance')
MARK = {True: 'works', False: 'does not work', None: 'not run'}


def load(folder, kept=True):
    path = KEPT if kept and folder.name == 'old' and KEPT.exists() else folder / 'results.json'
    return json.loads(as_now(path.read_text(encoding='utf-8'))) if path.exists() else {}


def keep(folder):
    """Makes the results of this tour through the old program the ones that later tours are compared with."""
    results = load(folder, kept=False)
    # What was not the same in two tours through the same old program says nothing about the new one.
    others = sorted(path for path in folder.parent.glob(folder.name + '_*') if (path / 'results.json').exists())
    for name, first in results.items():
        seconds = [second[name] for second in map(load, others) if second.get(name, {}).get('works')]
        if seconds:
            first['varies'] = sorted({kind(found) for second in seconds for found in differences({**first, 'varies': []}, {**second, 'screen': first.get('screen', [])})})
            seen = [set(one.get('screen', [])) for one in (first, *seconds)]
            both = set.intersection(*seen)
            first['screen'], first['screen sometimes'] = sorted(both), sorted({wordless(line) for line in set.union(*seen) - both})
    KEPT_FOLDER.mkdir(parents=True, exist_ok=True)
    KEPT.write_text(json.dumps(results, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(f'{len(results)} functions kept in {KEPT}')
    if others:
        both = answers.together([answers.walked(path / 'answers') for path in (folder, *others)])
        answers.save(KEPT_ANSWERS, both)
        steady = sum(isinstance(values, list) for places in both.values() for leaves in places.values() if leaves for values in leaves.values())
        print(f'{sum(len(places) for places in both.values())} addresses in {len(both)} scenes, {steady} steady values kept in {KEPT_ANSWERS}')


def wordless(line):
    """A line without its figures."""
    return re.sub(r'\d[\d,.:]*', '#', re.sub(r'^(\[drawing\] .*) \d+ \w+$', r'\1', line))


def screen(old, new):
    """Lines, buttons and drawings that stood on the screen in both walks of the old program and are missing now, and new ones."""
    if 'screen' not in old or 'screen' not in new:
        return []
    restless, before, now = set(old.get('screen sometimes', [])), set(old['screen']), set(new['screen'])
    known = restless | {wordless(line) for line in before}
    gone = [line for line in sorted(before - now) if wordless(line) not in restless]
    fresh = [line for line in sorted(now - before) if wordless(line) not in known]
    return [f'{words}: ' + ' | '.join(short(line, 70) for line in lines[:5]) + (f' | and {len(lines) - 5} more' if len(lines) > 5 else '')
            for words, lines in (('not on the screen now', gone), ('new on the screen', fresh)) if lines]


def kind(found):
    """What a line of `differences` is about: the name of the fact, or the whole line without its side for a message or a request."""
    return re.sub(r' only in the (new|old) one', '', found) if ' only in the ' in found else found.split(':')[0]


def differences(old, new):
    found, varies = [], set(old.get('varies', []))
    for name in sorted({*old['facts'], *new['facts']}):
        a, b = old['facts'].get(name, 'missing'), new['facts'].get(name, 'missing')
        if plain(a) != plain(b):
            found.append(f'{name}: {short(a)} / {short(b)}')
    for group, words in (('page_errors', 'page error'), ('console_errors', 'console error'), ('requests', 'refused request'), ('messages', 'message'),
                        ('dialogs', 'question')):
        a, b = ([x for x in side.get(group, []) if not NOISE.search(str(x))] for side in (old, new))
        if group != 'requests':  # the same sentence with other figures is the same sentence
            a, b = ([re.sub(r'\d[\d,.]*', '#', str(x)) for x in side] for side in (a, b))
        found += [f'{words} only in the new one: {short(x)}' for x in b if x not in a]
        found += [f'{words} only in the old one: {short(x)}' for x in a if x not in b]
    found += screen(old, new)
    if new['seconds'] > 2 * old['seconds'] + 10:
        found.append(f'time: {old["seconds"]} s / {new["seconds"]} s')
    return [line for line in found if kind(line) not in varies]


def plain(value):
    """Spaces between two words come and go with the moment a line is read."""
    return re.sub(r'\s+', '', json.dumps(value, ensure_ascii=False).replace('\\n', ''))


def short(value, length=240):
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return text if len(text) <= length else text[:length] + ' ...'


def report(out, first, second):
    a, b = load(out / first), load(out / second)
    rows, broken = [], []
    for name in [*a, *(x for x in b if x not in a)]:
        old, new = a.get(name), b.get(name)
        row = {'id': name, 'area': (old or new)['area'], first: old and old['works'], second: new and new['works'],
               'differs': differences(old, new) if old and new else [],
               f'{first}_failed': old['failed'] if old else [], f'{second}_failed': new['failed'] if new else [],
               'seconds': [old and old['seconds'], new and new['seconds']], 'cannot': (old or new).get('cannot', '')}
        rows.append(row)
        if old and new and old['works'] and not new['works']:
            broken.append(name)
    both = [row for row in rows if row[first] is not None and row[second] is not None]
    faults = [row['id'] for row in rows if row[first] is False]
    behind = answers_beside(out, first, second)
    summary = {'functions': len(rows), 'in both': len(both), f'{first} works': sum(bool(row[first]) for row in rows),
               f'{second} works': sum(bool(row[second]) for row in rows), 'worked and does not work now': broken,
               f'faults of {first} too': faults, 'seen in part only (see the table)': [row['id'] for row in rows if row['cannot']], 'with differences': [row['id'] for row in both if row['differs']]}
    (out / 'result.json').write_text(json.dumps({'summary': summary, 'functions': rows, 'answers': behind}, ensure_ascii=False, indent=1), encoding='utf-8')
    summary['answers of the server that differ'] = [f'{scene}: {len(found)}' for scene, found in behind.items() if found]
    lines = [f'# Tour through the screens: {first} against {second}', '']
    lines += [f'- {key}: {value if not isinstance(value, list) else (", ".join(value) or "none")}' for key, value in summary.items()]
    area = None
    for row in rows:
        if row['area'] != area:
            area = row['area']
            lines += ['', f'## {area}', '', f'| function | {first} | {second} | s | what differs, what failed, what was left out |', '|---|---|---|---|---|']
        remarks = [*row['differs'], *(f'{first}: {x}' for x in row[f'{first}_failed']), *(f'{second}: {x}' for x in row[f'{second}_failed'])]
        if row['cannot']:
            remarks.append('left out: ' + row['cannot'])
        lines.append('| ' + ' | '.join([row['id'], MARK[row[first]], MARK[row[second]], ' / '.join('' if x is None else str(x) for x in row['seconds']),
                                       '<br>'.join(short(x).replace('|', '/').replace('\n', ' ') for x in remarks)]) + ' |')
    lines += ['', '## Answers of the server behind the screens', '', f'{len(behind)} scenes compared.', '']
    lines += [f'- {scene}: {short(line, 500)}' for scene, found in behind.items() for line in found]
    (out / 'RESULT.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    sheets(out, first, second, a, b)
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    for scene, found in behind.items():
        for line in found[:4]:
            print(f'{scene}: {short(line)}')
    return 1 if broken or any(behind.values()) else 0


def answers_beside(out, first, second):
    """{scene: differences} for the scenes that were walked in both."""
    old = answers.load_old(KEPT_ANSWERS, os.environ.get('AERODT_REFERENCE') or KEPT_FOLDER.parent / 'reference')
    if first != 'old':  # two walks of one program: nothing says yet what is steady
        once = answers.walked(out / first / 'answers')
        old = answers.together([once, once])
    new = answers.walked(out / second / 'answers')
    return {scene: answers.differences(old[scene], new[scene]) for scene in sorted(old.keys() & new.keys())}


def sheets(out, first, second, a, b):
    """Old on the left, new on the right, two functions beside each other: an area is read in one look."""
    from PIL import Image, ImageDraw, ImageFont
    try:
        font = ImageFont.truetype('malgun.ttf', 13)
    except OSError:
        font = ImageFont.load_default()
    target = out / 'sheets'
    target.mkdir(exist_ok=True)
    areas = {}
    for name, result in {**b, **a}.items():
        for picture in dict.fromkeys([*a.get(name, {}).get('pictures', []), *b.get(name, {}).get('pictures', [])]):
            areas.setdefault(result['area'], []).append((name, picture))
    wide, high, gap, head = 440, 275, 6, 20
    for area, pictures in areas.items():
        rows = (len(pictures) + 1) // 2
        sheet = Image.new('RGB', (2 * (2 * wide + 3 * gap), rows * (high + head + gap) + gap), 'white')
        draw = ImageDraw.Draw(sheet)
        for index, (name, picture) in enumerate(pictures):
            x, y = (index % 2) * (2 * wide + 3 * gap) + gap, (index // 2) * (high + head + gap) + gap
            for side, results in enumerate((a, b)):
                left = x + side * (wide + gap)
                works = results.get(name, {}).get('works')
                draw.text((left, y), f'{picture}  {(first, second)[side]}', font=font, fill={True: '#205020', False: '#c01010', None: '#808080'}[works])
                path = out / (first, second)[side] / area / f'{picture}.jpg'
                if path.exists():
                    with Image.open(path) as shot:
                        shot.thumbnail((wide, high))
                        sheet.paste(shot, (left, y + head))
                draw.rectangle((left - 1, y + head - 1, left + wide, y + head + high), outline='#b0b0b0')
        sheet.save(target / f'{area}.jpg', quality=70)
