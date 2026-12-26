"""The KP-2 aircraft: set-up, controllers and tests by condition in the four steps of 설계; free, planned and shared flights in 비행 시뮬레이션."""
import json
import re
import time

from areas.aircraft_design import PAGES
from areas.single import plan
from flows import open_shelf, quiet, start_shelf
from steps import NotShown, Refused, numbers, scene

AREA = 'KP-2 desk'


def ready(t, step='model', craft='KP2A'):
    """설계 with one of the two given aircraft in the select, at one of its four steps."""
    t.open(PAGES[step])
    t.see('.fd-room', 120)
    t.until("() => document.querySelectorAll('.fd-library option').length > 2", 'the aircraft in the select', 120)
    if t.page.locator('.fd-library').input_value() != craft:  # the shapes of a new design, with which the very first visit begins, go by themselves
        t.page.locator('.fd-library').select_option(craft)
    t.until("() => document.querySelector('.fd-reference') && !document.querySelector('.fd-reference[data-waiting]') && !/불러오는 중/.test(document.querySelector('.fd-reference').innerText)",
            'the data of the aircraft', 120)
    t.until("() => !document.querySelector('.fd-shapes')", 'the shapes are gone', 20)
    t.settle()


def click_text(t, *names):
    for name in names:
        found = t.page.locator('button, [role=tab], a').filter(has_text=name).filter(visible=True).first
        if found.count():
            found.click()
            t.pause(.8)
            t.settle()
            return name
    raise NotShown('no button ' + ' or '.join(names))


def part(t, name):
    """시험 조건, 결과, 시험 목록 at the left end of step 4."""
    t.page.locator(f'.fd-line [data-part="{name}"]').click()
    t.pause(.8)
    t.settle()


def enter_free(t, craft='KP2A'):
    """From the shelf of 비행 시뮬레이션 straight into the flight room."""
    open_shelf(t, 'free', craft)
    start_shelf(t)
    t.see('.drs-studio', 180)
    quiet(t)


@scene('vehicle.setup', 'vehicle.controllers', 'vehicle.tuning')
def setup(t):
    t.start()
    with t.step('vehicle.setup') as s:
        ready(t, 'shape')
        s.fact('steps', t.lines('.fd-step'))
        s.fact('measures', t.lines('.fd-fixed .vdt-specs > div, .fd-fixed .fd-table tr')[:30])
        s.expect(t.drawn('.fd-fixed .fd-orbit canvas') > 5, 'the fixed shape in 3D')
        s.picture('shape')
        ready(t, 'model')
        s.fact('parts', t.lines('.vdt-sections button, .vdt-overview__entry'))
        s.expect(len(s.facts['parts']) == 6, 'six parts of the model')
        heights = t.page.evaluate("""() => {
          const parts = [...document.querySelectorAll('.vdt-sections button')].filter(part => part.checkVisibility());
          const heights = parts.map(part => {part.click(); return Math.round(part.getBoundingClientRect().height);});
          parts[0].click();
          return heights;
        }""")
        s.expect(max(heights) < 60, 'the row of parts keeps its height above a short part')
        s.note('values', t.lines('.fs-root dd, .fs-root td')[:24])
        s.picture('model')
        path = t.download(lambda: click_text(t, '설정 내보내기', '내보내기'))
        s.fact('file', path.suffix)
        s.fact('content', json.loads(path.read_text(encoding='utf-8')))
        s.expect(s.facts['content'], 'a file with the set-up')
        wrong = t.folder / 'files/wrong.json'
        wrong.write_text('{"not": "an aircraft"}', encoding='utf-8')
        with t.page.expect_file_chooser() as chooser:
            click_text(t, '설정 가져오기', '가져오기')
        chooser.value.set_files(str(wrong))
        t.pause(2)
        s.fact('wrong file', [x for x in t.texts() if any(w in x for w in ('오류', '아님'))][:3])
        s.picture('wrong')
        s.expect(s.facts['wrong file'], 'a wrong file is refused in words')
    with t.step('vehicle.controllers') as s:
        ready(t, 'control')
        t.see('.fs-ctl', 60)
        s.fact('texts', [x for x in t.texts() if '제어기' in x][:8])
        choice = t.page.locator('.fd-desk select').filter(visible=True)
        s.fact('controllers', choice.first.locator('option').all_text_contents() if choice.count() else [])
        s.expect(t.has_text('자동 튜닝') and '기본 제어기' in s.facts['controllers'], 'the controllers of the aircraft')
        s.picture()
    with t.step('vehicle.tuning') as s:
        form = t.page.locator('.fs-tune')
        s.fact('choices', form.locator('button').evaluate_all('nodes => nodes.map(n => n.textContent.trim()).filter(Boolean)'))
        s.picture('form')
        form.locator('button').filter(has_text='튜닝 시작').first.click()
        t.until("() => /튜닝 중|개선|탐색/.test(document.querySelector('.fs-tune').innerText)", 'the tuning runs', 60)
        t.pause(3)
        s.note('state', [x for x in t.lines('.fs-tune *') if any(w in x for w in ('개선', '남은', '%'))][:6])
        s.picture('running')
        stop = form.locator('button').filter(has_text='중단')
        if stop.count():
            stop.first.click()
        t.until("() => [...document.querySelectorAll('.fs-tune button')].some(b => /다시 튜닝|튜닝 시작/.test(b.textContent))", 'the tuning ends', 240)
        s.fact('after the stop', t.has_text('자동 튜닝'))
        s.expect(s.facts['after the stop'], 'the tuning stops')
        s.picture('ended')


