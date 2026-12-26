"""Cockpit and flight by hand: one aircraft of a small day belongs to the user."""
import re
from flows import act, camera, clock, fleet, hold_day, play, runs, select, small_day, speed, wait_flying
from steps import scene

AREA = 'Cockpit'
SEATED = "() => globalThis.aerodtDiagnostics.globe.cockpit?.active"
OWN = """() => {const c = globalThis.aerodtDiagnostics.globe.cockpit, e = c?.globe.items.get(c.entityId)?.entity;
  return e ? {phase: e.flight_phase, height: Math.round(e.altitude_m * 10) / 10, heading: Math.round(e.heading_deg), lat: e.latitude_deg, lon: e.longitude_deg, speed: e.speed_mps} : null}"""


def own(t):
    return t.page.evaluate(OWN)


def dock(t):
    return t.lines('.cockpit-dock button, [class*="cockpit-dock"] button, .cockpit-operation-controls button')


def hold_key(t, key, seconds):
    t.page.keyboard.down(key)
    t.pause(seconds)
    t.page.keyboard.up(key)


def far(a, b):
    return abs(a['lat'] - b['lat']) * 111000 + abs(a['lon'] - b['lon']) * 88000 + abs(a['height'] - b['height'])


def ask_one_aircraft(t):
    """직접 조종할 기체 in the conditions: one aircraft, any."""
    if not t.page.locator('#demand-manual-want').is_visible():
        more = t.page.locator('.sim-advanced-settings:not([open]) > summary')
        if more.count():
            more.first.click()
            t.pause(.3)
        if not t.page.locator('#demand-manual-want').is_visible():
            t.page.locator('.dm-head', has_text='수동 비행').filter(visible=True).first.click()
            t.pause(.3)
    want = t.page.locator('#demand-manual-want')
    want.scroll_into_view_if_needed()
    if want.evaluate('n => n.tagName') == 'SELECT':
        want.select_option(index=1)
    elif want.get_attribute('type') in ('checkbox', 'radio'):
        want.check()
    elif want.evaluate('n => n.tagName') == 'INPUT':
        want.fill('1')
        want.press('Tab')
    else:
        want.click()
    t.pause(.5)


def pick(t, name):
    """One of the two choices of the window 수동 조종; the joystick brings a window of its own."""
    t.until("name => [...document.querySelectorAll('.cockpit-pick')].some(n => n.textContent.includes(name) && n.checkVisibility() && !n.disabled)", f'{name} can be changed', 40, name)
    t.page.locator('.cockpit-pick', has_text=name).filter(visible=True).first.click()
    t.pause(1.2)
    if t.button('조이스틱 설정 닫기').count():
        t.press('조이스틱 설정 닫기')
        t.pause(.5)
    return t.page.locator('.cockpit-pick', has_text=name).first.inner_text().replace('\n', ' ')


@scene('manual.assign', 'manual.psu', 'manual.pause', 'manual.fly', 'manual.stick_mouse', 'manual.hold', 'manual.autopilot',
       'manual.release', 'account.flight_log')
