"""Route design (TrafficSim): presets, drawing the network, facilities, traffic, analysis, saving."""
from steps import numbers, scene

AREA = 'Route design (TrafficSim)'
ADDRESS = '#/uam/design_analysis/routes'
MARKS = """() => [...document.querySelectorAll('.rs-map .rs-vertiport')].map(n => {const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]})"""


def network(t):
    return t.page.evaluate("""() => ['rs-vertiport', 'rs-waypoint'].map(c => document.querySelectorAll('.rs-map .' + c).length)
        .concat(document.querySelectorAll('.rs-links > *').length)""")


def mode(t, name):
    t.page.locator(f'.vs-modes button[data-mode="{name}"]').click()


def new(t, name):
    t.press('열기와 새로 만들기')
    t.press(name)
    ask = t.page.locator('.vs-ask button').filter(visible=True).first
    if ask.is_visible():
        ask.click()
    t.settle()


@scene('trafficsim.open', 'trafficsim.facilities', 'trafficsim.draw', 'trafficsim.save')
def drawing(t):
    t.start()
    t.open(ADDRESS, '.rs-map')
    with t.step('trafficsim.open') as s:
        t.settle()
        new(t, '빈 지도')
        s.fact('empty map', network(t))
        new(t, '수도권 예시')
        t.until("() => document.querySelectorAll('.rs-map .rs-vertiport').length", 'the example on the map')
        s.fact('example', network(t))
        t.page.locator('.vs-doc button', has_text='프리셋').click()
        t.see('.rs-region')
        s.fact('regions', t.lines('.rs-region'))
        s.picture('regions')
        t.page.locator('.rs-region').first.click()
        ask = t.page.locator('.vs-ask button').filter(visible=True).first
        t.pause(.5)
        if ask.is_visible():
            ask.click()
        t.until("() => document.querySelectorAll('.rs-map .rs-vertiport').length > 5", 'the network of the region')
        t.settle()
        s.fact('region', network(t))
    with t.step('trafficsim.facilities') as s:
        if not t.page.locator('.rs-catalog').is_visible():
            t.page.locator('.vs-doc button', has_text='프리셋').click()
        t.see('.rs-catalog-row')
        t.page.get_by_label('시설 검색').fill('잠실')
        t.pause(.5)
        s.fact('found by name', t.lines('.rs-catalog-row'))
        t.page.locator('.rs-catalog-row button').first.click()
        t.see('.rs-deck-drawing')
        s.expect(t.page.locator('.rs-deck-drawing circle').count() > 0, 'the drawing of the deck')
        s.picture()
        t.page.locator('.rs-catalog-row input[type=checkbox]').first.check()
        t.press('선택으로 새 항로망')
        ask = t.page.locator('.vs-ask button').filter(visible=True).first
        t.pause(.5)
        if ask.is_visible():
            ask.click()
        t.until("() => document.querySelectorAll('.rs-map .rs-vertiport').length === 1", 'only the chosen place on the map')
        t.settle()
        s.fact('network of the choice', network(t))
    with t.step('trafficsim.draw') as s:
        new(t, '수도권 예시')
        if t.page.locator('.rs-catalog').is_visible():
            t.page.locator('.rs-catalog button[aria-label="닫기"]').first.click()
        before = network(t)
        tools = t.page.locator('.rs-root .vs-tool').evaluate_all("nodes => nodes.map(n => n.getAttribute('aria-label'))")
        s.fact('tools', tools)
        # A vertiport and a waypoint on empty map, then the undo.
        x, y = t.middle('.rs-map')
        for name, place in (('버티포트', (x - 60, y + 190)), ('지점', (x + 40, y + 200))):
            if name in tools:
                t.page.locator(f'.rs-root .vs-tool[aria-label="{name}"]').click()
                t.page.mouse.click(*place)
        t.settle()
        after = network(t)
        s.fact('after drawing', [before, after])
        s.expect(after[0] == before[0] + 1 and after[1] == before[1] + 1, 'a vertiport and a waypoint are added')
        steps = []
        for _ in range(2):
            t.page.locator('.rs-root .vs-tool[aria-label^="되돌리기"]').click()
            t.pause(.6)
            steps.append(network(t))
        s.fact('after two times back', steps)
        s.expect(steps[-1] == before, 'back to the network of before')
        for _ in range(2):
            t.page.locator('.rs-root .vs-tool[aria-label^="다시 하기"]').click()
            t.pause(.6)
        s.expect(network(t) == after, 'and forward again')
        s.fact('checks', t.text('.vs-check-chip'))
        s.fact('order of the design', t.lines('.rs-step__label'))
        s.picture()
    with t.step('trafficsim.save') as s:
        t.fill('항로망 이름', '둘러보기 항로망')
        t.answer_to(lambda: t.press('저장'), '/route-studio')
        t.settle()
        s.fact('status', t.text('.vs-status'))
        t.press('열기와 새로 만들기')
        t.until("name => [...document.querySelectorAll('select[aria-label=\"항로 환경 불러오기\"] option')].some(o => o.textContent.includes(name))",
                'the study in the list of 열기', argument='둘러보기 항로망')


@scene('trafficsim.traffic', 'trafficsim.analyze', 'trafficsim.export')
def traffic(t):
    t.start()
    t.open(ADDRESS, '.rs-map')
    new(t, '수도권 예시')
    with t.step('trafficsim.traffic') as s:
        mode(t, 'operate')
        t.see('.rs-form')
        t.settle()
        s.fact('sections', t.lines('.rs-form .vs-card__title, .rs-form summary'))
        s.expect(len(s.facts['sections']) > 1, 'cards of the traffic settings')
        s.fact('totals', [line for line in t.texts() if numbers(line)][:30])
    with t.step('trafficsim.analyze') as s:
        t.answer_to(lambda: t.press('교통 분석'), '/route-studio/')
        t.see('.vs-results .vs-tiles', 120)
        t.settle()
        tiles = s.fact('figures', t.tiles('.vs-results'))
        s.expect(any(numbers(v) for v in tiles.values()), 'figures of the result')
        s.fact('cards', t.lines('.vs-results .vs-card__title'))
        clock = t.text('.vs-clock')
        t.page.locator('.vs-transport button[aria-label="재생"]').click()
        t.until("before => document.querySelector('.vs-clock').textContent !== before", 'the clock of the replay runs', argument=clock)
        t.until("() => document.querySelectorAll('.rs-map .rs-aircraft').length", 'aircraft on the map', 60)
        stop = t.page.locator('.vs-transport button[aria-label="멈춤"]')
        if stop.is_visible():
            stop.click()
        t.page.locator('.vs-slider').evaluate("e => {e.value = String(Number(e.min) + 1800); e.dispatchEvent(new Event('input', {bubbles: true}));}")
        t.pause(.6)
        s.fact('aircraft at 30 minutes', t.page.locator('.rs-map .rs-aircraft').count())
    with t.step('trafficsim.export') as s:
        mode(t, 'operate')
        t.settle()
        if t.page.locator('button').filter(has_text='교통 설정').filter(visible=True).count():  # the results lie over the settings
            t.page.locator('button').filter(has_text='교통 설정').filter(visible=True).first.click()
            t.pause(.6)
        button = t.page.locator('button').filter(has_text='기존 형식으로 내려받기').first
        button.scroll_into_view_if_needed()
        path = t.download(lambda: button.click())
        s.fact('file', path.name)
        s.expect(path.stat().st_size > 200, 'the network in the earlier format')
