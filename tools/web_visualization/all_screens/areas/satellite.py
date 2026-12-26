"""Satellites: real time list, simulation of the cluster, orbit design, eleven scenarios, the node of the research."""
from flows import MAP, opened
from steps import numbers, scene

from areas.home import research_task, unlock_research

AREA = 'Satellites'
NEAREST = """() => {
  const globe = globalThis.aerodtDiagnostics.globe, {C} = globe, scene = globe.viewer.scene, box = scene.canvas.getBoundingClientRect();
  const eye = scene.camera.positionWC, middle = [box.width / 2, box.height / 2], found = [];
  for (const item of globe.entityScene.items.values()) {
    const e = item.entity;
    if (e.kind !== 'satellite') continue;
    const place = C.Cartesian3.fromDegrees(e.longitude_deg, e.latitude_deg, e.altitude_m);
    if (C.Cartesian3.dot(place, eye) < 0 || C.Cartesian3.distance(place, eye) > C.Cartesian3.magnitude(eye)) continue;
    const p = C.SceneTransforms.worldToWindowCoordinates(scene, place);
    if (p) found.push([p.x + box.x, p.y + box.y, e.entity_id, Math.hypot(p.x - middle[0], p.y - middle[1])]);
  }
  return found.sort((a, b) => a[3] - b[3])[0].slice(0, 3);
}"""
SIM = '#/satellite/orbit_sim/'


def panel(t, name):
    """Opens one window of a studio from its bar."""
    button = t.page.locator('.adt-toolbar button, .adt-bar button, .so-root button, .od-root button').filter(has_text=name).filter(visible=True).first
    if button.count() and button.get_attribute('aria-pressed') != 'true':
        button.click()
        t.pause(.6)


@scene('sat.live')
def live(t):
    t.start()
    with t.step('sat.live') as s:
        t.open(MAP + '#/satellite/satellite_observation/live', timeout=180)
        opened(t)
        t.until("() => [...globalThis.aerodtDiagnostics.globe.entityScene.items.values()].filter(i => i.entity.kind === 'satellite').length > 20 || globalThis.aerodtDiagnostics.globe.items.size > 20",
                'satellites on the globe', 120)
        t.pause(3)
        s.note('satellites', t.page.evaluate("() => [...globalThis.aerodtDiagnostics.globe.entityScene.items.values()].filter(i => i.entity.kind === 'satellite').length"))
        tool = t.page.locator('.app-topbar__tools button').filter(visible=True).first  # 실시간 위성
        tool.click()
        t.see('.sat-ws')
        t.pause(1)
        s.fact('state of the data', t.lines('.sat-ws dt'))
        s.note('values', t.lines('.sat-ws dd'))
        s.picture('data')
        tool.click()
        # The satellite that stands nearest to the middle of the picture, on this side of the Earth, is clicked.
        t.pause(1)
        x, y, number = t.page.evaluate(NEAREST)
        t.page.mouse.click(x, y)
        t.until("() => document.querySelector('.adb-close')?.checkVisibility()", 'a satellite is chosen by a click', 20)
        t.pause(8)
        strip = t.page.evaluate("() => {let n = document.querySelector('.adb-close'); while (n && n.innerText.trim().length < 20) n = n.parentElement; return n?.innerText.replace(/\\s+/g, ' ').trim() ?? ''}")
        s.note('selected', [number, strip[:200]])
        s.expect(numbers(strip), 'values of the satellite')
        s.picture('chosen')
        view = t.page.locator('.app-topbar button').filter(has_text='시각화').filter(visible=True).first
        view.click()
        t.pause(.8)
        s.fact('view choices', t.lines('.space-view-pop button, .space-tools button, #satellite-display-menu button, [role=dialog] button'))
        s.expect(len(s.facts['view choices']) > 3, 'the choices for light, clouds and cities')
        s.picture('earth')