def by_hand(t):
    t.start()
    with t.step('manual.assign') as s:
        small_day(t, before=ask_one_aircraft, run=False)
        if not t.page.evaluate(SEATED):
            play(t)
        t.until(SEATED, 'the cockpit opens by itself', 240)
        t.pause(5)
        s.fact('buttons', dock(t))
        s.note('aircraft', own(t))
        s.fact('speed', t.page.locator('#scenario-speed-requested').text_content())
        s.expect(t.drawn('#globe canvas') > 25, 'the view out of the cockpit')
    with t.step('manual.psu') as s:
        if t.page.locator('#scenario-play, #scenario-mini-play').filter(visible=True).count():
            play(t)  # the day waits until the pilot sits
        runs(t)
        t.pause(1)
        s.fact('steps', t.lines('.cockpit-psu-steps li'))
        s.fact('buttons', t.lines('.cockpit-mfd-actions button, [class*="cockpit-psu"] button'))
        first = t.page.locator('button', has_text='이동 요청').filter(visible=True).first
        t.until("() => [...document.querySelectorAll('button')].some(n => n.textContent.includes('이동 요청') && n.checkVisibility() && !n.disabled)", 'the request for the departure can be made', 150)
        first.dispatch_event('click')  # it lies on a display that moves with the picture
        t.pause(4)
        s.note('answer', t.lines('.cockpit-psu-directive, .cockpit-psu-prompt'))
        s.expect(s.notes['answer'] and any(s.notes['answer']), 'an answer of the PSU')
        early = t.page.locator('button', has_text='이륙 보고').filter(visible=True).first
        if early.count():
            s.fact('early report possible', early.is_enabled())
    with t.step('manual.pause') as s:
        hold_day(t)
        for _ in range(8):  # the last pictures before the pause may come late on a busy computer
            held, stood = clock(t), own(t)
            t.pause(2)
            if clock(t) == held:
                break
        s.expect(clock(t) == held, 'the day stands still')
        s.expect(far(own(t), stood) < .5, 'the aircraft stands still')
        play(t)
        s.note('clock', runs(t))
    with t.step('manual.fly') as s:
        import time
        end = time.time() + 240  # The permissions of the day come at their own time.
        lift = None
        while time.time() < end:
            for name in ('출발 요청', '이륙 요청', '이륙 보고'):
                button = t.page.locator('button', has_text=name).filter(visible=True).first
                if button.count() and button.evaluate_all('found => found.length && !found[0].disabled'):  # The day may take it away at any moment.
                    try:
                        button.click(timeout=2000)
                    except Exception:
                        continue
                    t.pause(1)
            hold_key(t, 'w', 2)
            now = own(t)
            lift = lift or now
            if now['height'] > lift['height'] + 15:
                break
        s.note('start, now', [lift, own(t)])
        s.expect(own(t)['height'] > lift['height'] + 15, 'W lifts the aircraft')
        before = own(t)
        hold_key(t, 'ArrowUp', 4)
        middle = own(t)
        hold_key(t, 'e', 3)
        after = own(t)
        s.fact('forward', far(middle, before) > 3)
        s.fact('turns', abs((after['heading'] - middle['heading'] + 180) % 360 - 180) > 3)
        s.expect(s.facts['forward'], 'the arrow moves it forward')
        s.expect(s.facts['turns'], 'E turns it')
    with t.step('manual.stick_mouse') as s:
        if t.button('조작 패널 열기').count():
            t.press('조작 패널 열기')
            t.pause(1)
        said = [pick(t, '입력') for _ in range(3)]
        s.fact('inputs', said)
        s.expect(len(set(said)) >= 2, 'the input changes')
        s.picture()
    with t.step('manual.hold') as s:
        s.fact('states', [pick(t, '비행 상태') for _ in range(3)])
        first = own(t)
        t.pause(6)
        s.note('drift in 6 s', round(far(own(t), first), 1))
    with t.step('manual.autopilot') as s:
        button = t.page.locator('button').filter(has_text='AP').filter(visible=True).first
        s.fact('button', button.count() > 0)
        if button.count():
            s.note('says', button.inner_text())
            if button.is_enabled():
                button.click()
                t.pause(8)
                s.note('after', own(t))
                s.picture()
                button.click()
        else:
            s.expect(any('자동' in x for x in dock(t)), 'a way to switch the autopilot on')
    with t.step('manual.release') as s:
        leave = t.page.locator('.manual-exit, button[aria-label*="종료"], button:has-text("조종 종료")').filter(visible=True).first
        leave.click()
        t.pause(1)
        confirm = t.page.locator('dialog[open], [role=alertdialog]').get_by_role('button').filter(has_not_text='취소').last
        if confirm.count():
            s.fact('question', t.lines('dialog[open] button, [role=alertdialog] button'))
            confirm.click()
        t.until("() => !globalThis.aerodtDiagnostics.globe.cockpit?.active", 'the seat is given back', 60)
        t.pause(3)
        s.fact('aircraft goes on', len(fleet(t)) > 0)
        s.note('clock', runs(t))
    with t.step('account.flight_log') as s:  # the account page offers the last flight by hand of this sign-in
        t.end_open_day()
        t.open('account')
        t.settle()
        for _ in range(10):  # the list of flights is written a moment after the flight
            if t.page.locator('#recent').is_visible():
                break
            t.page.locator('#refresh').click()
            t.pause(2)
        path = t.download(lambda: t.see('#recent').click())
        rows = path.read_text(encoding='utf-8-sig').splitlines()
        s.fact('columns', rows[0].split(',') if rows else [])
        s.expect(len(rows) > 2, 'rows of the flight')


