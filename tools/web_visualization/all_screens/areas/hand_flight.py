"""One flight by hand from its gate to the next flight: taxi, take-off, autopilot, landing, passengers, charger, next flight."""
import json
import time

from areas.cockpit import SEATED, ask_one_aircraft, pick
from flows import clock, play, runs, small_day, view
from pilot import Hands, away, bearing, turn
from steps import NotShown, scene

AREA = 'Flight by hand'
PORTS = ('잠실', '수서')  # 3 km, the nearest two

# What the pilot reads from the instruments. A goal moves the 3D stick, the lever and the pedals as the hand on them does
# (cockpit_view.js: the drag of a lever ends in these calls); setStick makes small movements smaller, which is undone here.
HAND = """goal => {
  const k = globalThis.aerodtDiagnostics.globe.cockpit, c = k?.readControls();
  if (goal && c?.enabled) {
    const r = Math.min(1, Math.hypot(goal.roll, goal.pitch)), d = r > .001 ? (.04 + .96 * Math.pow(r, 2 / 3)) / Math.hypot(goal.roll, goal.pitch) : 0;
    k.onControl('throttle', goal.throttle); k.onControl('stick', {x: goal.roll * d, y: goal.pitch * d}); k.onControl('yaw', goal.yaw);
  }
  const s = k?.readManual()?.sample, u = k?.readPsu(), p = u?.procedure;
  return {at: performance.now() / 1000, mode: c?.mode, hands: c && [c.enabled, c.throttle], sample: s, flight: u?.flight_id, stage: p?.stage, text: p?.text, reason: p?.reason,
    next: p?.next, chart: p?.ground_chart, gates: p && [p.departure_fato, p.departure_gate, p.arrival_fato, p.arrival_gate],
    reports: p?.reports, said: p?.communications}}"""
PLAN = "() => globalThis.aerodtDiagnostics.globe.cockpit.readManual().plan"
PRESS = """([box, words]) => {const b = [...document.querySelectorAll(box + ' button')]
    .find(n => n.textContent.trim() === words || (words === '*' && n.matches('.cockpit-mfd-actions > button')));
  if (!b || b.disabled) return false; b.click(); return b.textContent.trim()}"""


class Flight:
    """The seat: moves the controls, reads the instruments, and asks and reports what the PSU display offers."""

    def __init__(self, t, step):
        self.t, self.step, self.hands = t, step, Hands()
        self.state, self.asked, self.began, self.log = None, {}, time.time(), []
        self.look()

    def look(self, goal=None):
        before = self.state
        self.state = self.t.page.evaluate(HAND, goal)
        self.seconds = self.state['at'] - before['at'] if before else .2
        return self.state

    @property
    def sample(self):
        return self.state['sample']

    def say(self, words):
        place = self.sample['position']
        line = f"{time.time() - self.began:.0f} s {words}: {place['altitude_m']:.0f} m, {self.sample['speed_mps']:.1f} m/s, {self.state['stage']}, {self.state['reason']}"
        if self.state['hands'] and not self.state['hands'][0]:
            line += ', the controls are not in the hand'
        self.log.append(line)
        self.t.log('    ' + line)

    def ask(self, *kinds):
        """Presses the button of the PSU display when it offers one of these. A request that was held is made again after some seconds."""
        offer = self.state['next'] or {}
        kind = offer.get('kind')
        if kind in kinds and offer.get('enabled') and time.time() - self.asked.get(kind, 0) > 6:
            pressed = self.t.page.evaluate(PRESS, ['.cockpit-psu-mfd', '*'])
            if pressed:
                self.asked[kind] = time.time()
                self.say('pressed ' + pressed)

    def until(self, what, goal, done, seconds, kinds=(), wait=.12):
        """Flies `goal()` until `done()`, and asks the PSU for these kinds of things meanwhile."""
        self.say(what)
        end, told = time.time() + seconds, time.time()
        while not done():
            if time.time() > end:
                raise NotShown(f'not within {seconds} s: {what}; {self.state["stage"]}: {self.state["reason"]}')
            if time.time() - told > 20:
                told = time.time()
                self.say('  on the way')
            self.ask(*kinds)
            self.t.page.wait_for_timeout(int(wait * 1000))
            self.look(goal())

    def has(self, kind):
        return kind in (self.state['reports'] or {})

    def ground(self):
        return self.sample.get('ground_handling') or {}


