"""Flight simulation of drones and AAM aircraft (비행 시뮬레이션): places, flying by hand, views, wind, data, gate, touch."""

from flows import open_shelf, quiet, start_shelf
from steps import scene

AREA = 'Flight simulation'
ROOM = '.drs-studio'
AIR_TAXIS = 'Joby', 'KP2A'  # of the four AAM aircraft that key T turns to wing flight in the room: a flight library, and the VDT plant
STUDIO = "globalThis.aerodtDiagnostics?.studioShell?.opened?.get('drone_flight')?.studio ?? globalThis.aerodtDiagnostics?.studioShell?.opened?.get('drone_conventional')?.studio"
READ = f"""() => {{const s = {STUDIO}; const v = s?.state; if (!v) return null;
  const out = {{}}; for (const [k, x] of Object.entries(v)) if (['number', 'boolean', 'string'].includes(typeof x)) out[k] = x; else if (Array.isArray(x) && x.length < 7 && typeof x[0] === 'number') out[k] = x; return out}}"""


def state(t):
    return t.page.evaluate(READ) or {}


def view(t):
    return t.page.evaluate(f"() => ({STUDIO}).view")


def height(now):
    return now.get('altitude_m', now.get('height_m', 0)) or 0


def place(now):
    for key in ('position', 'position_m', 'ned', 'xyz', 'position_enu_m'):
        if isinstance(now.get(key), list):
            return now[key]
    return [now.get('x', now.get('x_m', now.get('east_m', now.get('longitude_deg', 0) * 88000))), now.get('y', now.get('y_m', now.get('north_m', now.get('latitude_deg', 0) * 111000)))]


def heading(now):
    for key in ('yaw_deg', 'heading_deg'):
        if key in now:
            return now[key]
    for key in ('attitude_deg', 'euler_deg', 'attitude'):
        if isinstance(now.get(key), list):
            return now[key][-1]
    return 0


def moved(a, b):
    return sum((x - y) ** 2 for x, y in zip(place(a)[:2], place(b)[:2])) ** .5


def enter(t, address='#/drone/flight_sim/fly', seconds=180):
    """As a person comes: from the shelf, with a drone at the field on the river, where no gate lies before the take-off.
    By its address the room opens with what was flown last; the fixed wing has a room of its own."""
    if address.endswith('/fly'):
        open_shelf(t, 'free', '촬영용 쿼드', '광나루')
        start_shelf(t)
    else:
        t.open('?diagnostics' + address, timeout=seconds)
    arrive(t, seconds)


def arrive(t, seconds=180):
    t.see(ROOM, seconds)
    t.until(f"() => {{const s = {STUDIO}; const b = [...document.querySelectorAll('#drone-start, .drs-side-foot .adt-btn--primary')].find(n => n.checkVisibility()); return s?.modelId && b && !b.disabled}}",
            'the room is ready', seconds)
    t.until("() => ![...document.querySelectorAll('.drs-loading, .drs-studio .adt-loading')].some(n => n.checkVisibility())", 'the place is loaded', seconds)
    t.until("() => !document.querySelector('#operations-loading[open]') && !document.getElementById('operations-loading-return')?.checkVisibility()", 'the loading picture is gone', seconds)
    quiet(t)


def begin(t):
    t.page.locator('#drone-start, .drs-side-foot .adt-btn--primary').filter(visible=True).first.click()
    t.until("() => document.querySelector('.drs-studio[data-flight=active]')", 'the flight begins', 120)
    t.until(f"() => Boolean(({STUDIO})?.state)", 'the first state', 30)
    t.pause(1)


def take_off(t, over=2):
    t.page.keyboard.press('Space')
    t.until(f"over => (({STUDIO}).state.altitude_m ?? 0) > over", 'the aircraft climbs', 60, over)
    t.until("() => !/이륙 중/.test(document.querySelector('.drs-studio').innerText)", 'the take-off ends', 60)
    t.pause(2)


def hold(t, key, seconds=2):
    before = state(t)
    t.page.keyboard.down(key)
    t.pause(seconds)
    t.page.keyboard.up(key)
    t.pause(.4)
    return before, state(t)


def menu(t, name):
    """An entry of the bar. When the page is narrow, 컨트롤 holds the menus and they hold the entries."""
    def entry():
        return t.page.locator('button').filter(visible=True).filter(has_text=name).or_(
            t.page.locator(f'button[aria-label*="{name}"], button[title*="{name}"]').filter(visible=True)).first

    group = {'촬영함': 'capture'}.get(name)
    if not entry().count():
        opener = t.page.locator(f'[data-flight-menu="{group}"]').filter(visible=True).first
        if not opener.count():
            t.page.locator('[data-flight-menu="controls"]').filter(visible=True).first.click()
            t.pause(.5)
        if group and not entry().count():
            opener.click()
            t.pause(.5)
    entry().click()
    t.pause(.6)