READING = "[...document.querySelectorAll('.drs-studio .drs-glass')].map(n => n.innerText.replace(/\\s+/g, ' ')).find(x => /지상고/.test(x)) ?? ''"
HEIGHT = f'parseFloat(({READING}).match(/지상고 (-?[\\d.]+)/)?.[1] ?? 0)'
SPEED = f'parseFloat(({READING}).match(/지상 속도 (-?[\\d.]+)/)?.[1] ?? 0)'


def readings(t):
    """Height over the ground, speed and battery as the strip at the bottom of the flight room shows them."""
    text = t.page.evaluate(f'() => {READING}')
    return {name: float(value) for name, value in re.findall(r'(지상고|지상 속도|배터리)\D*(-?[\d.]+)', text)}


def drive_to(t, name, arrived, seconds=240):
    """Over the deck with the arrow keys, as the sentence on the panel says: an arrow for the direction, the way left."""
    t.button(name).click()
    t.until("() => /직접 지상 조종/.test(document.querySelector('.drs-studio').innerText)", 'the aircraft can be driven', 60)
    end, down, since = time.time() + seconds, None, time.time()
    try:
        while time.time() < end:
            said = t.page.evaluate("() => document.querySelector('.drs-gate')?.innerText ?? ''")
            if arrived in said or t.button('주차 완료').count() and t.button('주차 완료').is_enabled():
                return
            if '놓고 정지' in said:
                wanted = None
            elif '반대로' in said:
                wanted = 'ArrowDown'
            else:
                wanted = {'↶': 'ArrowLeft', '↷': 'ArrowRight', '↓': 'ArrowLeft'}.get(next((c for c in said if c in '↑↓↶↷'), ''), 'ArrowUp')
            if wanted != down or (down and ' 0.0 m/s' in said and time.time() - since > 3):  # a key held too early is not heard
                if down:
                    t.page.keyboard.up(down)
                if wanted:
                    t.page.keyboard.down(wanted)
                down, since = wanted, time.time()
            t.pause(.15)
    finally:
        if down:
            t.page.keyboard.up(down)
    raise NotShown('the aircraft does not arrive: ' + said.replace('\n', ' ')[:120])


