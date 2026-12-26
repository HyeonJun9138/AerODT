"""The four flights of AAM as a person does them, each from the page AAM to its very end: an own design from the first line to its landing,
Joby S4 from its seat, a drone at 광화문, and one aircraft of a day of many.

A flight is judged by what a pilot sees: how long a press takes to its picture and what the screen says meanwhile, how many pictures a
second are drawn, whether the picture jumps, whether the numbers of the screen agree with each other, and whether the aircraft does
something it could not do. What is measured stands in the notes of a step.
"""
import math
import re
import time

from areas.cockpit import SEATED, ask_one_aircraft, own, pick
from areas.drone import STUDIO, state, view
from areas.hand_flight import Flight, fly_there
from areas.vehicle import drive_to
from flows import MAP, apply_schedule, clock, close_windows, fleet, flying, play, quiet, runs, schedule, select, speed as pace, unfold, view as seen_from, wait_flying
from steps import NotShown, numbers, scene

AREA = 'The flights of AAM'
COVER = '#operations-loading[open], .studio-shell__loading, .drs-loading, .drs-swap:not([hidden]), .fd-wait, [aria-busy="true"]'
# What the screen says while a person waits, and how long: the time runs from the press itself, in the clock of the page.
WAITING = """([shown, cover]) => {
  const w = globalThis.tourWait = {asked: performance.now(), pressed: null, shown: null, words: []}, take = () => {w.pressed ??= performance.now()};
  addEventListener('click', take, {capture: true, once: true}); addEventListener('keydown', take, {capture: true, once: true});
  const done = eval('(' + shown + ')');
  const ask = () => {
    const now = performance.now(), at = Math.round((now - (w.pressed ?? w.asked)) / 100) / 10;
    const says = [...document.querySelectorAll(cover)].filter(n => n.checkVisibility()).map(n => n.innerText ?? '').join(' ').trim().replace(/\\s+/g, ' ').replace(/\\d+ ?%/g, 'n %').slice(0, 120);
    if (says !== w.words.at(-1)?.[1]) w.words.push([at, says]);
    let yes = false; try {yes = done()} catch {}
    if (yes && w.pressed !== null) w.shown = now; else requestAnimationFrame(ask);
  };
  requestAnimationFrame(ask);
}"""
# Every picture that is drawn: when, by which of the two viewers of a room, where its camera stands and looks.
WATCH = """studio => {
  const s = studio ? eval(studio) : null, globe = globalThis.aerodtDiagnostics?.globe, w = globalThis.tourWatch = {rows: [], ends: []};
  (s?.scene ? [s.scene.map, s.scene.feed] : [globe?.viewer]).forEach((v, i) => {
    if (v) w.ends.push(v.scene.postRender.addEventListener(() => {
      const c = v.camera, p = c.positionWC, d = c.directionWC;
      w.rows.push([performance.now(), i, s ? s.view : globe.cockpit?.active ? 'pilot' : globe.followStyle ?? '', p.x, p.y, p.z, d.x, d.y, d.z]);
    }));
  });
}"""
SEEN = "() => {const w = globalThis.tourWatch; w.ends.forEach(end => end()); return w.rows}"
# The aircraft and its place are drawn: nothing covers the room and the model is whole.
ROOM_STANDS = f"""() => {{const s = {STUDIO}; return s?.scene?.aircraftReady?.() && !s.swap && !s.scene.preparing && !document.querySelector('#operations-loading[open]')
  && !document.querySelector('.drs-swap:not([hidden])') && [...document.querySelectorAll('#drone-start, .drs-side-foot .adt-btn--primary')].some(n => n.checkVisibility() && !n.disabled)
  && ![...document.querySelectorAll('.drs-loading, .studio-shell__loading')].some(n => n.checkVisibility())}}"""
IN_THE_SEAT = f"() => {{const s = {STUDIO}; return s?.state && s.view === 'pilot' && s.scene.hasCabin}}"
BEHIND = f"() => {{const s = {STUDIO}; return s?.state && s.view === 'chase'}}"
GLASS = "() => [...document.querySelectorAll('.drs-studio .drs-glass, .drs-studio .drs-flight')].filter(n => n.checkVisibility()).map(n => n.innerText.replace(/\\s+/g, ' ').trim())"