def choose_model(t, words):
    """Picks an aircraft on its card."""
    card = t.page.locator('.drs-model').filter(has_text=words).filter(visible=True).first
    if not card.count():
        for tab in ('AAM', '드론', '내 설계'):
            head = t.page.locator('.drs-model-groups button').filter(has_text=tab).filter(visible=True).first
            if head.count():
                head.click()
                t.pause(.6)
                if card.count():
                    break
    card.scroll_into_view_if_needed()
    card.click()
    t.pause(2)
    t.until("() => {const b = [...document.querySelectorAll('#drone-start, .drs-side-foot .adt-btn--primary')].find(n => n.checkVisibility()); return b && !b.disabled}", 'the aircraft is ready', 120)
    t.settle()


@scene('drone.choose', 'drone.takeoff_landing', 'drone.direct_control', 'drone.views', 'drone.wind', 'drone.scene', 'drone.sensors', 'drone.record',
       'drone.data', 'drone.tuning')
def multirotor(t):
    t.start()
    with t.step('drone.choose') as s:
        open_shelf(t, 'free', '촬영용 쿼드')
        places = []
        for tab in t.page.locator('[data-port-area]').filter(visible=True).all():
            tab.click()
            t.pause(.4)
            places += t.page.locator('.task-place').filter(visible=True).evaluate_all('nodes => nodes.map(n => n.dataset.place)')
        s.fact('places', places)
        s.picture('home')
        enter(t)
        s.fact('aircraft', t.lines('.drs-model strong'))
        s.expect(t.drawn(f'{ROOM} canvas') > 25, 'the place is drawn')
        s.note('site', t.page.evaluate(f"() => ({STUDIO}).config.site?.name ?? null"))
    with t.step('drone.takeoff_landing') as s:
        begin(t)
        take_off(t)
        s.fact('height', round(height(state(t))))
        first = state(t)
        t.pause(4)
        s.note('drift in 4 s', round(moved(first, state(t)), 2))
        s.expect(moved(first, state(t)) < 3, 'it holds its place')
    with t.step('drone.direct_control') as s:
        answers = {}
        for key, what in (('w', 'height'), ('d', 'turn'), ('q', 'turn'), ('ArrowUp', 'way'), ('ArrowRight', 'way')):
            a, b = hold(t, key)
            value = moved(a, b) if what == 'way' else abs((heading(b) - heading(a) + 180) % 360 - 180) if what == 'turn' else abs(height(b) - height(a))
            answers[key] = value > {'way': 1, 'turn': 3, 'height': .5}[what]
            s.note(key, round(value, 2))
            t.pause(1.5)
        s.fact('answers', answers)
        for key, right in answers.items():
            s.expect(right, f'the key {key}')
    with t.step('drone.views') as s:
        views = {}
        for key in '12345':
            t.page.keyboard.press(key)
            t.pause(2.5)
            views[key] = view(t)
            s.expect(t.drawn(f'{ROOM} canvas') > 12, f'a picture in view {key}')
            s.picture(key)
        s.fact('views', views)
        s.expect(list(views.values()) == ['chase', 'chase', 'fpv', 'ground', 'top'], 'the numbers of the views, 1 without a seat')
        t.page.keyboard.press('2')
        t.pause(1)
        t.page.locator('[data-flight-menu=view]').filter(visible=True).first.click()
        t.pause(.5)
        s.fact('chase', t.lines('.flight-ways button'))
        for value in ('heading', 'free'):
            button = t.page.locator(f'.flight-ways button[data-chase={value}]').filter(visible=True).first
            if button.count():
                button.click()
                t.pause(1)
        t.page.keyboard.press('Escape')
    with t.step('drone.wind') as s:
        menu(t, '날씨')
        s.fact('fields', t.page.locator(f'{ROOM} input, {ROOM} select').filter(visible=True).evaluate_all("nodes => nodes.map(n => n.getAttribute('aria-label') || n.closest('label')?.textContent.trim().slice(0, 20))"))
        speed = t.page.locator('dialog.scene-weather input[type=number]').filter(visible=True).first
        speed.fill('9')
        speed.press('Tab')
        t.pause(.5)
        apply = t.button('바람 적용', exact=False)
        s.picture('form')
        apply.click()
        t.pause(6)
        now = state(t)
        s.note('state', {k: v for k, v in now.items() if any(w in k for w in ('wind', 'pitch', 'roll', 'attitude'))})
        s.fact('answer', t.has_text('현재 비행에 적용 중'))
        s.expect(s.facts['answer'], 'the wind blows in this flight')
    with t.step('drone.scene') as s:
        s.fact('choices', t.page.locator(f'{ROOM} [data-choice]').evaluate_all('nodes => nodes.map(n => n.dataset.choice)'))
        pressed = []
        for words in ('해질녘', '밤', '비'):
            button = t.page.locator('dialog.scene-weather').get_by_role('radio', name=words, exact=True).filter(visible=True).first
            if button.count() and button.is_enabled():
                button.click()
                t.pause(3)
                pressed.append(words)
                s.picture({'해질녘': 'evening', '밤': 'night', '비': 'rain'}[words])
        s.expect(pressed == ['해질녘', '밤', '비'], f'evening, night and rain can be chosen, not only {pressed}')
        s.expect(t.drawn(f'{ROOM} canvas') > 12, 'the scene in other light')
        shut = t.page.locator('dialog.scene-weather button[aria-label*="닫기"]').filter(visible=True).first
        if shut.count():
            shut.click()
    with t.step('drone.sensors') as s:
        t.page.keyboard.press('3')
        t.pause(2)
        menu(t, '촬영') if t.page.locator(f'{ROOM} button').filter(has_text='촬영').filter(visible=True).count() else None
        gimbal = t.page.get_by_label('카메라 상하 각도', exact=False).filter(visible=True).first
        s.fact('gimbal', gimbal.count() > 0)
        before = t.page.locator(f'{ROOM} canvas').first.screenshot()
        if gimbal.count():
            gimbal.evaluate("n => {n.value = -60; n.dispatchEvent(new Event('input', {bubbles: true})); n.dispatchEvent(new Event('change', {bubbles: true}))}")
        t.pause(3)
        s.expect(t.page.locator(f'{ROOM} canvas').first.screenshot() != before, 'the camera picture turns')
        s.picture()
    with t.step('drone.record') as s:
        t.page.keyboard.press('Escape')
        t.page.keyboard.press('c')
        t.pause(3)
        t.page.keyboard.press('v')
        t.until("() => document.querySelector('.drs-studio').dataset.recording === 'true'", 'the film runs', 20)
        t.pause(5)
        t.page.keyboard.press('v')
        t.until("() => document.querySelector('.drs-studio').dataset.recording !== 'true'", 'the film ends', 20)
        t.pause(2)
        t.page.keyboard.press('p')
        t.pause(1)
        a = state(t)
        t.pause(2)
        s.fact('pause holds', moved(a, state(t)) < .01)
        t.page.keyboard.press('p')
        menu(t, '촬영함')
        t.pause(1)
        items = t.page.locator(f'{ROOM} button, {ROOM} a').filter(has_text='다운로드').or_(t.page.locator(f'{ROOM} [aria-label*="다운로드"]')).filter(visible=True)
        for _ in range(30):  # the film is put together after the second press
            if items.count() >= 2:
                break
            t.pause(.5)
        s.fact('files in the box', items.count())
        s.expect(items.count() >= 2 or t.page.locator(f'{ROOM} video, {ROOM} img[src^="blob:"]').count() >= 2, 'a photo and a film')
        s.picture()
        t.page.keyboard.press('Escape')
    with t.step('drone.data') as s:
        t.page.keyboard.press('Escape')
        t.page.locator('[data-flight-menu="data"]').or_(t.page.locator('[data-flight-menu="controls"]')).filter(visible=True).first.click()
        t.pause(.5)
        if not t.page.locator('.drs-pop[data-group="data"]').filter(visible=True).count():
            t.page.locator('[data-flight-menu="data"]').filter(visible=True).first.click()
            t.pause(.5)
        s.fact('readings and switches', sorted({x for x in t.lines('.drs-pop button') if not any(c.isdigit() for c in x)}))
        s.expect(s.facts['readings and switches'], 'the menu of the data')
        s.picture()
        # Graphs and signals of a flight belong to the desk of the KP-2A: areas/vehicle.py looks at them.
        t.page.keyboard.press('Escape')
    with t.step('drone.tuning') as s:
        t.page.keyboard.press('Escape')
        ends = t.button('비행 종료', exact=False)
        if ends.count():
            ends.click()
            t.pause(2)
        s.fact('choices', [x for x in t.texts() if x in ('조종 감도', '부드럽게', '보통', '민감하게')])
        button = t.page.locator(f'{ROOM} button').filter(has_text='민감하게').filter(visible=True).first
        if not button.count():
            fold = t.page.locator(f'{ROOM} summary').filter(has_text='고급 설정').first
            if fold.count():
                fold.click()
                t.pause(.6)
        s.expect(button.count(), 'the presets of the answer')
        if button.count():
            button.click()
            t.pause(1)
            s.fact('chosen', button.get_attribute('aria-pressed') or button.get_attribute('aria-checked'))