def fly_out(t, s):
    """The flight room from its set-up to the air: nobody aboard, over the deck by hand, take-off, up and forward."""
    start = t.page.locator('.drs-side-foot .adt-btn--primary, #drone-start').filter(visible=True).first
    start.wait_for(timeout=120000)
    t.until("() => {const b = [...document.querySelectorAll('.drs-side-foot .adt-btn--primary, #drone-start')].find(n => n.checkVisibility()); return b && !b.disabled}", 'the aircraft is ready', 180)
    s.fact('passengers', t.page.get_by_label('탑승 인원').locator('option').all_text_contents())
    t.page.get_by_label('탑승 인원').select_option('0')  # nobody boards: the way to the FATO is free at once
    s.picture('ready')
    start.click()
    t.until("() => document.querySelector('.drs-studio[data-flight=active]')", 'the flight begins', 120)
    t.pause(2)
    s.picture('gate')
    drive_to(t, 'FATO로 직접 조종', '이륙 가능')
    s.picture('pad')
    t.page.keyboard.press('Space')
    t.until(f'() => {HEIGHT} > 6', 'the aircraft climbs', 90)
    t.until("() => !/이륙 중/.test(document.querySelector('.drs-studio').innerText)", 'the take-off ends', 90)
    t.pause(2)
    before = readings(t)
    t.page.keyboard.down('w')
    t.until(f'low => {HEIGHT} > low + 15', 'W lifts the aircraft', 60, before['지상고'])
    t.page.keyboard.up('w')
    t.page.keyboard.down('ArrowUp')
    t.until(f'() => {SPEED} > 4', 'the arrow moves it forward', 60)
    t.page.keyboard.up('ArrowUp')
    s.note('before, after', [before, readings(t)])
    s.expect(before['배터리'] >= readings(t)['배터리'] > 50, 'the battery is used')
    s.expect(t.drawn('.drs-studio canvas') > 25, 'the aircraft over the city')
    s.picture('flying')


def analysis(t):
    """비행 데이터 분석 of the flight room."""
    if not t.page.locator('.vdt-lab-close').filter(visible=True).count():
        t.page.locator('button').filter(has_text='컨트롤').filter(visible=True).last.click()
        t.pause(.6)
        t.page.locator('[data-flight-menu="data"]').filter(visible=True).first.click()
        t.pause(.6)
        t.page.locator('#vdt-instruments').click()
        t.see('.vdt-lab-close', 20)


def lab_tab(t, name):
    t.page.locator('.vdt-lab [role=tab], .vdt-lab button').filter(has_text=re.compile(f'^\\s*{name}\\s*$')).filter(visible=True).first.click()
    t.pause(.8)


@scene('vehicle.together')
def together(t):
    """동시 접속 비행 with two visitors: a gate for each of them, both named to both, and the one on the ground is told where the other flies."""
    t.start()
    heard = {'peers': []}

    def listen(socket):
        if socket.url.split('?')[0].endswith('/vdt/together'):
            socket.on('framereceived', lambda text: heard.update(json.loads(text)) if '"peers"' in text[:200] else None)

    def enter(one, name):
        one.page.on('websocket', listen) if one is t else None
        open_shelf(one, 'together', 'KP2A')
        one.page.locator('[data-nickname]').fill(name)
        start_shelf(one)
        one.see('.drs-studio', 180)
        one.until("() => {const b = [...document.querySelectorAll('.drs-side-foot .adt-btn--primary, #drone-start')].find(n => n.checkVisibility()); return b && !b.disabled}", 'the aircraft is ready', 240)

    def room(one):
        return one.page.evaluate("() => {const row = document.querySelector('.drs-together'); return [row?.innerText.replace(/\\s+/g, ' ') ?? '', row?.title ?? '']}")

    with t.step('vehicle.together') as s, t.second_visitor() as other:
        enter(t, '첫째')
        enter(other, '둘째')
        t.page.get_by_label('탑승 인원').select_option('0')
        t.page.locator('.drs-side-foot .adt-btn--primary, #drone-start').filter(visible=True).first.click()
        t.until("() => document.querySelector('.drs-studio[data-flight=active]')", 'the flight begins', 120)
        for one in (t, other):
            one.until("() => /2명/.test(document.querySelector('.drs-together')?.innerText ?? '')", 'two are in the room', 60)
        t.pause(2)
        rooms = [room(t), room(other)]
        s.note('rooms', rooms)
        s.expect(all('첫째' in names and '둘째' in names for _, names in rooms), 'both are named to both')
        first = [dict(row) for row in heard['peers']]
        s.expect(len(first) == 1, 'the first is told where the second stands')
        s.picture('gates')
        with other.step('the second flies') as flown:
            fly_out(other, flown)
        s.expect(flown.facts and not flown.failed, 'the second flies: ' + '; '.join(flown.failed))
        after = [dict(row) for row in heard['peers']]
        s.note('told before, after', [first, after])
        s.expect(after and after[0]['pose']['altitude_m'] > 10, 'the first is told how high the second flies')
        s.picture('one flies')
        s.expect(t.drawn('.drs-studio canvas') > 25, 'the deck and the other aircraft')