def timed(t, s, name, act, shown, seconds=180):
    """Seconds from a press to what it brings, and what the screen says in between."""
    t.page.evaluate(WAITING, [shown, COVER])
    act()
    t.until('() => globalThis.tourWait.shown !== null', name, seconds)
    took, words = t.page.evaluate('() => {const w = globalThis.tourWait; return [Math.round((w.shown - w.pressed) / 100) / 10, w.words]}')
    s.note(f'{name}, s', took)
    s.note(f'{name}, said', words[-12:])
    t.log(f'    {name}: {took} s')
    return took


class Watch:
    """The pictures drawn while a block runs: how many a second, the longest wait for one, and where the picture jumps."""

    def __init__(self, t, s, name, studio=STUDIO):
        self.t, self.s, self.name, self.studio = t, s, name, studio

    def __enter__(self):
        self.t.page.evaluate(WATCH, self.studio)
        return self

    def __exit__(self, *problem):
        rows = self.t.page.evaluate(SEEN)
        if problem[0] or len(rows) < 10:
            return
        shown = [row for row in rows if row[1] == (1 if row[2] == 'fpv' else 0)]
        gaps = [b[0] - a[0] for a, b in zip(shown, shown[1:])]
        jumps = list(jumps_of(shown))
        told = {'pictures a second': round(1000 * (len(shown) - 1) / (shown[-1][0] - shown[0][0]), 1), 'longest wait, ms': round(max(gaps)),
                'jumps': jumps[:6]}
        self.s.note(f'pictures, {self.name}', told)
        self.t.log(f'    {self.name}: {told}')
        self.told = told


def jumps_of(rows):
    """Where the eye leaves its way: more than 2 m beside where its speed would have carried it, or a turn of more than 6 degrees from one
    picture to the next. A change of the view itself is no jump."""
    for a, b, c in zip(rows, rows[1:], rows[2:]):
        if not a[2] == b[2] == c[2] or c[0] - b[0] > 400 or b[0] - a[0] > 400 or b[0] <= a[0]:
            continue
        ratio = (c[0] - b[0]) / (b[0] - a[0])
        beside = math.dist(c[3:6], [q + (q - p) * ratio for p, q in zip(a[3:6], b[3:6])])
        turned = math.degrees(math.acos(max(-1, min(1, sum(x * y for x, y in zip(b[6:9], c[6:9]))))))
        fastest = 1000 * max(math.dist(c[3:6], b[3:6]) / (c[0] - b[0]), math.dist(b[3:6], a[3:6]) / (b[0] - a[0]))
        if beside > max(2, .08 * fastest) or turned > 6:  # a late picture is no jump: 80 ms of its way
            yield [round((c[0] - rows[0][0]) / 1000, 2), c[2], round(beside, 1), round(turned, 1), round(c[0] - b[0])]


def keys(t, names, seconds):
    """Holds keys as a hand does, and gives back what the aircraft did meanwhile."""
    t.page.evaluate('() => document.activeElement?.blur()')  # a key belongs to a button as long as it has the focus
    rows, end = [state(t)], time.time() + seconds
    for name in names:
        t.page.keyboard.down(name)
    try:
        while time.time() < end:
            t.pause(min(.4, max(.05, end - time.time())))
            rows.append(state(t))
    finally:
        for name in names:
            t.page.keyboard.up(name)
    return rows


def wait_for(t, done, what, seconds):
    """Looks at the aircraft until it is where it should be."""
    rows, end = [], time.time() + seconds
    while time.time() < end:
        t.pause(.4)
        rows.append(state(t))
        if rows[-1] and done(rows[-1]):
            return rows
    raise NotShown(f'not within {seconds} s: {what}; {line(rows[-1])}')


def speed(now):
    return math.hypot(now.get('north_mps', 0), now.get('east_mps', 0))


def far(now):
    return math.hypot(now.get('north_m', 0), now.get('east_m', 0))