@scene('drone.aam_practice', 'drone.transition')
def aam(t):
    t.start()
    with t.step('drone.aam_practice') as s:
        enter(t)
        head = t.page.locator('.drs-model-groups button').filter(has_text='AAM').filter(visible=True).first
        if head.count():
            head.click()
            t.pause(1)
        s.fact('aircraft', t.lines('.drs-model strong'))
        for words in ('Joby', 'VoloCity', 'AMVLab'):
            card = t.page.locator('.drs-model').filter(has_text=words).filter(visible=True).first
            if card.count():
                choose_model(t, words)
                t.pause(2)
                s.picture(words)
        choose_model(t, 'KP')
        t.pause(3)
        s.picture('KP2A')
        s.expect(len(s.facts['aircraft']) >= 4, 'the AAM aircraft')
    with t.step('drone.transition') as s:
        for aircraft in AIR_TAXIS:
            of = ''
            if aircraft != AIR_TAXIS[0]:
                of = ' ' + aircraft
                enter(t)
            choose_model(t, aircraft)
            begin(t)
            s.fact('first view' + of, view(t))
            s.picture('seat' + of)
            s.expect(view(t) == 'pilot', 'a flight by hand begins in the seat' + of)
            t.page.keyboard.press('Escape')
            t.pause(1)
            s.expect(view(t) == 'chase', 'Escape leaves the seat' + of)
            if height(state(t)) < 3:
                take_off(t)
            t.page.evaluate('() => document.activeElement?.blur()')  # keys belong to a button as long as it has the focus
            hold(t, 'w', 6)
            t.page.keyboard.press('t')
            t.until(f"() => ({STUDIO}).state.flight_regime === 'cruise'", 'wing flight' + of, 150)
            t.until("() => document.querySelector('.drs-regime')?.textContent.includes('순항')", 'the panel says so', 10)
            s.fact('wing flight' + of, True)
            hold(t, 'w', 6)
            top = height(state(t))
            a, b = hold(t, 'ArrowRight', 6)
            # Over the hills beside the river it climbs by itself, and the panel says why.
            s.fact('it climbs over the hills' + of, t.page.evaluate(f"() => ({STUDIO}).state.climbs_over === true"))
            s.expect(heading(a) != heading(b) and height(b) > top - 3, 'it turns without losing height' + of)
            s.note('state' + of, state(t))
            s.picture('wing' + of)
            t.page.keyboard.press('t')
            t.until(f"() => ({STUDIO}).state.flight_regime === 'hover'", 'back to the rotors' + of, 200)
            t.pause(4)
            s.expect(height(state(t)) > top - 3, 'no loss of height' + of)


