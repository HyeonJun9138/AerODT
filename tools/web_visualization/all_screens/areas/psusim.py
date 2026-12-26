"""Traffic rules (PSUSim): rules with examples, the timetable they give, comparison, saving, the rules of the simulator."""
from steps import numbers, scene

AREA = 'Traffic rules (PSUSim)'
ADDRESS = '#/uam/design_analysis/psu'


def tab(t, name):
    t.page.locator('.pl-tabs button', has_text=name).first.click()


def settled(t):
    t.until("() => !document.querySelector('.pl-root [aria-busy=true]') && !/계산|분석 중/.test(document.querySelector('.pl-studio .pl-status, .pl-status')?.textContent ?? '')",
            'the calculation ends', 90)
    t.settle()


@scene('psusim.rules', 'psusim.analyze', 'psusim.compare', 'psusim.save')
def rules(t):
    t.start()
    t.open(ADDRESS, '.pl-root')
    with t.step('psusim.rules') as s:
        t.see('.pl-tabs button')
        s.fact('tabs', t.lines('.pl-tabs button'))
        tab(t, '시간표 규칙')
        t.see('.pl-flow .pl-rule--otherwise', 60)
        settled(t)
        s.fact('situations', t.lines('#pl-design ~ * .pl-situation, .pl-side .pl-situation'))
        t.page.locator('[data-situation="no_stand"]').click()
        s.fact('rules', t.lines('#pl-design .pl-rule__summary'))
        s.expect(len(s.facts['rules']) >= 1, 'sentences of the rules')
        s.fact('example', t.text('.pl-example__caption'))
        count = t.page.locator('#pl-design .pl-rule').count()
        t.press('규칙 추가')
        t.until("n => document.querySelectorAll('#pl-design .pl-rule').length > n", 'the added rule', argument=count)
        settled(t)
        s.picture()
        t.page.locator('#pl-design .pl-rule', has=t.page.locator('.pl-rule__tools')).last.get_by_role('button', name='삭제').click()
        t.until("n => document.querySelectorAll('#pl-design .pl-rule').length === n", 'the rule is gone', argument=count)
        settled(t)
    with t.step('psusim.analyze') as s:
        tab(t, '시간표 결과')
        t.see('.vs-tiles', 60)
        settled(t)
        figures = s.fact('figures', t.tiles('#pl-impact'))
        s.expect(any(numbers(v) for v in figures.values()), 'figures of the timetable')
        rows = [i for i in range(t.page.locator('.pl-situation').count())]
        if not t.page.locator('.pl-event__open').count():
            for index in rows:
                t.page.locator('.pl-compare__row').nth(index).click()
                if t.page.locator('.pl-event__open').count():
                    break
        s.fact('records', t.lines('.pl-event')[:5])
        s.picture()
        t.page.locator('.pl-event__open').first.click()
        t.see('.pl-scene__map svg, .pl-scene__map canvas')
        clock = t.text('.pl-clock')
        s.fact('moment', clock)
        s.fact('decision', t.text('.pl-scene__caption'))
        t.page.locator('.pl-frame button[aria-label="재생"], .pl-bar__tools button', has_text='재생').first.click()
        t.until("before => document.querySelector('.pl-clock').textContent !== before", 'the scene plays', argument=clock)
        s.picture('scene')
    with t.step('psusim.compare') as s:
        tab(t, '시간표 결과')
        settled(t)
        t.press('현재 결과를 비교 기준으로')
        tab(t, '시간표 규칙')
        t.page.locator('.pl-docmenu__summary').click()
        choices = t.page.locator('.pl-open option').evaluate_all('nodes => nodes.map(n => [n.value, n.textContent])')
        s.fact('templates', [c[1] for c in choices])
        other = next(c[0] for c in choices if c[0].startswith('template:') and 'simulation' not in c[0])
        t.page.locator('.pl-open').select_option(other)
        ask = t.page.locator('.vs-ask button').filter(visible=True).first
        t.pause(.5)
        if ask.is_visible():
            ask.click()
        settled(t)
        tab(t, '시간표 결과')
        settled(t)
        s.fact('figures', t.tiles('#pl-impact'))
        s.fact('baseline', t.text('.pl-baseline__text'))
        s.fact('situations before and now', t.lines('.pl-compare__row'))
        s.expect(any('→' in line for line in s.facts['situations before and now']), 'both results beside each other')
    with t.step('psusim.save') as s:
        tab(t, '시간표 규칙')
        t.page.locator('.pl-docmenu__summary').click()
        t.fill('규칙집 이름', '둘러보기 규칙집')
        t.answer_to(lambda: t.press('규칙집 저장'), '/psu-lab')
        settled(t)
        t.page.locator('.pl-docmenu__summary').click()
        t.until("() => [...document.querySelectorAll('.pl-open option')].some(o => o.textContent.includes('둘러보기 규칙집'))", 'the rules in the list')


@scene('psusim.apply')
def simulator(t):
    t.start()
    t.open(ADDRESS, '.pl-root')
    with t.step('psusim.apply') as s:
        t.page.locator('.pl-tabs button').first.click()
        t.see('.pl-native-rule', 60)
        s.fact('situations', t.lines('.pl-side .pl-situation'))
        t.page.locator('[data-psu-group="no_stand"]').click()
        s.fact('rules', t.lines('.pl-native-rule__head'))
        value = t.page.get_by_role('spinbutton', name='선착륙 시 게이트 예상 대기')
        old = float(value.input_value())
        value.fill(str(int(old + 5 if old < 85 else old - 5)))
        value.press('Tab')
        t.answer_to(lambda: t.press('시뮬레이터 설정 저장'), '/api/')
        t.settle()
        s.fact('status', t.text('.pl-status'))
        s.picture()
        t.page.reload()
        t.see('.pl-native-rule', 60)
        t.page.locator('[data-psu-group="no_stand"]').click()
        s.fact('kept after a reload', float(t.page.get_by_role('spinbutton', name='선착륙 시 게이트 예상 대기').input_value()) != old)
        s.expect(s.facts['kept after a reload'], 'the simulator keeps the value')