@scene('map.radar', 'map.camera', 'map.camera_ai', 'map.intruder', 'map.trajectory')
def windows(t):
    """The windows of one aircraft. In a day only the strip of the aircraft flown by hand has their buttons."""
    t.start()
    small_day(t, before=ask_one_aircraft, run=False)
    if not t.page.evaluate(SEATED):
        play(t)
    t.until(SEATED, 'the cockpit opens by itself', 240)
    t.pause(4)
    with t.step('map.radar') as s:
        act(t, 'radar')
        t.see('.risk-radar', 30)
        t.until("() => !/대기|준비|불러/.test(document.querySelector('.risk-status')?.textContent ?? '대기')", 'the radar answers', 60)
        t.pause(3)
        s.note('status', t.text('.risk-status'))
        s.note('neighbours', t.page.locator('.risk-track').count())
        s.expect(t.drawn('.risk-radar') > 3, 'the radar is drawn')
        t.page.keyboard.press('Escape')
        t.pause(1)
    with t.step('map.camera') as s:
        act(t, 'camera')
        t.see('.aircraft-camera-panel', 30)
        t.pause(4)
        s.fact('sides', t.lines('.aircraft-camera-panel .ac-direction'))
        t.until("() => [...document.querySelectorAll('.aircraft-camera-panel canvas, .aircraft-camera-panel video, .aircraft-camera-panel img')].some(c => c.checkVisibility() && c.clientWidth > 40)", 'a picture', 40)
        for index in range(min(5, t.page.locator('.aircraft-camera-panel .ac-direction').count())):
            t.page.locator('.aircraft-camera-panel .ac-direction').nth(index).click()
            t.pause(1.5)
            s.expect(t.drawn('.aircraft-camera-panel') > 12, f'picture {s.facts["sides"][index]}')
    with t.step('map.camera_ai') as s:
        ai = t.page.locator('.aircraft-camera-panel .ac-ai').first
        covered = "n => {const r = n.getBoundingClientRect(); return !n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))}"
        s.fact('the button lies under another one', ai.evaluate(covered))
        # 기체 찾기 can stand over it and the window cannot be pulled away with the mouse: the press goes to the button itself.
        ai.dispatch_event('click')
        t.pause(1)
        t.until("() => !/준비|연결 중|불러/.test(document.querySelector('.ac-status')?.textContent ?? '')", 'the recognition answers', 90)
        t.pause(4)
        s.note('status', t.text('.ac-status'))
        s.fact('on', ai.get_attribute('aria-pressed') or ai.get_attribute('aria-checked') or ai.inner_text())
        s.picture()
        s.expect(not re.search('없습니다|오류|실패', t.text('.ac-status') or ''), 'an answer of the recognition, not its excuse')
        ai.dispatch_event('click')
        t.pause(1)
        s.fact('off', ai.get_attribute('aria-pressed') or ai.get_attribute('aria-checked') or ai.inner_text())
    with t.step('map.intruder') as s:
        button = t.page.locator('.ac-intruder, button:has-text("장애물 출현")').filter(visible=True).first
        button.click()
        t.pause(4)
        s.fact('button', button.inner_text())
        s.fact('object on the map', t.page.evaluate("() => [...globalThis.aerodtDiagnostics.globe.entityScene.items.values()].some(i => /intruder|obstacle/i.test(i.entity.entity_id + i.entity.kind)) || Boolean(globalThis.aerodtDiagnostics.globe.intruder ?? globalThis.aerodtDiagnostics.globe.intruders)"))
        s.picture()
        close = t.page.locator('.aircraft-camera-panel').get_by_role('button', name='닫기').first
        if close.count():
            close.click()
    with t.step('map.trajectory') as s:
        act(t, 'expand')
        t.page.locator('summary').filter(has_text='위치 및 데이터').filter(visible=True).first.wait_for(timeout=60000)
        t.pause(1)
        s.note('values', t.lines('.selection-readouts dd'))
        s.fact('fields', t.lines('.selection-readouts dt'))
        way = t.page.locator('summary').filter(has_text='계산 경로').filter(visible=True)  # only for an aircraft with a calculated way
        s.fact('a way to show', way.count() > 0)
        for fold in (way, t.page.locator('summary').filter(has_text='위치 및 데이터').filter(visible=True)):
            if fold.count():
                fold.first.click()
                t.pause(.5)
        s.fact('details', t.lines('.selection-fields dt'))
        s.expect(s.facts['details'] and s.facts['fields'], 'the details of the aircraft with its way')
        s.picture('details')