@scene('vehicle.free', 'drone.hand_tilt', 'drone.data', 'drone.signals', 'drone.own_controller', 'vehicle.planned')
def flights(t):
    t.start()
    with t.step('vehicle.free') as s:
        enter_free(t)
        fly_out(t, s)
    with t.step('drone.hand_tilt') as s:
        analysis(t)
        lab_tab(t, '제어기 설정')
        s.fact('presets', t.lines('.vdt-presets button'))
        field = t.page.get_by_label('전방 틸트, 수직 기준', exact=False).filter(visible=True).first
        field.scroll_into_view_if_needed()
        field.fill('20')
        t.button('틸트 적용').click()
        t.pause(6)
        lab_tab(t, '비행 상태')
        said = t.texts()
        s.note('lines', [x for x in said if '°' in x][:16])
        s.picture('twenty')
        s.expect(any(18 <= n <= 22 for x in said if '°' in x for n in numbers(x)), 'the rotors stand at 20 degrees')
        lab_tab(t, '제어기 설정')
        t.button('수직 0°').click()
        t.pause(5)
        t.button('자동 틸트').click()
        t.pause(1)
    with t.step('drone.data') as s:
        for name in ('그래프', '비행 상태', '공력과 착륙', '모터와 전력'):
            lab_tab(t, name)
            t.pause(1.5)
            lines = t.lines('.vdt-lab *')
            s.fact(name, sorted({x for x in t.lines('.vdt-lab dt, .vdt-lab label, .vdt-lab th, .vdt-lab h3') if not any(c.isdigit() for c in x)}))
            s.expect(numbers(' '.join(t.texts())), f'values under {name}')
            s.picture({'그래프': 'graphs', '비행 상태': 'state', '공력과 착륙': 'air', '모터와 전력': 'motors'}[name])
        lab_tab(t, '그래프')
        s.expect(t.page.locator('.vdt-lab canvas, .vdt-lab svg path').count() > 3, 'the graphs of the flight')
    with t.step('drone.signals') as s:
        lab_tab(t, '센서와 신호')
        search = t.page.get_by_label('속성 이름 검색').filter(visible=True).first
        search.scroll_into_view_if_needed()
        search.fill('altitude')
        t.pause(.5)
        names = t.page.get_by_label('동역학 속성').locator('option').all_text_contents()
        s.fact('signals with this word', names)
        s.expect(names, 'signals of the dynamics')
        t.button('신호 추가').click()
        t.pause(2)
        chosen = t.lines('.vdt-watch-row code')
        s.fact('chosen', chosen)
        s.expect(chosen == names[:1], 'the signal stands in the list')
        t.button('그래프에 추가').click()
        t.pause(2)
        s.picture('graph')
        lab_tab(t, '센서와 신호')
        t.page.locator('.vdt-watch-row button').filter(has_text='제거').first.click()
        t.pause(1)
        s.expect(not t.page.locator('.vdt-watch-row').count(), 'and leaves it again')
    with t.step('drone.own_controller') as s:
        lab_tab(t, '제어기 설정')
        save = t.button('설계 저장')
        save.scroll_into_view_if_needed()
        path = t.download(lambda: save.click())
        design = json.loads(path.read_text(encoding='utf-8'))
        s.fact('design', design)
        name = next(iter(design['gains']))
        field = t.page.locator(f'.vdt-lab input[name="{name}"]').first
        wanted = design['gains'][name] * 1.1
        path.write_text(json.dumps({**design, 'gains': {**design['gains'], name: wanted}}), encoding='utf-8')
        with t.page.expect_file_chooser() as chooser:
            t.button('설계 열기').click()
        chooser.value.set_files(str(path))
        t.pause(1)
        s.expect(abs(float(field.input_value()) - wanted) < 1e-9, 'the gains of the file stand in the fields')
        t.button('이득 적용').click()
        t.pause(3)
        s.fact('after the change', [x for x in t.texts() if '적용' in x][:6])
        s.expect(not any('실패' in x or '거부' in x for x in t.texts()), 'the aircraft takes the gains')
        t.button('기본값 적용').click()
        t.pause(1)
    with t.step('vehicle.planned') as s:
        # The page 비행 조건 of 비행 시뮬레이션; single.plan flies it.
        s.fact('from, to', plan(t))
        s.fact('fields', t.page.locator('[data-plan-field]').evaluate_all('nodes => nodes.map(n => n.dataset.planField)'))
        s.fact('expected', t.lines('.pf-measures dt, .pf-measures dd'))
        t.page.locator('[data-plan-field=aircraft]').select_option(label='Joby S4')
        t.pause(1)
        t.until("before => {const now = document.querySelector('.pf-measures')?.textContent ?? ''; return /\\d/.test(now) && now !== before}",
                'the expected flight of another aircraft', 90, ''.join(s.facts['expected']))
        t.settle(60)
        s.fact('expected with another aircraft', t.lines('.pf-measures dt, .pf-measures dd'))
        s.expect(s.facts['expected'] != s.facts['expected with another aircraft'], 'the forecast follows the aircraft')


