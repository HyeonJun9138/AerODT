"""비행 시뮬레이션 since AAM has three parts: the ways of flying on its shelf, a design of one's own from the first step into
the seat, wing flight of the other air taxis, and the page of the records."""
from areas.aircraft_design import go_on, new_design
from areas.drone import AREA as ROOM_AREA  # the same part of the program: 비행 시뮬레이션
from areas.drone import ROOM, STUDIO, arrive, begin, choose_model, enter, heading, height, hold, state, take_off, view
from areas.single import LOADED, PLANNED, plan, start_plan
from flows import open_page, open_shelf, start_shelf, take
from steps import numbers, scene

AREA = ROOM_AREA
CARDS = """() => [...document.querySelectorAll('.task-choice')].filter(n => n.checkVisibility()).map(n => ({name: n.querySelector('.task-choice__name').textContent,
  why: n.disabled ? n.querySelector('.task-choice__hint')?.textContent ?? '' : null, chosen: n.getAttribute('aria-pressed') === 'true'}))"""


def way(t, name):
    t.page.locator(f'button[data-way="{name}"]').click()
    t.pause(.8)


def shown(t):
    """What the ways change on the page: the cards with the reason of a grey one, the places, the line, the name."""
    cards = t.page.evaluate(CARDS)
    return {'aircraft': [card['name'] for card in cards], 'grey': sorted({card['why'] for card in cards if card['why'] is not None}),
            'chosen': [card['name'] for card in cards if card['chosen']], 'line': t.text('[data-home-line]'),
            'places': t.page.locator('.task-place').filter(visible=True).count() > 0}


@scene('drone.ways')
def ways(t):
    t.start()
    with t.step('drone.ways') as s:
        open_shelf(t, 'free', 'KP2A', '잠실')
        s.fact('ways', t.lines('button[data-way]'))
        s.expect(s.facts['ways'] == ['자유 비행', '계획 비행', '동시 접속 비행'], 'three ways of flying')
        s.fact('자유 비행', shown(t))
        s.picture('free')
        s.expect(s.facts['자유 비행']['places'] and '잠실' in s.facts['자유 비행']['line'], 'a free flight has a place')
        way(t, 'plan')
        t.until("() => [...document.querySelectorAll('.task-choices__heading')].some(n => n.textContent.includes('개념 기체'))", 'the concept aircraft', 30)
        s.fact('계획 비행', shown(t))
        s.picture('plan')
        s.expect(not s.facts['계획 비행']['places'], 'a planned flight asks for its places on its own page')
        t.page.locator('[data-pick="vertical"]').click()
        t.pause(.6)
        grey = shown(t)
        s.fact('drones with a plan', grey)
        s.expect(grey['grey'] and all(grey['grey']) and not grey['chosen'], 'a drone is grey there and says why')
        s.picture('grey')
        t.page.locator('[data-pick="aam"]').click()
        way(t, 'together')
        t.see('[data-nickname]')
        t.until("() => /접속|게이트/.test(document.querySelector('[data-pilots]').textContent)", 'who is flying together', 30)
        s.fact('동시 접속 비행', shown(t))
        s.fact('nickname', t.page.locator('.task-pilots label span').first.inner_text())
        s.picture('together')
        s.expect('KP2A' in s.facts['동시 접속 비행']['chosen'], 'KP2A flies together')
        t.page.locator('[data-nickname]').fill('가온')
        t.page.reload()
        t.see('button[data-way]', 60)
        t.pause(2)
        s.expect(t.page.locator('button[data-way="together"]').get_attribute('aria-pressed') == 'true', 'the way is the one chosen last')
        s.expect(t.page.locator('[data-nickname]').input_value() == '가온', 'the name is kept')


def cruise(t, s, name, above=0):
    """In the seat, up, on the wing, a turn, and back to the rotors over the place."""
    begin(t)
    s.expect(view(t) == 'pilot', f'{name}: a flight by hand begins in the seat')
    t.pause(4)
    s.expect(t.drawn(f'{ROOM} canvas') > 12, f'{name}: the view out of the seat')
    s.picture(name + ' seat')
    if height(state(t)) < 3:
        take_off(t)
    t.page.evaluate('() => document.activeElement?.blur()')
    hold(t, 'w', 5)
    if above:
        t.page.keyboard.down('w')
        t.until(f"() => ({STUDIO}).state.altitude_m > {above}", f'{name}: {above} m of height', 90)
        t.page.keyboard.up('w')
    t.page.keyboard.press('t')
    t.until(f"() => ({STUDIO}).state.flight_regime === 'cruise'", f'{name}: wing flight', 200)
    t.until("() => document.querySelector('.drs-regime')?.textContent.includes('순항')", f'{name}: the panel says so', 10)
    fast = state(t)
    t.page.keyboard.press('2')
    t.pause(1.5)
    top = height(state(t))
    a, b = hold(t, 'ArrowRight', 5)
    s.expect(heading(a) != heading(b), f'{name}: it turns')
    s.expect(height(b) > top - 3, f'{name}: no height is lost in the turn')
    s.note(name, {key: round(value, 1) for key, value in fast.items() if key in ('speed_mps', 'airspeed_mps', 'altitude_m', 'battery_pct')})
    s.picture(name + ' wing')
    t.page.keyboard.press('t')
    t.until(f"() => ({STUDIO}).state.flight_regime === 'hover'", f'{name}: back to the rotors', 240)
    t.pause(3)
    s.expect(height(state(t)) > top - 5, f'{name}: no loss of height on the way back')