def line(now):
    if not now:
        return 'no state'
    told = dict(t=now.get('time_s'), phase=now.get('phase'), regime=now.get('flight_regime'), h=now.get('altitude_m'), v=speed(now), climb=now.get('climb_mps'),
                roll=now.get('roll_deg'), pitch=now.get('pitch_deg'), hdg=now.get('heading_deg'), far=far(now), tilt=now.get('tilt_deg'), battery=now.get('battery_pct'))
    return ' '.join(f'{name}={value if not isinstance(value, float) else round(value, 1)}' for name, value in told.items() if value is not None)


def span(rows, key):
    values = [row[key] for row in rows if isinstance(row.get(key), (int, float))]
    return [round(min(values), 1), round(max(values), 1)] if values else None


def told(t, s, when, seconds=.0):
    """The numbers of the screen beside those of the flight: height over the ground, speed over the ground, heading and battery."""
    now, glass = t.page.evaluate(f"() => {{const s = {STUDIO}, v = s.state; return [{{height: v.grounded ? 0 : v.altitude_m - (v.terrain_rise_m ?? 0), speed: Math.hypot(v.north_mps, v.east_mps), "
                                 f"heading: v.heading_deg, battery: v.battery_pct, paused: v.paused}}, ({GLASS})()]}}")
    text = ' '.join(glass)
    seen = {name: float(value) for name, value in re.findall(r'(지상고|상대 고도|지면 근접|지상 속도|기수|배터리)\D{0,3}(-?[\d.]+)', text)}
    s.note(f'numbers, {when}', [{key: round(value, 1) for key, value in now.items()}, seen])
    height = seen.get('지상고', seen.get('상대 고도', seen.get('지면 근접')))
    if height is not None:
        s.expect(abs(height - now['height']) < max(3, .12 * abs(now['height'])), f'{when}: the height on the screen ({height}) is that of the flight ({now["height"]:.1f})')
    if '지상 속도' in seen:
        s.expect(abs(seen['지상 속도'] - now['speed']) < 3, f'{when}: the speed on the screen ({seen["지상 속도"]}) is that of the flight ({now["speed"]:.1f})')
    return seen


def aam(t, part):
    """The page AAM and one of its three cards."""
    t.open(MAP + '#/aam', timeout=180)
    t.see('.aam-choice', 90)
    t.until("() => !document.querySelector('.domain-arrival')", 'the three cards', 60)
    t.page.locator(f'.aam-choice[data-domain="{part}"]').click()


def shelf(t, tab, aircraft, area=None, place=None):
    """기체 선택 and 장소 선택 of 비행 시뮬레이션."""
    t.see('.task-choice', 60)
    t.until("() => !document.querySelector('.domain-arrival')", 'the list stands', 60)
    for tabs, name, box, wanted in (('data-pick', tab, '.task-choice', aircraft), ('data-port-area', area, '.task-place', place)):
        if not wanted:
            continue
        if name:
            t.page.locator(f'[{tabs}]').get_by_text(name, exact=True).first.click()
            t.pause(.5)
        card = t.page.locator(box).filter(has=t.page.get_by_text(wanted, exact=True)).filter(visible=True).first
        card.scroll_into_view_if_needed()
        card.click()
        t.pause(.5)
    t.settle()


def go(t, s):
    """시작 on the shelf leads into the room, and the room stands with the aircraft in it."""
    took = timed(t, s, 'from 시작 to the aircraft in its place', lambda: t.page.locator('.task-button--primary').filter(visible=True).first.click(), ROOM_STANDS)
    arrive_quietly(t)
    return took


def arrive_quietly(t):
    t.until("() => !document.getElementById('operations-loading-return')?.checkVisibility()", 'the loading picture is gone', 60)
    quiet(t)
    t.pause(1)


def start_flight(t, s, shown):
    return timed(t, s, 'from 비행 시작 to the first view', lambda: t.page.locator('#drone-start, .drs-side-foot .adt-btn--primary').filter(visible=True).first.click(), shown, 60)


def landed(now):
    return now['grounded'] and now['phase'] == 'ready'


