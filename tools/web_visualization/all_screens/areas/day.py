"""The running day: its bar, its aircraft, and what a click on an aircraft opens."""
from flows import (apply_schedule, camera, clock, close_day, close_windows, control, end_day, fleet, flying, group, hold_day, open_map,
                   opened, play, press_id, runs, schedule, select, speed, tracking, view,
                   wait_flying, wide)
from steps import numbers, scene

AREA = 'Running day'


def weather(t):
    """날씨와 시간, with its part 출발 기상 open."""
    control(t, '날씨')
    t.see('.flight-weather')
    if t.page.locator('.flight-weather details').get_attribute('open') is None:
        t.page.locator('.flight-weather summary').click()
    t.pause(.5)


def positions(t):
    return {a['id']: (round(a['lat'], 6), round(a['lon'], 6), a['height']) for a in flying(t)}


@scene('day.play', 'day.speed', 'day.figures', 'day.aircraft', 'map.selected', 'map.follow', 'map.track', 'day.passengers', 'day.weather', 'day.capture', 'design.vertiport_panel', 'day.control_right', 'day.reload',
       'day.reset', 'day.end')
def day(t):
    t.start()
    open_map(t, '/multi')
    with t.step('day.weather') as s:
        weather(t)
        s.fact('fields', t.lines('.flight-weather label'))
        wind = t.page.get_by_label('풍속').filter(visible=True).first
        wind.fill('6')
        wind.press('Tab')
        t.pause(.5)
        s.fact('says', t.lines('.flight-weather .wx-summary, .flight-weather .wx-apply'))
        s.expect('6 m/s' in ' '.join(s.facts['says']), 'the wind is taken over')
        s.picture('before')
        t.page.keyboard.press('Escape')
        t.pause(.5)
    schedule(t)
    apply_schedule(t)
    close_windows(t)
    with t.step('day.play') as s:
        s.fact('state before', t.page.locator('#scenario-state').text_content())
        play(t)
        s.note('clock', runs(t))
        hold_day(t)
        t.pause(1)
        held = clock(t)
        t.pause(2)
        s.expect(clock(t) == held, 'the clock stands still in the pause')
        play(t)
        runs(t)
        s.fact('state', t.page.locator('#scenario-state').text_content())
    with t.step('day.speed') as s:
        speed(t, 10)
        # A computer with much other work reaches less than was asked.
        t.until("() => parseFloat((document.querySelector('#scenario-speed-actual').textContent.match(/[\\d.]+/) ?? [0])[0]) > 1.5", 'the day runs faster than the clock', 40)
        s.fact('asked', t.page.locator('#scenario-speed-requested').text_content())
        real = numbers(t.page.locator('#scenario-speed-actual').text_content())
        s.note('real', real)
        s.expect(real and real[0] > 1.5, 'the day runs faster than the clock')
    aircraft = wait_flying(t)
    speed(t, 1)
    with t.step('day.figures') as s:
        group(t, 'scenario-details')
        s.fact('names', t.page.locator('#scenario-figures .sc-figure').evaluate_all('nodes => nodes.map(n => n.dataset.id)'))
        s.note('values', t.lines('#scenario-figures .sc-figure'))
        s.expect(len(s.facts['names']) >= 3 and numbers(' '.join(s.notes['values'])), 'figures of the day')
    with t.step('map.selected') as s:
        select(t, aircraft['id'])
        s.fact('fields', t.lines('#aircraft-dashboard .adb-label'))
        s.note('values', t.lines('#aircraft-dashboard .adb-value'))
        s.expect(len(numbers(' '.join(s.notes['values']))) >= 3, 'height, speed and heading')
        s.expect(not any(v in ('', 'NaN') for v in s.notes['values']), 'no empty value')
        s.fact('name in the bar', t.text('.app-topbar__flight-name') != '')
    with t.step('day.aircraft') as s:
        s.note('route', t.text('#aircraft-dashboard .adb-route'))
        s.expect('→' in s.notes['route'], 'where it comes from and goes to')
        s.expect(numbers(s.notes['route']), 'how far it is')
    with t.step('map.track') as s:
        lines = t.page.evaluate("""() => {const s = globalThis.aerodtDiagnostics.globe.viewer.scene.primitives; let n = 0;
          const walk = p => {if (!p) return; if (p.constructor?.name === 'PolylineCollection' || p._polylines) n += p.length ?? 0; if (p._primitives) p._primitives.forEach(walk)};
          walk(s); return n}""")
        s.note('lines on the map', lines)
        s.expect(lines, 'the way flown and planned')
    with t.step('map.follow') as s:
        view(t, 'free')
        t.pause(2)
        first = camera(t)
        t.pause(3)
        s.expect(camera(t)[:2] != first[:2], 'the camera goes with the aircraft')
        t.page.locator('.app-topbar button[aria-label="시점"]').filter(visible=True).first.click()
        t.pause(.4)
        s.fact('choices', t.lines('#single-flight-views button'))
        for value in ('heading', 'free', 'map'):
            view(t, value)
            t.pause(2.5)
            s.fact(value, [tracking(t), t.page.locator(f'#single-flight-views [data-view="{value}"], #single-flight-views [data-chase="{value}"]').get_attribute('aria-pressed')])
            s.expect(s.facts[value][1] == 'true', f'{value} is chosen')
            s.picture(value)
        view(t, 'free')
    with t.step('day.passengers') as s:
        s.fact('switch', t.page.evaluate("() => {const b = [...document.querySelectorAll('#uam-display-menu button, #uam-display-menu label')].find(n => /승객/.test(n.textContent)); return b ? b.textContent.trim().slice(0, 40) : null}"))
        s.expect(s.facts['switch'], 'a switch for the passengers')
        gate = next((a for a in fleet(t) if a['phase'] in ('boarding', 'parked')), None)
        if gate:
            t.page.evaluate("id => {const g = globalThis.aerodtDiagnostics.globe; g.select(id); g.focus(true)}", gate['id'])
            t.pause(8)
        s.note('people drawn', t.page.evaluate("() => {const g = globalThis.aerodtDiagnostics.globe, p = g.passengers ?? g.passengerLayer ?? g.people; return p ? (p.items?.size ?? p.people?.length ?? p.count ?? 0) : null}"))
        s.picture()
    with t.step('day.weather') as s:
        close_windows(t)
        weather(t)
        t.until("() => /적용 중/.test(document.querySelector('.flight-weather')?.innerText ?? '')", 'the wind reaches the day', 60)
        s.fact('in the running day', t.lines('.flight-weather .wx-summary, .flight-weather .wx-apply, .flight-weather .wx-reason'))
        s.expect('6 m/s' in ' '.join(s.facts['in the running day']) and '적용 중' in ' '.join(s.facts['in the running day']), 'the day flies with this wind')
        s.picture()
        t.page.keyboard.press('Escape')
        t.pause(.5)
    with t.step('day.capture') as s:
        group(t, 'scenario-more')
        path = t.download(lambda: press_id(t, 'scenario-capture'))
        s.fact('picture', path.suffix)
        from PIL import Image
        shot = Image.open(path)
        s.note('size', shot.size)
        s.expect(len(set(shot.convert('RGB').resize((80, 50)).getdata())) > 100, 'the picture shows the map')
        for seconds in (6, 20):  # a busy computer needs some seconds for the first picture of a film
            group(t, 'scenario-more')
            press_id(t, 'scenario-record')
            t.pause(seconds)
            group(t, 'scenario-more')
            film = t.download(lambda: press_id(t, 'scenario-record', 'scenario-mini-record'))
            if film.stat().st_size > 8000:
                break
        s.fact('film', film.suffix)
        s.note('film size', film.stat().st_size)
        s.expect(film.stat().st_size > 8000, 'a film with a picture')
    with t.step('day.control_right') as s:
        second = t.watch(t.context.new_page())
        second.goto(t.page.url, wait_until='domcontentloaded')
        second.bring_to_front()
        first, t.page = t.page, second
        try:
            opened(t)
            t.pause(4)
            s.fact('second window', [name for name in ('재생', '일시정지', '운항 제어 다시 열기', '제어창 접기', '새 작업') if t.button(name, exact=False).count()])
            s.note('texts', t.lines('.app-toast, [role=status]')[:6])
            s.picture()
        finally:
            t.page = first
            second.close()
            first.bring_to_front()
        t.pause(1)
        s.note('first window runs', runs(t))
    with t.step('day.reload') as s:
        before = clock(t)
        t.page.reload(wait_until='domcontentloaded')
        opened(t)
        t.until("() => [...(globalThis.aerodtDiagnostics?.globe?.entityScene.items.values() ?? [])].some(i => i.entity.kind === 'uam')", 'the aircraft of the day are back', 120)
        t.until("() => [...document.querySelectorAll('button')].some(n => /운항 제어 다시 열기/.test(n.textContent) && n.checkVisibility()) || document.querySelector('#scenario-console:not([hidden]), #scenario-mini:not([hidden])')?.checkVisibility()",
                'the bar of the day, or the button that opens it again', 90)
        t.pause(2)
        again = t.button('운항 제어 다시 열기', exact=False)
        s.fact('offers the bar again', again.count() > 0)
        close_windows(t)
        if again.count():
            again.click()
        t.see('#scenario-console:not([hidden]), #scenario-mini:not([hidden])', 60)
        after = runs(t)
        s.note('clock before and after', [before, *after])
        s.expect(after[0] >= before, 'the day went on')
        hold_day(t)
        t.pause(1.5)
        held = clock(t)
        t.pause(2)
        s.expect(clock(t) == held, 'the same page still has the controls: the pause works')
        play(t)
        runs(t)
    with t.step('day.reset') as s:
        wide(t)
        if not t.page.locator('#scenario-restart').is_visible():
            group(t, 'scenario-more')
        press_id(t, 'scenario-restart', 'scenario-reset')
        t.pause(1)
        confirm = t.page.locator('[role=alertdialog], dialog[open], .sc-confirm, #scenario-end-prompt').filter(visible=True).first
        if confirm.count():
            s.fact('question', t.lines('[role=alertdialog] button, dialog[open] button, .sc-confirm button'))
            confirm.get_by_role('button').filter(has_not_text='취소').last.click()
        t.until("() => /06:0|05:5|00:0/.test(document.querySelector('#scenario-clock')?.textContent ?? '') || /대기|준비/.test(document.querySelector('#scenario-state')?.textContent ?? '')", 'the day stands at its start', 60)
        s.fact('clock', clock(t))
        s.expect(not flying(t), 'nothing flies')
    with t.step('design.vertiport_panel') as s:
        # The view stands before an aircraft at its gate: around it lies the deck, and a click on the deck asks for the vertiport.
        close_windows(t)
        parked = [a['id'] for a in fleet(t) if a['height'] is not None][:5]
        s.expect(parked, 'an aircraft at a gate')
        for name in parked:
            select(t, name)
            t.pause(3)
            place = t.page.evaluate("""() => {const g = globalThis.aerodtDiagnostics.globe, box = g.viewer.canvas.getBoundingClientRect();
              for (const [dx, dy] of [[0, 90], [120, 60], [-120, 60], [200, 0], [-200, 0], [260, 90], [-260, 90], [0, 160], [150, -60], [-150, -60], [320, 30], [-320, 30], [0, -120], [90, 200], [-90, 200]]) {
                const x = box.width / 2 + dx, y = box.height / 2 + dy;
                if (document.elementFromPoint(x + box.x, y + box.y) !== g.viewer.canvas) continue;
                const port = g.vertiportLayer.pick(g.pickInteraction({x, y}));
                if (port) return [x + box.x, y + box.y, port.id]}
              return null}""")
            if place:
                t.page.mouse.click(place[0], place[1])
                t.pause(4)
                if t.page.locator('.vp-selection-info').filter(visible=True).count():
                    break
        s.note('place', place)
        if s.expect(place, 'a deck to click'):
            t.see('.vp-selection-info', 20)
            t.until("() => !/불러오는 중/.test(document.querySelector('.vp-selection-info').innerText)", 'the vertiport', 40)
            t.pause(1.5)
            t.settle()
            s.fact('parts', t.lines('.vp-selection-info h2, .vp-selection-info h3, .vp-selection-info summary, .vp-selection-info button')[:12])
        s.picture()
        shut = t.page.locator('button[aria-label^="버티포트 정보"][aria-label$="닫기"]').filter(visible=True).first
        for _ in range(3):  # the bar of the day is hidden as long as this window is there
            if shut.count():
                shut.click()
                t.pause(1.5)
    with t.step('day.end') as s:
        play(t)
        runs(t)
        speed(t, 10)
        t.pause(20)
        end_day(t)
        s.fact('choices', t.lines('#scenario-end-prompt button'))
        s.picture('question')
        close_day(t)
        s.fact('aircraft left', len(fleet(t)))
        t.open('?diagnostics#/uam/design_analysis/operations/analysis')
        opened(t)
        t.see('.oa-window', 90)
        t.settle()
        s.picture('record')
        s.expect(t.page.locator('.oa-window').count() and not t.has_text('저장된 운항 기록이 없'), 'the record is there')
