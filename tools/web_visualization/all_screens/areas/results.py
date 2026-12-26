"""Results of a day (운항 결과 조회) and the representative day at the present time (실시간 운항 모니터링)."""
import json
import re
import time

from flows import MAP, close_day, end_day, map_picture, opened, small_day, speed, wait_flying
from steps import Refused, numbers, scene

AREA = 'Results and monitoring'


def tab(t, name):
    t.page.locator('.oa-window [role=tab], .oa-tabs button, .oa-subtabs button').filter(has_text=name).filter(visible=True).first.click()
    t.pause(.8)
    t.settle()


@scene('results.overview', 'results.json', 'results.csv', 'results.sorties', 'results.facilities', 'results.causes', 'results.flows')
def results(t):
    t.start()
    small_day(t)
    speed(t, 10)
    wait_flying(t, 2)
    t.pause(90)
    end_day(t)
    close_day(t)
    t.open(MAP + '#/uam/design_analysis/operations/analysis')
    opened(t)
    with t.step('results.overview') as s:
        t.see('.oa-window', 60)
        saved = t.page.locator('.oa-window button').filter(has_text='까지').filter(visible=True).first
        saved.wait_for(timeout=60000)  # the day that was ended stands in the list of the saved ones
        saved.click()
        t.see('.oa-kpi', 90)
        t.settle()
        s.fact('tabs', t.lines('.oa-tabs button'))
        s.note('figures', t.lines('.oa-kpi'))
        s.fact('names', t.lines('.oa-kpi span:first-child, .oa-kpi dt'))
        s.expect(len(numbers(' '.join(s.notes['figures']))) >= 3, 'figures of the day')
    with t.step('results.sorties') as s:
        tab(t, '운항 내역')
        row = t.see('.oa-window tbody tr')
        s.fact('columns', t.lines('.oa-window thead th'))
        s.note('rows', t.page.locator('.oa-window tbody tr').count())
        head = t.page.locator('.oa-window thead th button, .oa-window thead th').filter(visible=True).nth(1)
        head.click()
        t.pause(.6)
        row = t.page.locator('.oa-window tbody tr').filter(visible=True).first
        s.note('first', row.inner_text())
        row.click()
        t.pause(1)
        t.settle()
        s.picture('one')
        s.expect(len(s.facts['columns']) >= 5, 'columns of the flights')
    with t.step('results.facilities') as s:
        for name in ('버티포트', '기체', '이착륙장'):
            tab(t, name)
            s.picture(name)
            s.fact(name, t.lines('.oa-window thead th')[:12])
            s.expect(t.page.locator('.oa-window tbody tr, .oa-window svg rect, .oa-window svg path').count() > 0, f'content under {name}')
    with t.step('results.causes') as s:
        for name in ('원인 분석', '대기 원인', '계획과 실제', '운항 판단'):
            found = t.page.locator('.oa-window [role=tab], .oa-tabs button, .oa-subtabs button').filter(has_text=name).filter(visible=True)
            if found.count():
                tab(t, name)
                s.picture(name)
        s.fact('texts', t.lines('.oa-subtabs button'))
    with t.step('results.json') as s:
        tab(t, '원인 분석')
        tab(t, '대기 원인')
        t.page.locator('.oa-window button').filter(has_text='JSON 내려받기').filter(visible=True).first.scroll_into_view_if_needed()
        def press():
            t.page.locator('.oa-window button').filter(has_text='JSON 내려받기').filter(visible=True).first.click()
            t.pause(3)
            if t.has_text('내려받기 실패'):  # the page asks for the file itself; the server of a developer gives no files of its own
                raise Refused('operations-diagnostics.json')

        path = t.download(press)
        content = json.loads(path.read_text(encoding='utf-8'))
        s.fact('parts', sorted(content))
        s.expect(path.stat().st_size > 500, 'the facts of the day in the file')
    with t.step('results.flows') as s:
        tab(t, '운항 판단')
        fold, read = t.page.locator('.oa-window details.oa-history').first, None
        for _ in range(60):  # read at once: the page draws this part anew every few seconds
            if fold.get_attribute('open') is None:
                fold.locator('summary').first.click()
            t.pause(.5)
            read = fold.evaluate("n => ({text: n.textContent, runs: n.querySelectorAll('select option').length, columns: [...n.querySelectorAll('thead th')].map(x => x.textContent), rows: n.querySelectorAll('tbody tr').length})")
            if read['rows']:
                break
        s.picture()
        s.fact('runs', read['runs'] > 0)
        s.fact('columns', read['columns'])
        s.note('rows', read['rows'])
        s.note('says', read['text'][:160])
        s.expect(s.facts['runs'] and s.facts['columns'], 'the messages between the parties')
    with t.step('results.csv') as s:
        tab(t, '운항 내역')
        t.see('.oa-export').click()
        t.pause(3)
        said = t.page.evaluate("() => document.body.innerText.trim().slice(0, 200)")
        s.fact('answer', said if said.startswith('{') else 'a file, or the page stays')
        if said.startswith('{'):
            s.cannot('the link has no work space of the window in it: the page is replaced by a sentence of the server (the same in both programs)')
        else:
            s.expect(t.page.locator('.oa-window').count(), 'the page stays')