def gate_step(t, name, until, seconds=120):
    """One button of the panel of the gate, and the sentence that follows it."""
    t.until("name => {const b = [...document.querySelectorAll('.drs-gate button')].find(n => n.checkVisibility() && n.textContent.trim() === name); return b && !b.disabled}", name, seconds, name)
    t.page.locator('.drs-gate button').filter(has_text=re.compile(f'^\\s*{name}\\s*$')).filter(visible=True).first.click()
    t.until("words => words.some(w => (document.querySelector('.drs-studio').innerText).includes(w))", f'after {name}: {until}', seconds, list(until))
    return t.page.evaluate("() => document.querySelector('.drs-gate').innerText.replace(/\\s+/g, ' ').replace(/\\d+초/g, '')")


@scene('drone.gate')
def turnaround(t):
    """Two people board, the aircraft flies up and lands again, goes back to its gate, they leave it, it is charged."""
    t.start()
    with t.step('drone.gate') as s:
        enter_free(t)
        t.until("() => {const b = [...document.querySelectorAll('.drs-side-foot .adt-btn--primary, #drone-start')].find(n => n.checkVisibility()); return b && !b.disabled}", 'the aircraft is ready', 180)
        t.page.get_by_label('탑승 인원').select_option('2')
        t.page.locator('.drs-side-foot .adt-btn--primary, #drone-start').filter(visible=True).first.click()
        t.until("() => document.querySelector('.drs-studio[data-flight=active]')", 'the flight begins', 120)
        s.fact('boarding', gate_step(t, '승객 탑승', ('탑승 중',)))
        t.pause(5)
        s.picture('boarding')
        t.until("() => /탑승 완료/.test(document.querySelector('.drs-studio').innerText)", 'both are aboard', 180)
        s.fact('aboard', re.findall(r'탑승 \d+ / \d+', t.page.evaluate("() => document.querySelector('.drs-gate').innerText")))
        drive_to(t, 'FATO로 직접 조종', '이륙 가능')
        t.page.keyboard.press('Space')
        t.until(f'() => {HEIGHT} > 6', 'the aircraft climbs', 90)
        t.until("() => [...document.querySelectorAll('button')].some(n => /자동 착륙/.test(n.textContent) && n.checkVisibility() && !n.disabled)", 'the landing is offered', 90)
        t.pause(3)
        t.button('자동 착륙').click()
        t.until("() => /게이트로 직접 조종/.test(document.querySelector('.drs-studio').innerText)", 'the aircraft stands on the FATO', 180)
        s.picture('landed')
        drive_to(t, '게이트로 직접 조종', '주차 완료')
        t.pause(1)
        if t.button('주차 완료').count():
            t.button('주차 완료').click()
        for _ in range(12):  # whatever the panel offers next: leaving, charging
            t.pause(4)
            button = t.page.locator('.drs-gate button').filter(visible=True).first
            name = button.inner_text().strip() if button.count() else ''
            if name and name not in s.facts.setdefault('at the gate again', []):
                s.facts['at the gate again'].append(name)
            if name and button.is_enabled():
                button.click()
            if name == '충전 요청':
                break
        s.expect('충전 요청' in s.facts['at the gate again'], 'charging is offered')
        first, end = readings(t)['배터리'], time.time() + 120
        while readings(t)['배터리'] <= first and time.time() < end:
            t.pause(2)
        s.note('battery', [first, readings(t)['배터리']])
        s.expect(readings(t)['배터리'] > first, 'the charge rises')
        s.picture('charging')