def way(chart):
    return [[p['longitude_deg'], p['latitude_deg']] for p in chart['points']]


def taxi(f, points, what, near=.5):
    """Along the drawn way on the deck, and stand at its end."""
    left = list(points)
    places = [f.sample['position']] + [dict(longitude=longitude, latitude=latitude) for longitude, latitude in left]
    length = sum(away({'position': one}, two) for one, two in zip(places, left))

    def goal():
        while len(left) > 1 and away(f.sample, left[0]) < 2:
            left.pop(0)
        return f.hands.roll_to(f.sample, left[0])
    f.until(what, goal, lambda: len(left) == 1 and away(f.sample, left[0]) < near and f.sample['speed_mps'] < .1, max(180, 90 + 1.5 * length))


def legs(plan, *stages):
    return [point for leg in plan['legs'] if leg.get('stage') in stages for point in leg['path']]


def fly_there(t, s, f):
    """From the gate of the departure to the gate of the arrival."""
    plan = t.page.evaluate(PLAN)
    t.folder.mkdir(parents=True, exist_ok=True)
    (t.folder / 'plan.json').write_text(json.dumps(plan, ensure_ascii=False), encoding='utf-8')
    still = f.hands.still
    f.until('to the taxi permission', still, lambda: f.state['stage'] == '지상 이동 허가' and f.state['chart']['points'], 400, ['departure'])
    (t.folder / 'chart_out.json').write_text(json.dumps(f.state, ensure_ascii=False), encoding='utf-8')
    taxi(f, way(f.state['chart']), 'to the take-off pad')
    s.picture('pad')
    f.until('to the take-off permission', still, lambda: f.state['stage'] == '이륙 허가', 300, ['takeoff'])
    cruise = legs(plan, 'cruise')
    height, here = cruise[0][2], [f.sample['position'][name] for name in ('longitude', 'latitude')]
    ahead = next(p for p in cruise + legs(plan, 'descent') if away(f.sample, p) > 300)
    course = bearing(f.sample, ahead)
    f.hands.still()
    f.until('up to the height of the route', lambda: f.hands.fly_to(f.sample, here, height, f.seconds, heading=course),
            lambda: (abs(f.sample['position']['altitude_m'] - height) < 6 and abs(turn(course - f.sample['heading_deg'])) < 5
                     and abs(f.sample['velocity_ned_mps'][2]) < 1.5), 240, ['report_airborne'])
    s.expect(f.has('report_airborne'), 'the take-off is reported')
    chart = way(f.state['chart'])
    pad, gate = chart[0], chart[-1]
    s.note('from pad to pad', round(away(f.sample, pad)))
    ap(t, s, f, plan, height)
    if f.state['mode'] == 'fixed_wing':
        t.page.evaluate("() => globalThis.aerodtDiagnostics.globe.cockpit.onControl('mode', 'multirotor')")
    s.picture('approach')
    f.until('to the arrival', lambda: f.hands.fly_to(f.sample, pad, height, f.seconds, fastest=18),
            lambda: away(f.sample, pad) < 12 and f.sample['speed_mps'] < 1.5, 420, ['arrival', 'approach'])
    f.until('to the approach permission', lambda: f.hands.fly_to(f.sample, pad, height, f.seconds, heading=course),
            lambda: f.state['stage'] in ('접근 허가', '착륙 요청 가능', '착륙 허가', '접근 보류'), 600, ['arrival', 'approach'])
    decks = t.page.evaluate("() => globalThis.aerodtDiagnostics.globe.vertiportLayer.contactDecks()")
    deck = next(d['height_m'] for d in decks if d['id'] == f.state['chart']['vertiport'])
    s.note('height of the deck', round(deck, 1))
    f.until('down to 40 m over the pad', lambda: f.hands.fly_to(f.sample, pad, deck + 40, f.seconds, heading=course),
            lambda: f.sample['position']['altitude_m'] < deck + 44, 300, ['landing'])
    f.until('to the landing permission', lambda: f.hands.fly_to(f.sample, pad, deck + 40, f.seconds, heading=course),
            lambda: f.state['stage'] == '착륙 허가', 400, ['landing'])
    f.until('onto the pad', lambda: f.hands.fly_to(f.sample, pad, deck - 5, f.seconds, heading=course, sink=2 if f.sample['position']['altitude_m'] > deck + 9 else .7),
            lambda: not f.sample['airborne'], 240)
    s.picture('landed')
    f.until('to the gate it is given', still, lambda: f.state['chart']['points'] and f.state['stage'] == '도착 지상 이동', 240, ['report_landed'])
    taxi(f, way(f.state['chart']), 'to the gate', near=.4)
    f.until('to the report at the gate', still, lambda: f.has('report_gate'), 90, ['report_gate'])


