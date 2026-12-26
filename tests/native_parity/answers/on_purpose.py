"""What this program answers differently from the reference because it was decided so (docs/migration/native_core/REMOVED.md).

Everything else that differs is a fault. A change belongs here only with the decision that made it; the answer of the reference
is put into the form it must have now and then compared like any other, so nothing around the change is let through.
"""
import difflib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import re
import zipfile

from places import REFERENCE

SCREEN = 'the first integrated operations screen, taken out with the clean-up of 2026-12-24 (REMOVED.md)'

# Addresses only the reference has.
LEFT = {f'{method} /api/v1/integrated-operations/{rest}': SCREEN for method, rest in (
    ('GET', 'options'), ('POST', 'environment'), ('POST', 'demand'), ('POST', 'plan'), ('POST', 'start'), ('GET', 'runs/{run_id}'), ('POST', 'runs/{run_id}/control'))}
DETECTORS_LEFT = {1, 3, 4, 5}  # earlier versions of the camera network, taken out on the same day

# Area: (the last note up to which both programs answer the same, why they fly another flight from there on).
ANOTHER_FLIGHT = {
    'manual_arrival': ('before the autopilot', 'the autopilot of a flight by hand holds its height and its route in turns (hand_pilot P1, 2026-12-25)'),
}


def without_the_screen(answer):
    return {**answer, 'paths': {address: ways for address, ways in answer['paths'].items() if not address.startswith('/api/v1/integrated-operations')}}


def without_four_detectors(answer):
    return {**answer, 'detectors': [row for row in answer['detectors'] if row['version'] not in DETECTORS_LEFT]}


COMMAS = 'a comma, 와/과, a colon or brackets where a middle dot stood in the texts for the user (repair 3 of 2026-12-25, wording.py)'


def with_the_least_margin(answer):
    for chart in answer['charts']:
        for row in chart['parameters']:
            if row['id'] == 'reverse_margin_m':
                row['min'] = 10
    return answer


UNREAD = 'the least reverse margin that can be set is one a flight model takes (repair 5 of 2026-12-25), and three rules no calculation ever read are not shown any more (2026-12-26)'
GONE = {'airline': ('turnaround_scale', 'departure_lead_s'), 'vertiport': ('alighting_min_s', 'turnaround_scale')}


def with_the_rules_that_count(answer):
    for chart in with_the_least_margin(answer)['charts']:
        gone = GONE.get(chart['id'], ())
        chart['parameters'] = [row for row in chart['parameters'] if row['id'] not in gone]
        for node in chart['nodes']:
            if chart['id'] == 'vertiport' and node['id'] == 'unload':
                node['detail'] = '내리는 시간은 계획의 도보 구간에서 온다'
        for values in (answer['values'], answer['defaults']):
            for name in gone:
                values[chart['id']].pop(name, None)
    return answer


OWNERS = 'every file belongs to one module now, so there are seven more (R54 of 2026-12-25)'
NEW_MODULES = (('contracts', 'Contracts', 'engine'), ('dashboard', 'Dashboard', 'application'), ('day_engine', 'Day Engine', 'engine'),
               ('external_sources', 'External Sources', 'engine'), ('foundation', 'Foundation', 'engine'),
               ('physical_uam', 'Physical UAM Server', 'application'), ('python_bridge', 'Python Bridge', 'engine'))


BY_HAND = 'a hand takes every air taxi to the wing with T, and each has its seat (docs/adr/20261226_aam_room.md)'


def with_the_cruise_by_hand(answer):
    """Rows of the practice list: the seat, and for four of them the cruise with the figures of their flight model and the climb by
    hand (CLIMB_MPS in aam_practice.py)."""
    root = Path(__file__).resolve().parents[3]
    bound = json.loads((root / 'models/packages/vehicles/air/flight_model_bindings.json').read_text(encoding='utf-8'))['models']
    listed = json.loads((root / 'engine/dynamics/catalog.json').read_text(encoding='utf-8'))['aircraft']
    figures = {'projectairsim_airtaxi': bound['quad_tilt1600'], 'joby_s4': bound['joby_tilt6'], 'amvlab_evtol': bound['amvlab_tilt8'], 'kp2a': listed['kp2a']['single']}
    for row in answer['models']:
        if row.get('aam_practice'):
            row['cockpit'] = True
        if 'hand_cruise' in figures.get(row['id'], ()):
            hand = {name: float(value) if isinstance(value, int) else value for name, value in figures[row['id']]['hand_cruise'].items()}
            known, known_en = ('는 동역학 계산값', 'calculated by the dynamics.') if row['id'] == 'kp2a' else (' 잔량은 추정치', 'estimated.')
            row.update(purpose=row['purpose'].replace('수직 비행 연습', '수직 비행과 순항'), purpose_en=row['purpose_en'].replace('vertical flight practice', 'vertical flight and cruise'),
                       climb_mps=3., cruise_supported=True, cruise_height_m=3., cruise_speed_mps=hand['usual_mps'], hand_cruise=hand,
                       energy_estimated=row['id'] != 'kp2a',  # the VDT aircraft has a battery of its own
                       practice_note=f'수직 비행과 순항, 배터리{known}', practice_note_en=f'Vertical flight and cruise. Battery charge is {known_en}')
    return answer