@scene('vehicle.tests', 'vehicle.results', 'vehicle.result_files', 'vehicle.delete_test')
def tests(t):
    t.start()
    with t.step('vehicle.tests') as s:
        ready(t, 'check')
        s.fact('parts', t.lines('.fd-line [data-part]'))
        s.fact('profile', t.lines('.fs-phase')[:12])
        s.expect(t.drawn('.fs-root') > 12, 'the picture of the flight path')
        s.picture('conditions')
        choice = t.page.locator('#data, [data-value="data"]').filter(visible=True).first
        if choice.count():
            choice.click()
        name = t.page.get_by_label('시험 이름').filter(visible=True).first
        name.scroll_into_view_if_needed()
        name.fill('투어 시험')
        s.picture('start')
        click_text(t, '시험 시작')
        t.until("() => document.querySelector('.fs-results__body') && !/계산 중 \\d+건/.test(document.querySelector('.fs-root').innerText)", 'the test is calculated', 900)
        t.settle()
        s.note('texts', [x for x in t.texts() if any(w in x for w in ('통과', '실패', '완료'))][:8])
        s.fact('passed', t.has_text('통과'))
        s.fact('mark', t.page.locator('.fd-step').nth(3).get_attribute('data-mark'))
        s.expect(s.facts['mark'] == 'done', 'the step is marked as done')
    with t.step('vehicle.results') as s:
        ready(t, 'check')
        part(t, 'list')
        t.until("() => [...document.querySelectorAll('.fs-recent__row')].some(n => n.innerText.includes('투어 시험'))", 'the test in the list', 60)
        s.picture('list')
        t.page.locator('.fs-recent__row').filter(has_text='투어 시험').first.click()
        t.pause(2)
        t.settle(60)
        s.fact('figures', t.lines('.fs-root .fs-metric, .fs-root dt')[:24])
        s.picture('figures')
        click_text(t, '그래프 분석')
        t.settle(60)
        s.fact('graphs', t.page.locator('.fs-root svg path, .fs-root canvas').count() > 0)
        s.expect(s.facts['graphs'], 'graphs of the flight')
        s.picture('graphs')
    with t.step('vehicle.result_files') as s:
        fold = t.page.locator('.fs-root details.fs-files').filter(visible=True).first
        for name in ('요약 CSV', '시간별 데이터 CSV', '선택 시험 CSV', '전체 데이터 저장'):
            if not fold.evaluate('n => n.open'):
                fold.locator('summary').click()
                t.pause(.5)
            button = fold.locator('button').filter(has_text=name).first
            if button.count() and button.is_enabled():
                try:
                    path = t.download(lambda: button.click())
                    s.fact(name, path.read_text(encoding='utf-8-sig')[:200].splitlines()[0][:120])
                except Refused:
                    s.fact(name, 'refused')
        s.expect(len(s.facts) >= 3, 'the files of a test')
    with t.step('vehicle.delete_test') as s:
        button = t.page.locator('.fs-root button').filter(has_text='시험 삭제').filter(visible=True).first
        if not button.count():
            t.page.locator('.fs-root summary').filter(has_text='결과 관리').filter(visible=True).first.click()
            t.pause(.5)
        button.click()
        t.pause(1)
        confirm = t.page.locator('.fd-ask button, .fs-sheet button').filter(has_text='삭제').filter(visible=True).first
        s.fact('question', t.lines('.fd-ask, .fs-sheet--ask'))
        s.picture('question')
        if confirm.count():
            confirm.click()
        t.until("() => !document.querySelector('.fs-root')?.innerText.includes('투어 시험')", 'the page leaves the test', 40)
        t.settle()
        ready(t, 'check')
        s.expect(t.page.locator('.fd-line [data-part="list"]').is_disabled(), 'no test, so no list')
