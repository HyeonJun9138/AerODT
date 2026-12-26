"""Radio coverage (CommSim): area, stations, receivers and corridor, analysis, saving."""
from steps import numbers, scene

AREA = 'Radio coverage (CommSim)'
ADDRESS = '#/uam/design_analysis/infrastructure'


def ready(t, seconds=120):
    t.until("() => document.querySelector('.cs-run')?.disabled === false", '전파 분석 can be pressed', seconds)


def tool(t, name):
    t.page.locator('.cs-tool-seg button', has_text=name).or_(t.page.locator(f'.cs-tool-seg button[aria-label="{name}"]')).first.click()


@scene('commsim.map', 'commsim.stations', 'commsim.receivers', 'commsim.analyze', 'commsim.save')
def radio(t):
    t.start()
    t.open(ADDRESS, '.cs-map')
    with t.step('commsim.map') as s:
        ready(t)
        t.settle()
        s.fact('status', t.text('.cs-status'))
        s.fact('views', t.lines('.cs-views button'))
        s.note('colours of the map', t.drawn('.cs-map'))
        s.cannot('The background map of this screen needs a V-World key; without one the map is a plain area, in both programs.')
    with t.step('commsim.stations') as s:
        t.page.locator('.cs-views button').nth(1).click()
        t.see('.cs-tool-seg')
        s.fact('tools', t.lines('.cs-tool-seg button'))
        t.press('분석 설정', exact=False)
        t.see('.cs-inspector')
        t.settle()
        before = t.page.locator('.cs-site-list > *').count()
        t.press('화면 중앙에 추가')
        t.until("n => document.querySelectorAll('.cs-site-list > *').length > n", 'the station in the list', argument=before)
        s.fact('stations before and after', [before, t.page.locator('.cs-site-list > *').count()])
        s.fact('fields', t.lines('.cs-inspector .cs-field'))
        s.picture()
        t.press('이 지상국 삭제')
        t.press('삭제')
        t.until("n => document.querySelectorAll('.cs-site-list > *').length === n", 'the station is gone', argument=before)
        t.press('화면 중앙에 추가')
    with t.step('commsim.receivers') as s:
        s.fact('tabs', t.lines('.cs-tabs button'))
        t.page.locator('.cs-tabs button').nth(1).click()
        s.fact('receiving conditions', t.lines('.cs-inspector .cs-field')[:12])
        t.press('지도에서 수신점 선택')
        x, y = t.middle('.cs-map')
        t.page.mouse.click(x + 64, y)  # near a station, so that there is a link to cut through
        t.pause(1)
        s.picture('point')
        corridor = t.page.locator('.cs-tabs button').filter(has_text='회랑')
        if corridor.count():
            corridor.first.click()
        t.press('지도에 회랑 그리기')
        for dx, dy in ((-160, 60), (-20, -80), (120, 40)):
            t.page.mouse.click(x + dx, y + dy)
        t.page.keyboard.press('Enter')
        t.pause(.6)
        s.fact('corridor', [line for line in t.lines('.cs-inspector *') if 'km' in line or ' m' in line][:4])
    with t.step('commsim.analyze') as s:
        # The analysis takes what is in sight. Nearer, the sight lies in the installed area and no provider is asked.
        for _ in range(4):
            nearer = t.page.locator('button[aria-label^="확대"]').filter(visible=True).first
            if not nearer.is_enabled():
                break
            t.page.keyboard.press('+')  # the key the button names; the button itself moves while the map is drawn
            t.pause(.4)
        answer = t.answer_to(lambda: t.page.locator('.cs-run').click(), '/comm-studio/analyze', 180)
        ready(t)
        t.settle(30)
        s.fact('cells', [answer['rows'], answer['cols'], answer['summary']])
        s.expect(answer['summary']['known'] > 0, 'cells with a level')
        if not t.page.locator('.cs-metrics').is_visible():
            t.press('분석 결과', exact=False)
        s.fact('figures', t.lines('.cs-metric'))
        s.expect(numbers(' '.join(s.facts['figures'])), 'figures of the coverage')
        for dx, dy in ((0, 0), (150, 0), (90, -20), (200, 20), (120, -40), (-60, -130)):  # until a point has a link: most cells lie among buildings without a height
            if dx:
                t.page.locator('.cs-tabs button').nth(1).click()
                t.press('지도에서 수신점 선택')
                t.page.mouse.click(x + dx, y + dy)
                t.pause(1)
                t.answer_to(lambda: t.page.locator('.cs-run').click(), '/comm-studio/analyze', 180)
                ready(t)
                t.pause(1)
            if t.page.locator('.cs-profile-wrap svg').count():
                s.note('point', [dx, dy])
                break
        s.expect(t.page.locator('.cs-profile-wrap svg *').count() > 5, 'the section along the link')
        s.picture()
        if t.button('전파 경로 재생').is_enabled():
            t.press('전파 경로 재생')
            t.pause(1.5)
            s.picture('path')
    with t.step('commsim.save') as s:
        t.page.locator('.cs-study__summary').click()
        t.fill('설계안 이름', '둘러보기 통신')
        t.answer_to(lambda: t.page.locator('.cs-study-form button', has_text='저장').first.click(), '/comm-studio')
        t.settle()
        if not t.page.locator('.cs-study-form').is_visible():
            t.page.locator('.cs-study__summary').click()
        t.until("() => document.querySelector('.cs-study-form').innerText.includes('둘러보기 통신') || document.querySelector('.cs-doc-name').textContent.includes('둘러보기 통신')", 'the study under its name')
        s.fact('status', t.text('.cs-status'))