@scene('sat.run', 'sat.record', 'sat.scenario', 'sat.faults', 'sat.missions')
def run(t):
    t.start()
    root = '.so-root'
    clock = lambda: t.text('.so-run__time strong')
    with t.step('sat.run') as s:
        t.open(SIM + 'operations')
        t.see(root, 180)
        t.until("() => document.querySelector('.so-run__time strong')?.textContent", 'the clock of the run', 120)
        t.settle(40)
        t.press('초기화')
        t.pause(1.5)
        s.fact('at the start', clock())
        t.press('한 단계')
        t.pause(1.5)
        s.fact('one step', clock())
        s.expect(s.facts['one step'] != s.facts['at the start'], 'one step moves the clock')
        t.page.locator('.so-run__select').select_option(index=3)
        t.press('시작')
        before = clock()
        t.until("before => document.querySelector('.so-run__time strong').textContent !== before", 'the clock runs', 30, before)
        t.pause(6)
        s.fact('satellites', t.page.locator('.so-sat:not(.so-sat--head)').count())
        s.fact('tabs', t.lines('.so-tabs [role=tab]'))
        for index in range(t.page.locator('.so-tabs [role=tab]').count()):
            t.page.locator('.so-tabs [role=tab]').nth(index).click()
            t.pause(1.2)
            s.picture(str(index + 1))
        s.expect(s.facts['satellites'] >= 4, 'the satellites of the cluster')
    with t.step('sat.record') as s:
        panel = t.page.locator('.adt-float-toggle').filter(has_text='실행 구성').or_(t.page.locator('.adt-float-toggle[aria-label="실행 구성"]')).filter(visible=True).first
        closed = not t.page.locator('.so-run__record').is_visible()  # the link stands in the window 실행 구성
        if closed:
            panel.click()
            t.pause(.8)
        s.fact('file', [row[:3] for row in t.files('.so-run__record')])
        if closed:
            panel.click()
            t.pause(.8)
        s.expect(s.facts['file'], 'the link of the record')
    with t.step('sat.faults') as s:
        kinds = t.page.get_by_label('장애 종류')
        if not kinds.is_visible():
            t.page.locator('.adt-float-toggle').filter(has_text='장애 주입').or_(t.page.locator('.adt-float-toggle[aria-label="장애 주입"]')).filter(visible=True).first.click()
            t.pause(.8)
        s.fact('kinds', kinds.locator('button').all_text_contents())
        kinds.locator('button').first.click()
        t.press('주입')
        t.until("() => document.querySelector('.so-faults')?.children.length || document.querySelector('.so-fault .so-notice')?.textContent.trim()", 'the fault in the list, or a sentence', 40)
        s.fact('sentence', t.text('.so-fault .so-notice'))
        s.fact('listed', t.page.locator('.so-faults li, .so-faults > *').count() > 0)
        s.note('entry', t.lines('.so-faults li, .so-faults > *')[:3])
        s.expect(s.facts['listed'], 'the fault stands in the list')
        s.picture()
        release = t.page.locator('.so-faults button').first
        if release.count():
            release.click()
            t.pause(2)
            s.note('after the release', t.lines('.so-faults')[:2])
        t.press('일시정지')
    with t.step('sat.scenario') as s:
        choice = t.page.locator('.so-run__scenario')
        s.fact('scenarios', choice.locator('option').all_text_contents())
        s.expect(len(s.facts['scenarios']) == 5, 'free run and four scenarios')
        choice.select_option(index=1)
        t.pause(2)
        t.settle()
        for name in ('대체', '새 실행', '확인'):
            button = t.page.locator('dialog[open] button, [role=alertdialog] button').filter(has_text=name).filter(visible=True).first
            if button.count():
                button.click()
        fastest = t.page.locator('.so-run__select')
        fastest.select_option(index=fastest.locator('option').count() - 1)
        t.press('시작') if t.button('시작').count() else None
        t.until("() => [...document.querySelectorAll('.so-story .so-judged')].some(n => /완주|통과|충족/.test(n.textContent)) || /끝|완료|종료/.test(document.querySelector('.so-run__state')?.textContent ?? '')",
                'the scenario ends', 300)
        s.fact('verdict', t.lines('.so-story .so-judged'))
        s.fact('state', t.text('.so-run__state'))
        s.expect(s.facts['verdict'], 'a verdict of the scenario')
    with t.step('sat.missions') as s:
        t.page.locator('.so-tabs [role=tab]').filter(has_text='결과 분석').click()
        t.until("() => document.querySelectorAll('.so-missions > li').length >= 3 && !/계산 중/.test(document.querySelector('.so-missions__note')?.textContent ?? '')", 'three missions', 240)
        t.settle()
        s.fact('missions', t.lines('.so-missions > li'))
        s.fact('requirements', t.lines('.so-requirements > li')[:14])
        s.expect(len(s.facts['missions']) >= 3 and numbers(' '.join(s.facts['missions'])), 'values of three missions')


