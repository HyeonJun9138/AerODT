"""연구실: the hall with the wind tunnel, thrust and simple bodies. 설계, steps 3 and 4: the controller of an own design and the flights that check it."""
import re
import time

from areas.aircraft_design import PAGES, fold, go_on, new_design
from areas.home import open_lab
from steps import numbers, scene

AREA = 'Aircraft analysis'
ROOM = '.fl-studio:not(.fd-room)'


def ready(t, seconds=180):
    t.see(ROOM, seconds)
    t.until("() => !document.querySelector('.fl-wait')?.checkVisibility() && document.querySelector('.fl-stage canvas')?.width > 100", 'the hall', seconds)
    t.settle()
    t.pause(3)


def do(t, name, wait=.8):
    t.page.locator(f'{ROOM} [data-do="{name}"]').filter(visible=True).first.click()
    t.pause(wait)


def there(t, name):
    return t.page.locator(f'{ROOM} [data-do="{name}"]').filter(visible=True).count() > 0


def actions(t, start=''):
    return t.page.locator(f'{ROOM} [data-do]').filter(visible=True).evaluate_all('(nodes, start) => [...new Set(nodes.map(n => n.dataset.do))].filter(d => d.startsWith(start))', start)


def values(t):
    return t.lines('.fl-inflight .fl-fact, .fl-stats .fl-fact, .fl-loads *, .fl-line, .fl-wake-readout *')[:30]


def slide(t, key, value):
    field = t.page.locator(f'{ROOM} input[type=range][data-key="{key}"], {ROOM} [data-key="{key}"] input[type=range], #fl-{key}').filter(visible=True).first
    field.evaluate("(n, v) => {n.value = v; n.dispatchEvent(new Event('input', {bubbles: true})); n.dispatchEvent(new Event('change', {bubbles: true}))}", str(value))
    t.pause(1.2)


@scene('lab.aircraft', 'lab.tunnel', 'lab.flow', 'lab.articles', 'lab.walk')
def hall(t):
    t.start()
    with t.step('lab.aircraft') as s:
        open_lab(t)
        ready(t)
        if there(t, 'tab:models'):
            do(t, 'tab:models')
        s.fact('aircraft', t.lines('.fl-preset-label'))
        s.expect(len(s.facts['aircraft']) >= 10, 'the ready aircraft')
        cards = t.page.locator('.fl-preset').filter(visible=True)
        cards.nth(1).click()
        t.pause(4)
        t.settle()
        s.fact('second', cards.nth(1).get_attribute('aria-pressed'))
        s.expect(t.drawn('.fl-stage canvas') > 20, 'the aircraft in the hall')
        s.picture('second')
        cards.nth(0).click()
        t.pause(3)
    with t.step('lab.tunnel') as s:
        s.fact('sheets', actions(t, 'tab:'))
        s.expect(s.facts['sheets'] == ['tab:models', 'tab:tunnel', 'tab:thrust'], 'aircraft, wind tunnel and thrust: what makes an aircraft is in 설계')
        do(t, 'tab:tunnel', 5)
        s.fact('modes', t.lines('.fl-segments button, .fl-heading')[:12])
        first = values(t)
        slide(t, 'speed', 30)
        fast = values(t)
        s.fact('at 30 m/s', fast)
        s.fact('values follow the wind', fast != first)
        s.expect(fast != first, 'the values follow the wind')
        for name in ('tab:powered', 'tab:thrust'):
            if there(t, name):
                do(t, name, 2)
                for load in ('load:hover',):
                    if there(t, load):
                        do(t, load, 2)
                s.fact(name, values(t))
                s.expect(numbers(' '.join(values(t))), f'values under {name}')
                s.picture(name.split(':')[1])
    with t.step('lab.flow') as s:
        do(t, 'tab:tunnel', 2) if there(t, 'tab:tunnel') else None
        s.fact('displays', t.page.locator(f'{ROOM} [data-choice], {ROOM} [data-flow], {ROOM} .fl-switch').filter(visible=True).evaluate_all('nodes => nodes.map(n => (n.dataset.choice ?? n.dataset.flow ?? n.textContent).trim().slice(0, 20))'))
        for name in ('유선', '연무', '표면 압력', '3D 압력', '추력 벡터'):
            button = t.page.locator(f'{ROOM} button, {ROOM} label').filter(has_text=name).filter(visible=True).first
            if button.count():
                button.click()
                t.pause(3)
                s.picture({'유선': 'lines', '연무': 'smoke', '표면 압력': 'pressure', '3D 압력': 'volume', '추력 벡터': 'thrust'}[name])
        if there(t, 'view:section'):
            do(t, 'view:section', 4)
            s.picture('section')
        s.expect(len(s.facts['displays']) >= 3, 'the displays of the flow')
        s.expect(t.drawn('.fl-stage') > 30, 'the flow is drawn')
        if there(t, 'view:orbit'):
            do(t, 'view:orbit')
    with t.step('lab.articles') as s:
        choice = t.page.locator(f'{ROOM} [data-article="kind"]').first
        s.fact('bodies', choice.evaluate("n => n.tagName === 'SELECT' ? [...n.options].map(o => o.textContent) : [...n.querySelectorAll('button')].map(b => b.textContent.trim())"))
        for value in choice.locator('option').evaluate_all('nodes => nodes.map(n => n.value)')[1:4]:
            choice.select_option(value)
            t.pause(3)
            s.fact(value, t.lines('.fl-piece-summary *, .fl-piece-result *')[:10])
            s.picture(value)
        s.expect(len(s.facts['bodies']) >= 6, 'the simple bodies')
        choice.select_option(index=0)
        t.pause(2)
    with t.step('lab.walk') as s:
        if not there(t, 'view:walk'):
            t.page.locator('.fl-views > summary').click()
            t.pause(.4)
        do(t, 'view:walk', 2)
        before = t.page.locator('.fl-stage canvas').first.screenshot()
        t.page.keyboard.down('w')
        t.pause(1.5)
        t.page.keyboard.up('w')
        t.pause(1)
        s.expect(t.page.locator('.fl-stage canvas').first.screenshot() != before, 'the view moves')
        s.fact('hint', t.lines('.fl-hint-walk'))
        s.picture()
        t.page.keyboard.press('Escape')