NO_DAY = 'no representative day lies in this workspace: tools/build_aam_watch.py makes one, --extra lays it over the workspace'


@scene('watch.live', 'watch.time', 'watch.lists')
def watch(t):
    t.start()
    if t.page.evaluate("async () => (await fetch('/api/v1/aam-watch/clock')).status") == 503:
        for name in ('watch.live', 'watch.time', 'watch.lists'):
            with t.step(name) as s:
                s.cannot(NO_DAY)
        return
    top = lambda name: t.page.locator('button').filter(has_text=name).filter(visible=True).first.click()
    do = lambda name: t.page.locator(f'.aam-watch [data-do="{name}"]').filter(visible=True).first.click()
    with t.step('watch.live') as s:
        t.open(MAP + '#/uam/design_analysis/operations_watch')
        opened(t, 240)
        t.see('.aam-watch', 90)
        t.until("() => /\\d/.test(document.querySelector('.aw-regions')?.textContent ?? '')", 'the number of aircraft of the regions', 120)
        t.pause(4)
        s.fact('regions', [re.sub(r'\s*\d+$', '', name) for name in t.lines('.aw-regions button')])
        s.note('regions', t.lines('.aw-regions button'))
        s.note('cities', t.lines('.aw-city'))
        s.expect(map_picture(t) > 20, 'the map')
        s.picture('country')
        t.page.locator('.aw-regions button[data-region=seoul]').click()
        t.until("() => !globalThis.aerodtDiagnostics.globe.transitioning", 'the camera arrives', 40)
        t.pause(3)
        s.picture('seoul')
        top('운항 분석')
        t.until("() => /\\d/.test(document.querySelector('.aw-now')?.textContent ?? '')", 'the figures of the day', 60)
        s.note('figures', t.lines('.aw-metrics > *'))
        s.fact('names of the figures', t.lines('.aw-metrics > * > span'))
        s.expect(t.page.locator('.aw-ports > *').count() > 2, 'the busiest vertiports')
        s.picture('figures')
    with t.step('watch.time') as s:
        if not t.page.locator('.aam-watch footer').is_visible():
            top('시간 탐색')
        seek = lambda: float(t.page.locator('.aam-watch [data-w=seek]').input_value())
        t.see('.aam-watch footer')
        do('peak')
        t.pause(3)
        s.fact('busy hour', int(seek() // 3600))
        s.fact('aircraft in the busy hour', t.page.locator('.aw-regions button[data-region=all] b').inner_text())
        s.expect(numbers(s.facts['aircraft in the busy hour'])[0] > 10, 'more than ten aircraft in the busy hour')
        s.picture('busy')
        before = seek()
        do('next')
        t.pause(1)
        s.fact('a step ahead is five minutes', abs(seek() - before - 300) < 20)
        s.expect(s.facts['a step ahead is five minutes'], 'a step ahead')
        t.page.locator('.aam-watch [data-w=rate]').select_option('60')
        if t.page.locator('.aam-watch [data-do=play]').get_attribute('aria-label') == '계속':
            do('play')
        before = seek()
        t.until("before => Math.abs(document.querySelector('.aam-watch [data-w=seek]').value - before) > 60", 'the time runs at 60 times', 15, before)
        do('sync')
        t.pause(2)
        s.fact('back at the present', t.has_text('실시간') and not t.page.locator('.aam-watch').evaluate('n => /탐색 중/.test(n.innerText)'))
        s.note('time', time.strftime('%H:%M'))
        s.expect(s.facts['back at the present'], 'back at the present time')
    with t.step('watch.lists') as s:
        if not t.page.locator('.aw-tabs').is_visible():
            top('운항 분석')
        do('fleet')
        t.until("() => document.querySelector('.aw-fleet [data-w=rows]')?.children.length > 3", 'rows of aircraft', 30)
        s.picture('fleet')
        rows = lambda: t.page.locator('.aw-fleet [data-w=rows] > *').count()
        every = rows()
        t.page.locator('.aw-fleet input[type=search]').fill('잠실')
        t.pause(1.5)
        s.note('rows', [every, rows()])
        s.fact('the search takes rows away', 0 < rows() < every)
        s.expect(rows() < every, 'the search')
        do('schedule')
        t.until("() => document.querySelectorAll('.aw-plan-row').length > 3", 'rows of the schedule', 30)
        s.fact('columns', t.lines('.aw-plan-columns span'))
        s.picture('schedule')
        s.expect(t.page.locator('.aw-chart path').first.get_attribute('d'), 'the graph of the day')