@scene('sat.orbit_design', 'sat.orbit_apply')
def orbits(t):
    t.start()
    with t.step('sat.orbit_design') as s:
        t.open(SIM + 'orbit')
        t.see('.od-root', 180)
        t.see('.od-root[data-run=done]', 180)
        t.settle(40)
        s.fact('missions', t.lines('.od-mission'))
        s.fact('results', t.lines('.od-glance, .od-figure'))
        s.expect(numbers(' '.join(s.facts['results'])), 'contact and revisit times')
        s.picture('results')
        t.page.locator('.od-guide button, .od-root button').filter(has_text='수치 입력').filter(visible=True).first.click()
        t.pause(.8)
        ways = t.page.locator('.od-layout button').filter(visible=True)
        s.fact('ways', t.lines('.od-layout button'))
        ways.last.click()
        t.pause(1)
        s.picture('numbers')
        field = t.page.locator('.od-orbits input, .od-form input').filter(visible=True).first
        s.fact('first field', field.get_attribute('aria-label') or field.get_attribute('data-field'))
        value = float(field.input_value())
        field.fill(f'{value + 20:g}')
        field.press('Tab')
        t.pause(1)
        t.see('.od-root[data-run=done]', 180)
        t.settle(40)
        s.fact('results with the new orbit', t.lines('.od-glance, .od-figure'))
        s.expect(s.facts['results with the new orbit'] != s.facts['results'], 'the results follow the orbit')
        station = t.page.locator('.od-stations input[data-field=latitude_deg]').first
        s.fact('ground stations', t.page.locator('.od-stations tr[data-station]').count())
        if station.count():
            station.fill('95')
            station.press('Tab')
            t.pause(1)
            s.fact('wrong latitude', t.lines('.od-alert'))
            s.expect(any(s.facts['wrong latitude']), 'a wrong latitude is refused')
            station.fill('36.4')
            station.press('Tab')
            t.pause(1)
        ways.first.click()
        t.pause(1)
        s.picture('guide')
    with t.step('sat.orbit_apply') as s:
        t.see('.od-root[data-run=done]', 180)
        t.press('이 설계로 실행 구성')
        t.pause(1)
        again = t.button('대체하고 적용')
        if again.count():
            again.click()
        t.pause(4)
        t.settle()
        s.fact('answer', t.lines('.od-notice'))
        s.picture('applied')
        t.open(SIM + 'operations')
        t.see('.so-root', 180)
        t.pause(5)
        t.settle()
        s.fact('satellites in the simulation', t.page.locator('.so-sat:not(.so-sat--head)').count())
        s.expect(s.facts['satellites in the simulation'] >= 1, 'the simulation has the satellites of the design')


@scene('sat.scenarios')
def scenarios(t):
    t.start()
    with t.step('sat.scenarios') as s:
        t.open(SIM + 'scenario')
        t.see('.osc-root', 180)
        t.settle(40)
        cases = t.page.locator('button.osc-row[data-scenario]').evaluate_all('nodes => nodes.map(n => n.dataset.scenario)')
        s.fact('cases', cases)
        steps = {}
        for index, case in enumerate(cases):
            row = t.page.locator(f'button.osc-row[data-scenario="{case}"]')
            row.scroll_into_view_if_needed()
            row.click()
            t.pause(1.5)
            marks = t.page.locator('button.osc-mark')
            steps[case] = marks.count()
            marks.last.click()
            t.pause(1.2)
            if index % 3 == 0:
                s.picture(case)
        s.fact('steps', steps)
        s.expect(len(cases) == 11 and all(n >= 3 for n in steps.values()), 'eleven cases with their steps')
        t.page.locator('button.osc-row').first.click()
        t.pause(1)
        t.page.locator('.osc-player .adt-btn--primary').click()
        t.pause(5)
        s.expect(t.drawn('.osc-scene') > 20, 'the globe of the case')


@scene('sat.concept')
def concept(t):
    t.start()
    with t.step('sat.concept') as s:
        unlock_research(t, '#/satellite')
        research_task(t, SIM + 'isdc_concept')
        t.see('iframe', 90)
        sheet = t.page.locator('iframe').filter(visible=True).first.content_frame
        sheet.locator('h1, h2').filter(visible=True).first.wait_for(timeout=60000)
        t.settle()
        tabs = sheet.locator('button, a, [role=tab]').filter(has_text='시나리오').or_(sheet.locator('button, a, [role=tab]').filter(has_text='SW ')).filter(visible=True)
        s.fact('tabs', tabs.all_inner_texts())
        titles = [sheet.locator('h1, h2').filter(visible=True).first.inner_text()]
        for index in range(tabs.count()):
            tabs.nth(index).click()
            t.pause(1.2)
            titles.append(sheet.locator('h1, h2').filter(visible=True).first.inner_text())
            s.picture(str(index + 1))
        s.fact('titles', titles)
        s.expect(len(set(titles)) >= 3, 'the parts of the document')
        s.expect(sheet.locator('svg').count() > 3, 'drawings')