def told(t):
    """The two tables of the controller page: what the aircraft does, and its gains, before and after."""
    return t.lines('.fd-control .fd-tables tr')


@scene('lab.tune', 'lab.trial', 'lab.results')
def flights(t):
    """An own design in 설계: the quick comparison of eight sets of gains, gains by hand, then every manoeuvre that fits it."""
    t.start()
    new_design(t)
    go_on(t, 'model')
    go_on(t, 'control')
    with t.step('lab.tune') as s:
        t.until("() => /\\d/.test(document.querySelector('.fd-control .fd-tables')?.textContent ?? '')", 'the answer of the aircraft as it is', 60)
        first = told(t)
        s.fact('now', first)
        fold(t, 'quick').locator('[data-control="quick"]').scroll_into_view_if_needed()
        t.page.locator('[data-control="quick"]').click()
        t.until("() => !document.querySelector('.fd-control [data-busy]') && document.querySelectorAll('.fd-control .fd-tables thead th').length > 6", '32 flights', 300)
        t.settle()
        s.fact('best', told(t))
        s.expect(told(t) != first and numbers(' '.join(told(t))), 'the gains before and after')
        s.fact('graphs', t.lines('.fd-control .fd-graphs figcaption'))
        s.expect(len(s.facts['graphs']) == 4 and t.drawn('.fd-control .fd-graphs canvas') > 3, 'the graphs of both')
        s.picture('best')
        # A gain by hand: the graphs follow it, and it is a change of the design.
        fold(t, 'manual')
        field = t.page.locator('.fd-control input[type=number][data-gain="response"]')
        field.fill('1.2')
        field.press('Tab')
        t.pause(2)
        s.expect(any('조정값' in row for row in told(t)) and t.text('.fd-state') == '저장 전', 'a gain by hand stands beside the others')
        s.picture('by hand')
    with t.step('lab.trial') as s:
        go_on(t, 'check')
        s.fact('manoeuvres', t.page.locator('.fd-check [data-flight]').evaluate_all('nodes => nodes.map(n => n.dataset.flight)'))
        s.expect(len(s.facts['manoeuvres']) == 9, 'an aircraft with tilting rotors flies all nine')
        t.page.locator('[data-check="start"]').click()
        t.until("() => /\\d\\/\\d/.test(document.querySelector('.fd-check h2')?.textContent ?? '')", 'every manoeuvre is flown', 300)
        t.pause(4)
        s.fact('verdict', t.text('.fd-check h2'))
        s.fact('table', t.lines('.fd-check [data-flight]'))
        s.expect(all(numbers(row) for row in s.facts['table']), 'a result in every row')
        s.expect(t.drawn('.fd-stage canvas') > 10, 'the aircraft flies again on the stage')
        s.picture('flying')
    with t.step('lab.results') as s:
        s.fact('graphs', t.lines('.fd-check .fd-graphs figcaption'))
        s.expect(len(s.facts['graphs']) == 4 and t.drawn('.fd-check .fd-graphs canvas') > 3, 'height, speed, power and attitude')
        t.page.locator('.fd-check [data-flight="oei"] button').click()
        t.until("() => /모터 고장/.test(document.querySelector('.fd-player b').textContent)", 'the flight of the row that was pressed', 60)
        t.pause(3)
        s.fact('values', t.lines('.fd-readouts div'))
        s.expect(numbers(' '.join(s.facts['values'])), 'height, speed and power at this moment')
        s.picture('motor failure')
        # Another wind: the page says that the flights are of before.
        t.page.locator('.fd-check input[data-condition="wind_speed_mps"]').fill('8')
        t.page.locator('.fd-check input[data-condition="wind_speed_mps"]').press('Tab')
        t.pause(.6)
        s.expect('다시 검증' in ' '.join(t.lines('.fd-check .fd-chip, .fd-check footer')), 'other conditions ask for new flights')