def with_the_new_modules(answer):
    new = [{'id': name, 'label': label, 'group': group, 'state': 'installed'} for name, label, group in NEW_MODULES]
    return {**answer, 'modules': sorted(answer['modules'] + new, key=lambda module: module['id'])}


THREE_PARTS = 'AAM is parted into 설계, 비행 시뮬레이션 and 운용 (the user on 2026-12-26, docs/adr/20261226_aam_frame.md)'
PROFILES = Path(__file__).resolve().parents[3] / 'solutions/aam/profiles'


def with_the_three_parts(answer):
    """Two entries more and other words in two, each as its profile says; the rest of the list and the way it is served stay."""
    rows = {row['id'] + row['domain']: row for row in answer['solutions']}
    for name in ('flight_design', 'flight_lab', 'flight_map', 'flight_sim'):
        profile = json.loads((PROFILES / name / 'solution.json').read_text(encoding='utf-8'))
        row = {key: value for key, value in profile.items() if key in ('domain', 'home_domain', 'order', 'label', 'line', 'icon', 'entry', 'default_mode', 'library')}
        stages = [{**stage, 'items': [{**item, 'state': 'ready'} for item in stage['items']]} for stage in profile['stages']]
        rows[name + profile['domain']] = {'home_domain': profile['domain'], **row, 'id': name, 'time': profile.get('time', ''), 'state': 'ready', 'blocking_modules': [], 'stages': stages, 'study_types': []}
    return {**answer, 'solutions': sorted(rows.values(), key=lambda row: (row['domain'], row['order'], row['id']))}


def with_the_entries_of_today(answer):
    return with_the_three_parts(with_the_new_modules(answer))


def with_the_page_of_today(body):
    """The first page is a file which the server fills in. Lines that are others in the file of today take the place of those of
    the reference; what the server puts into them, and every other line, is compared."""
    before, now = ((root / 'platform/web/index.html').read_text(encoding='utf-8').splitlines() for root in (REFERENCE, PROFILES.parents[2]))
    lines, at = body.decode('utf-8').splitlines(), 0
    for kind, a, b, c, d in difflib.SequenceMatcher(None, before, now, autojunk=False).get_opcodes():
        # Told by the line before it, since a block can be empty on the side of the reference.
        found = next((i for i in range(at, len(lines)) if a and lines[i] == before[a - 1] and lines[i + 1:i + 1 + b - a] == before[a:b]), None)
        if kind != 'equal' and found is not None:
            lines[found + 1:found + 1 + b - a] = now[c:d]
            at = found + d - c
    return '\n'.join(lines).encode('utf-8') + b'\n' * body.endswith(b'\n')