def wing_flight(t, s, name, cruise_from, turn_s=12):
    """From the hover onto the wing, faster, two turns, a climb, and back to the rotors. The hands let go in between."""
    with Watch(t, s, f'{name}: into cruise') as seen:
        before = state(t)
        t.page.keyboard.press('t')
        rows = wait_for(t, lambda now: now.get('flight_regime') == 'cruise', 'wing flight', 200)
    s.note('into cruise', [f'{rows[-1]["time_s"] - before["time_s"]:.0f} s', 'height', span(rows, 'altitude_m'), 'bank', span(rows, 'roll_deg'), line(rows[-1])])
    top, lowest = max(row['altitude_m'] for row in rows), rows[-1]['altitude_m']
    s.expect(lowest > top - 3, f'{name}: no height is lost on the way into cruise ({top:.0f} to {lowest:.0f} m)')
    s.picture('cruise')
    told(t, s, 'in cruise')
    with Watch(t, s, f'{name}: full speed'):
        began, rows = state(t), keys(t, ['w'], 10)
        while speed(rows[-1]) > speed(rows[-10]) + .5 and rows[-1]['time_s'] < began['time_s'] + 90:
            rows += keys(t, ['w'], 5)
    s.note('full speed', [f'{rows[-1]["time_s"] - began["time_s"]:.0f} s', line(rows[-1]), 'height', span(rows, 'altitude_m')])
    s.picture('full speed')
    with Watch(t, s, f'{name}: turns'):
        right = keys(t, ['ArrowRight'], turn_s)
        s.picture('turn from the seat')
        t.page.keyboard.press('2')
        left = keys(t, ['ArrowLeft'], turn_s)
        s.picture('turn from behind')
    s.note('turns', ['right', span(right, 'roll_deg'), span(right, 'altitude_m'), 'left', span(left, 'roll_deg'), span(left, 'altitude_m')])
    s.expect(max(row['roll_deg'] for row in right) > 5 and min(row['roll_deg'] for row in left) < -5, f'{name}: it banks into its turns')
    rows = keys(t, ['ArrowDown'], 6)
    s.note('climb', [span(rows, 'altitude_m'), line(rows[-1])])
    rows = keys(t, [], 6)
    s.note('hands off', [span(rows, 'altitude_m'), line(rows[-1])])
    with Watch(t, s, f'{name}: back to the rotors'):
        before = state(t)
        t.page.keyboard.press('t')
        t.pause(3)
        s.picture('on the way back')
        rows = wait_for(t, lambda now: now.get('flight_regime') == 'hover', 'back to the rotors', 240)
    s.note('back to the rotors', [f'{rows[-1]["time_s"] - before["time_s"]:.0f} s', 'said', before.get('stopping_way_m'), 'height', span(rows, 'altitude_m'), line(rows[-1])])
    s.expect(min(row['altitude_m'] for row in rows) > before['altitude_m'] - 6, f'{name}: no height is lost on the way back')
    s.picture('back on the rotors')


def home_and_down(t, s, name, seconds=420):
    """이륙점 복귀 and the landing at the place it left, seen from the seat (or from behind when there is none)."""
    t.page.keyboard.press('1')
    t.pause(1)
    before = state(t)
    with Watch(t, s, f'{name}: home'):
        t.button('이륙점 복귀').click()
        t.pause(4)
        s.picture('on the way home')
        rows = wait_for(t, landed, 'home and landed', seconds)
    phases = []
    for row in rows:
        stage = (row['phase'], row.get('flight_regime'))
        if not phases or phases[-1][0] != stage:
            phases.append((stage, round(row['time_s'] - before['time_s'])))
    s.note('home', [f'{rows[-1]["time_s"] - before["time_s"]:.0f} s from {far(before):.0f} m', phases, line(rows[-1])])
    s.expect(far(rows[-1]) < 1.5, f'{name}: it stands where it started ({far(rows[-1]):.1f} m beside)')
    t.pause(1.5)
    s.picture('landed')
    t.page.keyboard.press('2')
    t.pause(1.5)
    s.picture('landed from behind')
    told(t, s, 'landed')