@scene('drone.cruise')
def air_taxis(t):
    """에어택시 and AMVLab 6인승; Joby S4 is flown under drone.transition."""
    t.start()
    with t.step('drone.cruise') as s:
        for name in ('에어택시', 'AMVLab'):
            enter(t)
            choose_model(t, name)
            cruise(t, s, name)
        s.fact('aircraft that flew on their wing', ['에어택시', 'AMVLab'])


@scene('drone.own_design')
def own_design(t):
    """The way the user described: a shape is made, and the same aircraft is flown from its seat."""
    t.start()
    with t.step('drone.own_design') as s:
        new_design(t, 'alto', '?diagnostics')  # the flight is read with them afterwards
        name = t.page.locator('.fd-room input[data-key=name]').filter(visible=True).first
        if not name.count():
            t.page.locator('.fd-room [data-do="part:body"]').filter(visible=True).first.click()
            t.pause(.6)
        name.fill('투어 비행기')
        name.press('Tab')
        t.pause(1)
        go_on(t, 'model')
        go_on(t, 'control')
        go_on(t, 'check')
        t.page.locator('.fd-next').click()
        t.until("() => [...document.querySelectorAll('.task-choice[aria-pressed=true]')].some(n => n.innerText.includes('투어 비행기'))", 'the design is chosen on the shelf', 90)
        t.settle()
        s.picture('shelf')
        way(t, 'free')
        take(t, '.task-place', '[data-port-area]', '광나루')
        start_shelf(t)
        arrive(t)
        s.fact('aircraft in the room', t.lines('.drs-model[aria-pressed=true] strong, .drs-model[aria-checked=true] strong'))
        s.expect(any('투어' in line for line in s.facts['aircraft in the room']), 'the design stands in the room')
        cruise(t, s, 'design', above=120)  # its pilot climbs over the hills himself, nothing lifts an own design over them


@scene('single.records')
def two_records(t):
    """Two flights beside each other, the three graphs, the search, and what the list says without a find."""
    t.start()
    with t.step('single.records') as s:
        for aircraft in ('KP2A', 'Joby S4'):
            plan(t, aircraft=aircraft)
            start_plan(t)
        open_page(t, 'records')
        t.see('.rec-row', 60)
        t.see('.rec-chart svg', 60)
        s.fact('columns of one record', t.lines('.rec-table thead th'))
        s.fact('rows', t.lines('.rec-table tbody th'))
        s.expect('비행 모델' in s.facts['rows'], 'what the record was calculated with')
        s.fact('graphs', t.lines('.rec-detail .adt-seg button'))
        drawn = {}
        for name in s.facts['graphs']:
            t.page.locator('.rec-detail .adt-seg button').get_by_text(name, exact=True).click()
            t.pause(1)
            drawn[name] = t.page.locator('.rec-chart path').first.get_attribute('d')
        s.expect(len(set(drawn.values())) == len(drawn) == 3, 'three different graphs')
        t.press('비교')
        t.until("() => document.querySelectorAll('.rec-row[aria-pressed=true]').length === 2", 'two records are chosen', 20)
        t.settle()
        s.fact('columns of two records', t.lines('.rec-table thead th'))
        s.expect(len(s.facts['columns of two records']) == 4, 'both records and the difference')
        s.note('table', t.lines('.rec-table tbody tr'))
        s.expect(any(sign in ' '.join(s.notes['table']) for sign in ('+', '-')), 'a difference with its sign')
        s.picture('two')
        count = t.page.locator('.rec-row').count()
        t.page.locator('.rec-side input[type=search]').fill('joby')
        t.pause(.6)
        found = t.page.locator('.rec-row').count()
        s.note('records, found', [count, found])
        s.expect(0 < found < count, 'the search keeps the flights of one aircraft')
        t.page.locator('.rec-side input[type=search]').fill('없는 기체')
        t.pause(.6)
        s.fact('nothing found', t.lines('.rec-list .adt-empty'))
        s.expect(s.facts['nothing found'], 'the list says that nothing was found')
        t.page.locator('.rec-side input[type=search]').fill('')
        t.press('비교')
        s.expect(numbers(t.text('.rec-table')), 'one record again')
        t.press('다시 보기')
        t.until(PLANNED, 'the flight stands on the map', 120)
        t.until(LOADED, 'the loading picture goes away', 120)