@scene('cockpit.views', 'cockpit.instruments', 'cockpit.fascia', 'cockpit.cameras', 'cockpit.deck_walk')
def seat(t):
    t.start()
    small_day(t)
    speed(t, 10)
    aircraft = wait_flying(t, model='kp2a')
    speed(t, 1)
    select(t, aircraft['id'])
    with t.step('cockpit.views') as s:
        act(t, 'cockpit')
        t.until(SEATED, 'the seat is taken', 180)  # the program itself waits for the full model first
        t.until("() => document.querySelector('.kp2-face .kp2-hit')?.getClientRects().length", 'the panel', 60)
        t.pause(4)
        s.picture('seat')
        # The cabin and its seats are offered in a single flight only: areas/single.py sits down there.
        if not t.page.evaluate(SEATED):
            act(t, 'cockpit')
            t.until(SEATED, 'back in the seat', 60)
        t.pause(2)
    with t.step('cockpit.instruments') as s:
        read = """() => {const p = globalThis.aerodtDiagnostics.globe.cockpit.panel; return p ? {units: p.units, headingUp: p.headingUp, page: p.propulsion?.page ?? null} : null}"""
        s.fact('panel', t.page.evaluate(read))
        for knob in ('units', 'hdg', 'epu', 'dim'):
            hit = t.page.locator(f'.kp2-face .kp2-hit[data-knob="{knob}"]').first
            if hit.count():
                hit.dispatch_event('click')
                t.pause(1)
        s.fact('after', t.page.evaluate(read))
        s.expect(s.facts['panel'] != s.facts['after'], 'the switches of the panel answer')
        s.picture()
    with t.step('cockpit.cameras') as s:
        state = "() => {const p = globalThis.aerodtDiagnostics.globe.cockpit.panel; return [p.cameraEnabled ?? null, p.cameraReady ?? null, p.cameraView ?? p.camera?.view ?? null]}"
        s.fact('before', t.page.evaluate(state))
        hit = t.page.locator('.kp2-face .kp2-hit[data-knob="cam"]').first
        seen = []
        for _ in range(3):
            hit.dispatch_event('click')
            t.pause(2.5)
            seen.append(t.page.evaluate(state))
        s.fact('after', seen)
        s.expect(len({str(x) for x in seen}) > 1, 'the camera screen changes')
        s.picture()
    with t.step('cockpit.fascia') as s:
        lights = t.page.locator('button').filter(has_text='항법등').or_(t.page.locator('[aria-label*="항법등"]')).filter(visible=True).first
        if not lights.count():
            for name in ('기내', '더보기', '조명', '설정'):
                menu = t.page.locator('summary, button').filter(has_text=name).filter(visible=True).first
                if menu.count():
                    menu.click()
                    t.pause(.6)
                    if lights.count():
                        break
                    t.page.keyboard.press('Escape')
        s.fact('switches', [name for name in ('항법등', '충돌 방지등', '착륙등', '지상 활주등', '김서림', '송풍', '객실', '계기 조명', '화면 밝기')
                            if t.page.locator(f'[aria-label*="{name}"], [data-label*="{name}"], [title*="{name}"]').count() or t.has_text(name)])
        s.expect(s.facts['switches'], 'switches of the lights and the cabin')
    with t.step('cockpit.deck_walk') as s:
        # The pilot leaves the seat with the action `crew_out` after a landing, and no button of the page sends it (the server knows it,
        # deck_walk.js waits for it). The seat of an aircraft that stands at a gate is what a user gets to see.
        s.fact('a button to leave the aircraft', t.page.locator('button').filter(has_text='하차').filter(visible=True).filter(has_not_text='승객').count())
        s.cannot('no button of the page lets the pilot out of the aircraft (the same in both programs)')
        gate = next((a for a in fleet(t) if a['phase'] in ('parked', 'boarding', 'charging')), None)
        s.expect(gate, 'an aircraft at a gate')
        t.page.evaluate("() => globalThis.aerodtDiagnostics.globe.cockpit.exit(true)")
        t.pause(2)
        select(t, gate['id'])
        act(t, 'cockpit')
        t.until(SEATED, 'the seat is taken', 180)  # the program itself waits for the full model first
        t.pause(3)
        s.expect(t.drawn('#globe canvas') > 12, 'the view at the gate')


@scene('manual.touch')
def thumbs(t):
    t.start(phone=True)
    with t.step('manual.touch') as s:
        small_day(t, before=ask_one_aircraft, run=False)
        if not t.page.evaluate(SEATED):
            play(t)
        t.until(SEATED, 'the cockpit opens by itself', 240)
        t.see('.manual-touch, .touch-stick__disc', 60)
        t.pause(3)
        s.fact('circles', t.page.locator('.touch-stick__disc').filter(visible=True).count())
        s.expect(s.facts['circles'] == 2, 'two circles')
        s.expect(t.page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'nothing hangs over the edge')