def finish(t, s):
    """비행 종료: the room stands ready for another flight."""
    t.button('비행 종료').click()
    t.until("() => document.querySelector('.drs-studio[data-flight=setup]')", 'the flight is over', 30)
    t.pause(1.5)
    s.picture('over')
    s.expect(t.button('비행 시작').is_enabled(), 'another flight can begin')


@scene('flights.joby', 'flights.joby_cruise', 'flights.joby_landing')
def joby(t):
    """Joby S4 in free flight out of its seat: 잠실 버티포트, take-off, full speed, turns, back and down."""
    t.start()
    with t.step('flights.joby') as s:
        aam(t, 'drone')
        shelf(t, 'AAM', 'Joby S4', '수도권 버티포트', '잠실')
        s.picture('shelf')
        go(t, s)
        s.picture('room')
        start_flight(t, s, IN_THE_SEAT)
        s.picture('first picture of the seat')
        t.pause(3)
        s.picture('seat')
        s.expect(view(t) == 'pilot', 'a flight by hand begins in the seat')
        to_the_pad(t, s)
        with Watch(t, s, 'take-off'):
            t.page.keyboard.press('Space')
            t.pause(2.5)
            s.picture('take-off')
            rows = wait_for(t, lambda now: now['phase'] == 'flying', 'the take-off', 60)
            s.note('after the take-off', line(rows[-1]))
            rows = keys(t, ['w'], 7)
        s.note('climb', [span(rows, 'altitude_m'), line(rows[-1])])
        s.picture('climbed')
        told(t, s, 'climbed')
    with t.step('flights.joby_cruise') as s:
        wing_flight(t, s, 'Joby S4', 30)
    with t.step('flights.joby_landing') as s:
        home_and_down(t, s, 'Joby S4')
        finish(t, s)


def to_the_pad(t, s):
    """A flight from a gate begins with the way over the deck to the FATO, driven by hand. Elsewhere there is no gate."""
    t.pause(1)
    if not t.page.locator('.drs-gate').filter(visible=True).count():
        return
    began = state(t)
    s.note('at the gate', t.lines('.drs-gate')[0])
    with Watch(t, s, 'over the deck'):
        drive_to(t, 'FATO로 직접 조종', '이륙 가능')
    s.note('over the deck', [f'{state(t)["time_s"] - began["time_s"]:.0f} s', t.lines('.drs-gate')[0]])
    s.picture('pad')


@scene('flights.drone', 'flights.drone_views', 'flights.drone_landing')
def drone(t):
    """A drone at 광화문: seen from behind, the five numbers, a photo, the landing."""
    t.start()
    with t.step('flights.drone') as s:
        aam(t, 'drone')
        shelf(t, '드론', '촬영용 쿼드', '비행장과 서울 명소', '광화문')
        s.picture('shelf')
        go(t, s)
        s.picture('room')
        start_flight(t, s, BEHIND)
        t.pause(1.5)
        s.picture('start')
        s.expect(view(t) == 'chase', 'a drone is seen from behind')
        with Watch(t, s, 'take-off'):
            t.page.keyboard.press('Space')
            wait_for(t, lambda now: now['phase'] == 'flying', 'the take-off', 60)
            rows = keys(t, ['w'], 6)
        s.note('climb', [span(rows, 'altitude_m'), line(rows[-1])])
        s.picture('climbed')
        with Watch(t, s, 'forward, turning'):
            ahead = keys(t, ['ArrowUp'], 6)
            turned = keys(t, ['ArrowUp', 'd'], 1.2)
            s.picture('turning')
            turned += keys(t, ['ArrowUp'], 3)
            still = keys(t, [], 5)
        s.note('flown', ['ahead', line(ahead[-1]), 'turning', line(turned[-1]), 'let go', line(still[-1])])
        s.expect(speed(still[-1]) < 1, 'it stands still when the keys are let go')
        told(t, s, 'in the air')
    with t.step('flights.drone_views') as s:
        views = {}
        for key in '12345':
            t.page.keyboard.press(key)
            t.pause(2.5)
            views[key] = view(t)
            s.picture(key)
            s.expect(t.drawn('.drs-studio canvas') > 12, f'a picture in view {key}')
        s.expect(list(views.values()) == ['chase', 'chase', 'fpv', 'ground', 'top'], f'the numbers of the views, 1 without a seat: {views}')
        t.page.keyboard.press('2')
        with Watch(t, s, 'climbing to look over the gate'):
            keys(t, ['w'], 6)
            keys(t, ['ArrowUp'], 4)
        t.page.keyboard.press('c')
        t.pause(2)
        s.picture('photo')
        s.expect(t.page.evaluate(f"() => ({STUDIO}).media.items?.length ?? ({STUDIO}).panel.gallery?.childElementCount ?? 1"), 'the photo is in the box')
    with t.step('flights.drone_landing') as s:
        with Watch(t, s, 'landing'):
            t.page.keyboard.press('Space')
            t.pause(3)
            s.picture('landing')
            rows = wait_for(t, landed, 'the landing', 180)
        s.note('landed', line(rows[-1]))
        s.picture('landed')
        told(t, s, 'landed')
        finish(t, s)


