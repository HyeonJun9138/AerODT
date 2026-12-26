"""Fleet planning: vertiports, demand, timetable, settings file, review, applying, example plan."""
from flows import PORTS, apply_schedule, choose_ports, open_map, same_day
from steps import numbers, scene

AREA = 'Fleet planning'


def part(t, name):
    """Opens one step of the wizard."""
    head = t.page.locator(f'#dm-head-{name}')
    if head.count() and head.get_attribute('aria-expanded') != 'true':
        head.click()
        t.pause(.5)


@scene('fleet.scope', 'fleet.demand', 'fleet.schedule', 'fleet.review', 'fleet.review_csv', 'fleet.settings_file', 'fleet.apply', 'fleet.recent')
def planning(t):
    t.start()
    with t.step('fleet.scope') as s:
        open_map(t, '/multi')
        t.see('label.dm-row-name', 60)
        s.fact('vertiports offered', t.page.locator('label.dm-row-name').count())
        choose_ports(t, PORTS)
        s.fact('chosen', t.lines('.dm-sum, #demand-scope-result')[:3])
        s.fact('steps', t.lines('.dm-head'))
        s.expect(any('3곳' in line for line in t.lines('.dm *')), 'three vertiports chosen')
    with t.step('fleet.demand') as s:
        heads = t.page.locator('.dm-head').evaluate_all("nodes => nodes.map(n => n.id)")
        s.fact('parts', heads)
        for head in heads[1:]:
            node = t.page.locator(f'#{head}')
            if not node.is_visible():
                t.page.get_by_text('고급 설정', exact=True).filter(visible=True).first.click()
                t.pause(.6)
            if node.get_attribute('aria-expanded') != 'true':
                node.click()
            t.pause(.6)
            t.settle()
            s.picture(head.removeprefix('dm-head-'))
            s.fact(head.removeprefix('dm-head-'), t.lines(f'#{head.replace("head", "body")} label, #{head.replace("head", "body")} .dm-figure')[:25])
        s.fact('readiness', t.lines('.sim-readiness'))
    with t.step('fleet.schedule') as s:
        same_day(t)
        t.button('스케줄링 시작').click()
        t.see('.scheduling, .sch-dialog, #scheduling', 30)
        s.picture('running')
        t.until("() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '시뮬레이션에 적용' && b.checkVisibility())",
                'the finished timetable', 420)
        t.settle()
        s.fact('totals', t.lines('.sr-totals'))
        s.expect(numbers(' '.join(s.facts['totals'])), 'flights and passengers')
    with t.step('fleet.review') as s:
        s.fact('tabs', t.lines('.sr-tabs button'))
        s.expect(t.drawn('#schedule-content') > 5, 'bars of the flights')
        t.page.locator('#schedule-tab-flights, .sr-tabs button').filter(has_text='비행편 목록').first.click()
        t.settle()
        t.see('.sr-table-scroll tbody tr')
        s.fact('first flights', t.lines('.sr-table-scroll tbody tr')[:6])
        s.picture('list')
        t.page.locator('.sr-tabs button', has_text='승객 배정').click()
        t.settle()
        s.picture('passengers')
        t.page.locator('.sr-tabs button').first.click()
    with t.step('fleet.review_csv') as s:
        s.fact('file', t.files('#schedule-review-download'))
        s.expect(s.facts['file'], 'the link of the timetable')
    with t.step('fleet.settings_file') as s:
        if not t.page.locator('#schedule-save-setup').is_visible():
            t.page.locator('button, summary').filter(has_text='스케줄링 기준').filter(visible=True).first.click()
            t.pause(.6)
        path = t.download(lambda: t.page.locator('#schedule-save-setup').click())
        s.fact('file', path.suffix)
        import json
        saved = json.loads(path.read_text(encoding='utf-8'))
        s.fact('keys', sorted(saved))
        s.expect(path.stat().st_size > 200, 'a file with the settings')
        table = t.download(lambda: t.page.locator('#schedule-review-download').click())
        s.fact('rows of the CSV', len(table.read_text(encoding='utf-8-sig').splitlines()))
    with t.step('fleet.apply') as s:
        apply_schedule(t)
        s.fact('aircraft on the map', t.page.evaluate("() => [...globalThis.aerodtDiagnostics.globe.entityScene.items.values()].filter(i => i.entity.kind === 'uam').length"))
        s.fact('bar', t.text('#scenario-overview') if t.page.locator('#scenario-overview').is_visible() else t.text('#scenario-mini'))
        s.expect(s.facts['aircraft on the map'] > 3, 'aircraft at their gates')
    with t.step('fleet.recent') as s:
        open_map(t, '/multi')
        t.see('#demand-review-open', 60)
        t.page.locator('#demand-review-open').click()
        t.see('#schedule-review')
        t.settle()
        s.fact('totals', t.lines('.sr-totals'))
        s.expect(numbers(' '.join(s.facts['totals'])), 'the timetable of before')


@scene('fleet.example')
def example(t):
    t.start()
    with t.step('fleet.example') as s:
        open_map(t, '/multi')
        t.see('label.dm-row-name', 60)
        t.page.get_by_text('고급 설정', exact=True).filter(visible=True).first.click()
        t.pause(.6)
        load = t.page.locator('#demand-plan-load')
        s.fact('button', load.count())
        if not load.count():
            s.cannot('No click leads to 예시 비행계획 적용: the page knows the view "example", and no address or button opens it. The server side is checked with the addresses.')
            return
        load.click()
        t.until("() => [...globalThis.aerodtDiagnostics.globe.entityScene.items.values()].some(i => i.entity.kind === 'uam')", 'aircraft of the example', 300)
        s.picture('loaded')