def wording():
    """The same list the walk through the screens uses, so that a text changed on purpose is written down once."""
    path = Path(__file__).resolve().parents[3] / 'tools/web_visualization/all_screens/wording.py'
    spec = importlib.util.spec_from_file_location('aerodt_wording', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


as_now = wording().as_now


# Checksums over texts of which one lost its middle dot: old one -> the one of today. The first is a flight plan, which
# holds such texts; `with_the_new_revision` adds those of a design report.
CHECKSUMS = {'15c89df03cbca8ba34d97d657f3857d513c141cb8ef0fbf8afd25e6abd50c3fa': 'b3a26b52007fe3f6cbc885bc2a15d1ac49d2d811072fa8d77b5de4d8bb385a8c'}
CITIES = Path(__file__).resolve().parents[3] / 'solutions/aam/integrated_operations/ui/planning/geography/korea_cities_20260701.json'


def with_the_new_revision(answer):
    """A snapshot names the checksum of the map of the cities, whose source text changed, and one over itself."""
    def checksum(value):
        return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()

    old = answer['revision']
    kept = {name: value for name, value in answer.items() if name not in ('revision', 'created_at')}
    if checksum(kept) != old:
        return answer  # the rule for it is another one now: let the comparison show it
    now = json.loads(as_now(json.dumps(kept, ensure_ascii=False)))
    now['boundary_sha256'] = checksum(json.loads(CITIES.read_text(encoding='utf-8')))
    CHECKSUMS[answer['boundary_sha256']], CHECKSUMS[old] = now['boundary_sha256'], checksum(now)
    return {**answer, **now, 'revision': CHECKSUMS[old]}


def with_commas(body):
    """The bytes of an answer, and whether something was changed in them. A ZIP or a Word file: member by member."""
    if body[:4] == b'PK\x03\x04':
        with zipfile.ZipFile(io.BytesIO(body)) as old:
            members = [(info, *with_commas(old.read(info))) for info in old.infolist()]
        if not any(changed for _, _, changed in members):
            return body, False
        texts, output = {info.filename: content for info, content, _ in members}, io.BytesIO()
        with zipfile.ZipFile(output, 'w') as new:
            for info, content, _ in members:
                if info.filename == 'manifest.json':  # size and checksum of every other member
                    names = json.loads(content)
                    content = json.dumps({name: {'bytes': len(texts[name]), 'sha256': hashlib.sha256(texts[name]).hexdigest()}
                                          for name in names}, ensure_ascii=False).encode()
                new.writestr(info, content)
        return output.getvalue(), True
    try:
        before = body.decode('utf-8')
    except UnicodeDecodeError:
        return body, False
    text = re.sub(r'\b[0-9a-f]{64}\b', lambda found: CHECKSUMS.get(found[0], found[0]), as_now(before))
    return (body, False) if text == before else (text.encode('utf-8'), True)


# (method, address): how the answer of the reference has to look now, and why.
CHANGED = {
    **{way: (with_the_rules_that_count, UNREAD) for way in (
        ('GET', '/api/decisions'), ('PATCH', '/api/decisions'), ('PUT', '/api/decisions'), ('POST', '/api/decisions/reset'),
        ('GET', '/api/operations/context/decisions'))},
    ('GET', '/api/v1/solutions'): (with_the_entries_of_today, f'{OWNERS}; {THREE_PARTS}'),
    ('POST', '/api/simulation/design-reports/snapshot'): (with_the_new_revision, 'the checksum of the map of the cities, whose source text has a comma now'),
    ('GET', '/openapi.json'): (without_the_screen, SCREEN),
    ('GET', '/api/v1/drone/config'): (with_the_cruise_by_hand, BY_HAND),
    ('GET', '/api/v1/drone/urban/detectors'): (without_four_detectors, 'four earlier detectors left the program on 2026-12-24 (REMOVED.md)'),
}


# An answer without content (204) carries nothing and names no kind of content. The reference sent the word null with it (repair of 2026-12-25).
def headers_now(status, headers):
    return {name: value for name, value in headers.items() if name != 'content-type'} if status == 204 else headers


# The status of a day says how often the disk refused lines of its files (repair of 2026-12-26). No story fills a disk.
RECORDED = re.compile(rb'("recording": ?\{"rows": ?\d+, ?"events": ?\d+, ?"scenario_id": ?"[^"]*")\}')


# The three predictions compared at once give the reason of the three, not a missing original (repair of 2026-12-26).
COMPARED = ('실행할 모델의 원본 구현과 입출력 검증 패키지를 먼저 준비해야 합니다.'.encode(),
            '모델 파일이 아직 들어와 있지 않습니다. tools/import_uam_prediction_models.py 로 한 번 옮기면 됩니다.'.encode())


# Names of pages in the script of the monitor, and why an own design is not flown by hand on the map (AAM in three parts, 2026-12-26).
# `~` is the middle dot, which the old program's own words still hold here.
RENAMED = [(before.replace('~', wording().DOT).encode(), now.encode()) for before, now in (
    ("flight:'단일 비행',vdt:'비행체 성능 시험',drone:'드론~AAM'", "flight:'계획 비행',vdt:'KP2 비행',drone:'비행 시뮬레이션'"),
    ('control_mode: 직접 조종하려면 드론 비행장을 선택하세요.', 'control_mode: 내 설계 기체는 자동 비행 전용'),
    ('배정받은 기체가 아닙니다. 다중 비행에서', '배정받은 기체가 아닙니다. 다수 비행에서'), ('순항은 단일 비행과 같은', '순항은 계획 비행과 같은'),
    ('다중 비행이(가)', '다수 비행이(가)'), ('단일 비행이(가)', '계획 비행이(가)'))]


def body_now(status, body):
    if body[:15].lower() == b'<!doctype html>' and b'id="home"' in body:
        return with_the_page_of_today(body)
    for before, now in RENAMED:
        body = body.replace(before, now)
    return b'' if status == 204 and body == b'null' else RECORDED.sub(rb'\1,"write_errors":0}', body.replace(*COMPARED))