def rounded(value):
    """Ten digits: the last ones of a sum differ between Python and C++."""
    return float(f'{value:.10g}') if isinstance(value, float) else value


@scene('lab.qualify')
def whole_tuning(t):
    """튜닝 시작 on step 3 of 설계: 30 sets of gains over 320 flights, the curves before and after, and one press to use them."""
    t.start()
    new_design(t)
    go_on(t, 'model')
    go_on(t, 'control')
    with t.step('lab.qualify') as s:
        began = time.time()
        with t.page.expect_response(lambda reply: re.search(r'flight-lab/controllers/[^/?]+$', reply.url), timeout=900000) as waiting:
            t.page.locator('[data-control="start"]').click()
            t.until("() => document.querySelector('.fd-control [data-busy]')", 'the chip 튜닝 중', 60)
            s.fact('buttons while it runs', t.page.locator('.fd-control footer button').evaluate_all('nodes => nodes.map(n => [n.textContent.trim(), n.disabled])'))
            s.picture('running')
        report = waiting.value.json()['report']
        s.note('seconds', round(time.time() - began))
        t.until("() => !document.querySelector('.fd-control [data-busy]')", 'the result stands', 60)
        t.settle()
        s.fact('report', {name: rounded(value) for name, value in report.items() if isinstance(value, (int, float, str, type(None))) and name != 'elapsed_s'})
        s.fact('gains', {name: [rounded(x) for x in value] if isinstance(value, list) else rounded(value) for name, value in report['gains'].items()})
        proposed = {name: report['design'][name] for name in ('response', 'damping', 'velocity_gain')}
        s.fact('proposed settings', proposed)
        s.fact('checks', [[row['case'], row['passed'], row.get('reason')] for row in report.get('checks', [])])
        s.fact('best candidates', [[row['index'], row['gains'], row['passed'], rounded(row['score'])] for row in report.get('candidates', [])[:5]])
        s.fact('shown', told(t))
        s.expect(report.get('selected') is not None and all(row['passed'] for row in report['checks']), 'a gain set that passes every case')
        s.expect(any('기본값' in row and '튜닝값' in row for row in told(t)), 'the tuned aircraft beside the one of before')
        s.picture('result')
        saved = t.answer_to(lambda: t.page.locator('[data-control="apply"]').click(), 'flight-lab/save', 60)
        t.until("() => /적용됨/.test(document.querySelector('.fd-control .fd-chip').textContent)", 'the gains are in use', 60)
        s.fact('saved', [saved['name'], saved['revision'], {name: saved['design'].get(name) for name in proposed}])
        s.expect(all(abs(saved['design'][name] - value) < 1e-9 for name, value in proposed.items()), 'the saved controller has the gains of the result')
        s.expect(any('튜닝값' in row for row in told(t)), 'the result stays on the page')
        s.expect(t.page.locator('.fd-step').nth(2).get_attribute('data-mark') == 'done', 'the step is marked as done')
        s.picture('saved')
        # Nothing stops a calculation, also not a user who goes away: it is there when he comes back.
        t.page.locator('[data-control="start"]').click()
        t.until("() => document.querySelector('.fd-control [data-busy]')", 'the second calculation is on the server', 60)
        t.open('#/home')
        t.settle()
        t.open(PAGES['control'])
        t.see('.fd-control', 60)
        t.until("() => /튜닝값/.test(document.querySelector('.fd-control .fd-tables')?.textContent ?? '')", 'the latest result by itself', 120)
        s.picture('came back')