@scene('flights.design', 'flights.design_model', 'flights.design_tuned', 'flights.design_checked', 'flights.design_seat', 'flights.design_cruise', 'flights.design_landing')
def design(t, shape='orion', name='가온 1호'):
    """A new design: drawn, its model with the values of AVL, its controller tuned, its test flights, and flown out of its own seat."""
    t.start()
    room, control, check = '.fd-room', '.fd-control', '.fd-check'
    with t.step('flights.design') as s:
        aam(t, 'flight_design')
        t.see(room, 120)
        t.until("() => document.querySelector('.fd-shapes') || document.querySelector('.fd-facts')?.textContent.match(/\\d/)", 'the shapes or the last design', 120)
        if not t.page.locator('.fd-shapes').count():  # somebody who saved a design before begins with that one
            t.page.locator('.fd-library').select_option('new')
        t.see('.fd-shapes', 60)
        quiet(t)
        t.settle()
        s.picture('shapes')
        timed(t, s, 'from the shape to its drawing', lambda: t.page.locator(f'.fd-shapes [data-shape="{shape}"]').click(),
              "() => !document.querySelector('.fd-shapes') && document.querySelector('.fd-plan .fd-grip') && document.querySelector('.fd-facts')?.textContent.match(/\\d/)")
        t.settle()
        t.pause(2)
        s.picture('drawing')
        drawn = "() => [...document.querySelectorAll('.fd-plan svg text')].map(n => n.textContent.trim())"
        sizes = t.page.evaluate(drawn)
        tip = max((grip.bounding_box() for grip in t.page.locator('.fd-grip').filter(visible=True).all()), key=lambda box: box['x'])
        x, y = tip['x'] + tip['width'] / 2, tip['y'] + tip['height'] / 2
        t.drag((x, y), (x + 10, y + 4))
        t.pause(2)
        s.expect(t.page.evaluate(drawn) != sizes, f'a pulled wing tip changes the span: {sizes}')
        field = t.page.locator(f'{room} input[data-key=name]').filter(visible=True).first
        if not field.count():
            t.page.locator(f'{room} [data-do="part:body"]').filter(visible=True).first.click()
            t.pause(.6)
        field.fill(name)
        field.press('Tab')
        t.pause(1)
        s.note('values', [sizes, t.page.evaluate(drawn), t.lines('.fd-facts > *')])
        s.picture('drawn')
    with t.step('flights.design_model') as s:
        timed(t, s, 'from 6자유도 모델 to the values of AVL', lambda: t.page.locator('.fd-next').click(),
              "() => {const chip = document.querySelector('.am-tools .adt-chip'); return chip && chip.dataset.tone !== 'info' && document.querySelector('.am-graphs .am-graph')}")
        t.settle()
        s.note('what flies', t.lines('.am-tools .adt-chip'))
        s.expect(any('AVL' in x for x in t.lines('.am-tools .adt-chip')), 'the model has the values of AVL')
        s.picture('model')
    with t.step('flights.design_tuned') as s:
        t.pause(.5)
        t.page.locator('.fd-next').click()
        t.until("() => /\\d/.test(document.querySelector('.fd-control .fd-tables')?.textContent ?? '')", 'the answer of the aircraft as it is', 60)
        t.settle()
        s.picture('before')
        timed(t, s, 'from 튜닝 시작 to the result', lambda: t.page.locator('[data-control="start"]').click(),
              "() => !document.querySelector('.fd-control [data-busy]') && /튜닝값/.test(document.querySelector('.fd-control .fd-tables')?.textContent ?? '')", 600)
        t.settle()
        s.note('table', t.lines('.fd-control .fd-tables tr'))
        s.picture('result')
        t.page.locator('[data-control="apply"]').click()
        t.until("() => /적용됨/.test(document.querySelector('.fd-control .fd-chip')?.textContent ?? '')", 'the gains are in use', 60)
        s.picture('in use')
    with t.step('flights.design_checked') as s:
        t.pause(.5)
        t.page.locator('.fd-next').click()
        t.see('.fd-check [data-flight]', 60)
        t.settle()
        s.picture('before')
        timed(t, s, 'from 검증 시작 to the verdict', lambda: t.page.locator('[data-check="start"]').click(), "() => /\\d+\\/\\d+/.test(document.querySelector('.fd-check h2')?.textContent ?? '')", 600)
        t.pause(3)
        s.note('verdict', [t.text('.fd-check h2'), t.lines('.fd-check [data-flight]')])
        s.picture('verdict')
        passed, of = [int(x) for x in numbers(t.text('.fd-check h2'))[:2]]
        s.expect(passed >= of - 1, f'the test flights pass ({passed} of {of})')
    with t.step('flights.design_seat') as s:
        timed(t, s, 'from 비행 시뮬레이션 to the shelf', lambda: t.page.locator('.fd-next').click(),
              f"() => [...document.querySelectorAll('.task-choice[aria-pressed=true]')].some(n => n.innerText.includes('{name}') && n.checkVisibility())")
        t.settle()
        s.picture('shelf')
        go(t, s)
        s.picture('room')
        start_flight(t, s, IN_THE_SEAT)
        s.picture('first picture of the seat')
        t.pause(3)
        s.picture('seat')
        to_the_pad(t, s)
        with Watch(t, s, 'take-off'):
            t.page.keyboard.press('Space')
            t.pause(2.5)
            s.picture('take-off')
            wait_for(t, lambda now: now['phase'] == 'flying', 'the take-off', 60)
            rows = keys(t, ['w'], 12)
        s.note('climb', [span(rows, 'altitude_m'), line(rows[-1])])
        s.picture('climbed')
        told(t, s, 'climbed')
    with t.step('flights.design_cruise') as s:
        wing_flight(t, s, name, 4, turn_s=8)
    with t.step('flights.design_landing') as s:
        home_and_down(t, s, name)
        finish(t, s)