@scene('drone.conventional')
def runway(t):
    t.start()
    with t.step('drone.conventional') as s:
        enter(t, '#/drone/flight_sim/conventional')
        s.fact('aircraft', t.lines('.drs-model strong'))
        begin(t)
        a = state(t)
        t.page.keyboard.press('Space')
        t.until(f"() => (({STUDIO}).state.altitude_m ?? 0) > 8", 'the aircraft leaves the runway', 120)
        t.pause(5)
        b = state(t)
        s.note('start, now', [place(a), place(b), height(b)])
        s.expect(moved(a, b) > 40, 'it rolls and flies on')
        s.picture()


@scene('drone.touch')
def phone(t):
    t.start(phone=True)
    with t.step('drone.touch') as s:
        enter(t)
        begin(t)
        t.see('.drs-touch-flight .touch-stick__disc', 60)
        s.fact('circles', t.page.locator('.drs-touch-flight .touch-stick__disc').filter(visible=True).count())
        t.page.locator('.drs-touch-actions .adt-btn--primary').filter(visible=True).first.tap()
        t.until(f"() => (({STUDIO}).state.altitude_m ?? 0) > 2", 'the aircraft climbs', 60)
        t.pause(4)
        hand = t.context.new_cdp_session(t.page)
        box = t.page.locator('.drs-touch-flight .touch-stick__disc').filter(visible=True).last.bounding_box()
        x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        before = state(t)
        hand.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
        for step in range(1, 9):
            hand.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y - 6 * step}]})
            t.pause(.03)
        t.pause(2)
        s.picture('thumb')
        hand.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        s.fact('follows the thumb', moved(before, state(t)) > 1)
        s.expect(s.facts['circles'] == 2 and s.facts['follows the thumb'], 'the aircraft follows the thumbs')