def ap(t, s, f, plan, height):
    """Rotors forward, the autopilot on, and wait until it gives the aircraft back at the approach."""
    t.page.evaluate("() => globalThis.aerodtDiagnostics.globe.cockpit.onControl('mode', 'fixed_wing')")
    f.until('rotors forward', lambda: {'throttle': .6, 'roll': 0, 'pitch': 0, 'yaw': 0},
            lambda: f.sample['tilt_deg'] >= 86 and f.sample['speed_mps'] > 33, 90, ['report_airborne', 'arrival'])
    s.expect(t.page.evaluate(PRESS, ['', 'AP OFF']), 'the button AP OFF')
    t.pause(1.5)
    f.look()
    first = dict(f.sample['autopilot'])
    s.note('AP at the beginning', first)
    s.fact('AP takes over', bool(first['enabled']))
    if first['enabled']:
        s.picture('autopilot')
        flown = []
        f.until('the autopilot flies', lambda: flown.append(f.sample), lambda: not f.sample['autopilot']['enabled'], 600, ['arrival', 'approach'], wait=.4)
        s.note('under the autopilot', {
            'seconds': round(flown[-1]['time_s'] - flown[0]['time_s']), 'm/s from, to': [round(e(x['speed_mps'] for x in flown)) for e in (min, max)],
            'height from, to': [round(e(x['position']['altitude_m'] for x in flown)) for e in (min, max)],
            'most bank': round(max(abs(x['roll_deg']) for x in flown), 1), 'least tilt': round(min(x['tilt_deg'] for x in flown))})
        s.fact('AP gives back', f.sample['autopilot']['message'])


@scene('manual.ground')
def to_the_next_flight(t):
    t.start()
    with t.step('manual.ground') as s:
        small_day(t, before=ask_one_aircraft, run=False, ports=PORTS)
        if not t.page.evaluate(SEATED):
            play(t)
        t.until(SEATED, 'the cockpit opens by itself', 240)
        t.pause(3)
        if t.page.locator('#scenario-play, #scenario-mini-play').filter(visible=True).count():
            play(t)
        s.note('clock', runs(t))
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
            turnaround(t, s, f)
        finally:
            f.say('end')
            s.note('the flight', f.log)
            s.note('day', clock(t))


GROUND = '.cockpit-turnaround-mfd'
STRIP = """() => {const tile = [...document.querySelectorAll('#aircraft-dashboard *')].find(n => n.children.length
    && /^배터리/.test(n.textContent.trim()) && n.textContent.trim().length < 24);
  return tile ? Number(/\\d+(\\.\\d+)?/.exec(tile.textContent)?.[0]) : null}"""


def seat(t, inside):
    """Out of the cockpit to look at the aircraft from outside, or back into it: menu 시점 of the bar."""
    if t.page.evaluate(SEATED) == inside:
        return
    view(t, 'pilot' if inside else 'chase')
    t.until(f"() => Boolean(({SEATED})()) === {'true' if inside else 'false'}", 'the seat' if inside else 'the view from outside', 60)
    t.pause(1)