# The seat with its instruments awake and the controls in the hand of the person who asked for the aircraft.
IN_HAND = "() => {const k = globalThis.aerodtDiagnostics?.globe.cockpit; return Boolean(k?.active && k.readControls()?.enabled && k.readPsu()?.procedure?.stage)}"
STRIP = "() => document.querySelector('#aircraft-dashboard')?.innerText.replace(/\\s+/g, ' ') ?? ''"


def strip(t):
    """Battery in percent and people aboard as the strip of the aircraft shows them."""
    unfold(t)
    text = t.page.evaluate(STRIP)
    battery, people = re.search(r'배터리 ([\d.]+) ?%', text), re.search(r'탑승 (\d+) ?/ ?(\d+) ?명', text)
    return float(battery[1]) if battery else None, int(people[1]) if people else None, text


@scene('flights.many', 'flights.many_hands', 'flights.many_back')
def many(t):
    """A day of many aircraft: one is looked at out of its seat, another is taken over while the day runs, flown by hand to its gate and given back."""
    t.start()
    with t.step('flights.many') as s:
        aam(t, 'uam')
        t.until("() => !document.querySelector('.domain-arrival')", 'the page 운용', 60)
        quiet(t)
        s.picture('operations')
        t.settle()
        pressed = time.time()
        t.page.locator('button').filter(has_text=re.compile('^다수 비행')).filter(visible=True).first.click()
        t.pause(1)
        s.picture('after the press')
        t.until("() => [...document.querySelectorAll('label.dm-row-name')].some(n => n.checkVisibility()) && !document.querySelector('#operations-loading[open]')",
                'the conditions of the day', 120)
        s.note('from 다수 비행 to its conditions, s', round(time.time() - pressed, 1))
        quiet(t)
        s.picture('conditions')
        schedule(t, ('잠실', '수서'))
        s.picture('timetable')
        apply_schedule(t)
        close_windows(t)
        play(t)
        runs(t)
        pace(t, 4)
        one = wait_flying(t, 1, 240)
        pace(t, 1)
        select(t, one['id'])
        battery, people, text = strip(t)
        s.note('strip', text[:400])
        s.expect(battery and battery > 20, 'the strip shows the battery')
        s.expect(people is not None, 'the strip shows the people aboard')
        s.picture('strip')
        with Watch(t, s, 'into the seat of a flying aircraft', studio=None):
            timed(t, s, 'from 조종석 to the seat', lambda: seen_from(t, 'pilot'), SEATED, 60)
            t.pause(4)
        s.picture('looking out of its seat')
        s.expect(t.drawn('#globe canvas') > 25, 'the view out of the cockpit')
    with t.step('flights.many_hands') as s:
        t.page.locator('button').filter(has_text='시뮬레이션 설정').filter(visible=True).first.click()
        t.pause(1)
        timed(t, s, 'from the wish to fly to the controls in the hand', lambda: ask_one_aircraft(t), IN_HAND, 240)
        t.pause(2)
        s.picture('seat')
        s.note('aircraft', own(t))
        if t.button('조작 패널 열기').count():
            t.press('조작 패널 열기')
            t.pause(1)
        for _ in range(3):
            if '3D 스틱' in pick(t, '입력'):
                break
        f = Flight(t, s)
        s.fact('flight', f.state['flight'])
        s.fact('gates', f.state['gates'])
        try:
            fly_there(t, s, f)
        finally:
            f.say('end')
            s.note('the flight', f.log)
            s.note('day', clock(t))
        battery, people, text = strip(t)
        s.note('strip at the gate', text[:400])
        s.expect(battery is not None and abs(battery - f.sample['battery_pct']) < 2, f'the strip shows the battery of the flight ({battery} for {f.sample["battery_pct"]:.1f})')
        s.expect(people == f.sample['passengers'], f'and its people ({people} for {f.sample["passengers"]})')
        s.picture('at its gate')
    with t.step('flights.many_back') as s:
        mine = t.page.evaluate("() => globalThis.aerodtDiagnostics.globe.cockpit.entityId")
        there = own(t)
        t.page.locator('.manual-exit').filter(visible=True).first.click()
        t.until(f'() => !({SEATED})()', 'out of the seat', 60)
        t.pause(3)
        after = next(a for a in fleet(t) if a['id'] == mine)
        s.note('given back', [there, after])
        s.expect(after['phase'] in ('parked', 'charging', 'boarding', 'charge') and abs(after['height'] - there['height']) < 3, 'it stands at its gate')
        s.picture('given back')
        s.note('clock', runs(t))
        select(t, mine)
        battery, people, text = strip(t)
        s.note('strip of the day', text[:400])
        s.expect(battery is not None, 'the strip shows its battery')
        s.picture('strip')
        # Whether the day has it back: the automatic pilot flies its next flight.
        given = runs(t)[1]
        pace(t, 8)
        end = time.time() + 300
        while time.time() < end and not any(a['id'] == mine for a in flying(t)):
            t.pause(1)
        again = [a for a in flying(t) if a['id'] == mine]
        pace(t, 1)
        s.note('its next flight', [given, runs(t)[1], again])
        s.expect(again, 'the automatic pilot flies its next flight')
        s.note('strip of the next flight', strip(t)[2][:400])
        s.picture('its next flight')