def turnaround(t, s, f):
    """The buttons of the display TURNAROUND one after another."""
    seen, still = [], f.hands.still

    def press(name, seconds=60):
        f.until('until ' + name + ' can be pressed', still, lambda: t.page.evaluate(PRESS, [GROUND, name]), seconds)
        t.pause(.6)
        f.look()
        g = f.ground()
        seen.append([name, g.get('phase'), g.get('label')])

    def phase(name, seconds=240):
        f.until('until ' + name, still, lambda: f.ground().get('phase') == name, seconds, wait=.3)
        g = f.ground()
        seen.append([g['phase'], g.get('door_state'), g.get('passengers_remaining')])
        return g

    if t.button('조작 패널 닫기').count():
        t.press('조작 패널 닫기')
    t.page.evaluate(PRESS, [GROUND, '확대'])
    s.fact('buttons', t.lines(GROUND + ' .cockpit-mfd-actions button'))
    aboard = f.sample['passengers']
    s.fact('passengers', aboard)
    s.note('battery at the gate', round(f.sample['battery_pct']))
    s.note('battery on the strip', t.page.evaluate(STRIP))
    s.expect(abs((t.page.evaluate(STRIP) or 0) - f.sample['battery_pct']) < 2, 'the strip shows the battery of the flight itself')
    press('문 열기')
    phase('door_open')
    s.picture('door_open')
    press('승객 하차')
    seat(t, False)
    t.pause(7)
    s.picture('passengers go')
    f.look()
    s.note('aboard while they go', f.ground().get('passengers_remaining'))
    g = phase('awaiting_charge')
    # The walks depend on where in the gate the aircraft stands, which no two flights by hand share to the centimetre.
    s.fact('gate and charger', [g.get('gate'), g.get('charger_id')])
    s.expect(24 < g['alighting_duration_s'] < 30 and 12 < g['crew_walk_s'] < 18, 'the walks of the passengers and the crew')
    s.note('seconds of the walks, heading', [g['alighting_duration_s'], g['crew_walk_s'], f.sample['heading_deg']])
    s.expect(g.get('passengers_remaining') == 0, 'all passengers are out')
    seat(t, True)
    press('충전 요청')
    seat(t, False)
    t.pause(3)
    s.picture('crew')
    phase('charging')
    first, wide = f.sample, []

    def filling():
        wide.append((f.sample['time_s'], f.sample['battery_pct']))
        return len(wide) > 3 and f.sample['time_s'] - first['time_s'] > 25
    f.until('while it charges', still, filling, 60, wait=.3)
    s.picture('charging')
    rising = [x for x in wide if x[1] < 99.99]
    s.fact('charge in percent a minute', round((rising[-1][1] - rising[0][1]) / (rising[-1][0] - rising[0][0]) * 60, 1))
    s.expect(s.facts['charge in percent a minute'] > 0, 'the battery fills')
    s.note('battery', [round(first['battery_pct'], 1), round(f.sample['battery_pct'], 1), 'on the strip', t.page.evaluate(STRIP)])
    seat(t, True)
    press('문 닫기')
    f.until('until the door is closed', still, lambda: f.ground().get('door_state') == 'closed', 30, wait=.3)
    g = f.ground()
    s.expect(g.get('turnaround_complete'), 'the turnaround is complete')
    s.fact('next flight', {name: (g.get('next_flight') or {}).get(name) for name in ('flight_id', 'origin', 'destination', 'target_soc_pct')})
    s.picture('next flight offered')
    before = f.state['flight']
    s.fact('talk with the PSU', [[x.get('kind'), x.get('state'), x.get('reason')] for x in f.state['said'] or [] if x.get('state') != 'hold'])
    press('다음 비행 이어가기', 1500)
    f.until('the next flight', still, lambda: f.state['flight'] != before and f.ground().get('phase') == 'idle', 30)
    t.pause(3)
    f.look()
    s.note('battery when it goes on', [round(f.sample['battery_pct'], 1), 'on the strip', t.page.evaluate(STRIP)])
    s.fact('flight after that', f.state['flight'])
    s.fact('gates after that', f.state['gates'])
    s.fact('passengers after that', f.sample['passengers'])
    s.fact('stages after that', [x.get('stage') for x in t.page.evaluate(PLAN)['legs']])
    s.note('stage after that', [f.state['stage'], f.state['text'], f.state['reason']])
    s.fact('ground steps', seen)
    s.picture('goes on')
