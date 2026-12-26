"""Walks that several areas share: the map with its aircraft, a small day of three vertiports, research rows.

The map is opened with the program's own ?diagnostics address. It hands out the globe, so that a step can read
where the aircraft are instead of guessing it from the picture; every action still goes through the buttons.
"""
import contextlib

from playwright.sync_api import Error as PlaywrightError

from steps import NotShown

MAP = '?diagnostics'
OPERATIONS = MAP + '#/uam/design_analysis/operations'
PORTS = ('여의도', '잠실', '상암')
QUIET = '#model-diagnostics,#frame-diagnostics,#frame-capture{display:none!important}'

FLEET = """() => {
  const globe = globalThis.aerodtDiagnostics?.globe;
  return [...(globe?.entityScene.items.values() ?? [])].filter(i => i.entity.kind === 'uam').map(i => ({
    id: i.entity.entity_id, model: i.assetId, phase: i.entity.flight_phase, height: Math.round(i.entity.altitude_m),
    speed: i.entity.speed_mps ?? null, lat: i.entity.latitude_deg, lon: i.entity.longitude_deg, shown: Boolean(i.model?.show)}));
}"""
RESTING = ('parked', 'landing', 'taxi', 'boarding', 'charging')


def quiet(t):
    for last in (False, False, True):
        try:
            t.page.add_style_tag(content=QUIET)
            return
        except PlaywrightError:  # the page is just loading itself a second time
            if last:
                raise
            t.pause(2)


def opened(t, seconds=180):
    """The loading picture is gone and the globe has drawn its ground."""
    t.until("() => globalThis.aerodtDiagnostics?.globe && !document.querySelector('#operations-loading[open]') && "
            "document.getElementById('loading')?.dataset.phase !== 'loading'", 'the map opens', seconds)
    quiet(t)
    t.until("() => {const s = globalThis.aerodtDiagnostics?.globe?.viewer?.scene; return s?.globe._surface?._tilesToRender?.length > 0}",
            'the ground of the map', 60)
    quiet(t)  # the page may have been loaded a second time in between


def ground_loaded(t, seconds=60):
    """All tiles of the ground asked for are there (or the wait is over: outside providers can be slow)."""
    try:
        t.until("() => globalThis.aerodtDiagnostics?.globe?.viewer.scene.globe.tilesLoaded", 'all tiles of the ground', seconds)
        return True
    except NotShown:
        return False


def open_map(t, address=''):
    t.open(OPERATIONS + address, timeout=180)
    opened(t)
    t.settle()


# 비행 조건 and 비행 기록 are pages of 비행 시뮬레이션 without the map: it is loaded when a flight is started there.
PAGES = {'plan': ('#/uam/flight_map/plan', '.pf-page'), 'records': ('#/uam/flight_map/records', '.rec')}


def open_shelf(t, way='free', aircraft=None, place=None):
    """비행 시뮬레이션 with what is chosen there: the way of flying, the aircraft and the place, by the names on the cards."""
    t.open(MAP + '#/drone', timeout=180)
    t.see('.task-choice', 60)
    t.until("() => !document.querySelector('.domain-arrival')", 'the list stands', 60)
    if t.page.locator(f'button[data-way="{way}"]').get_attribute('aria-pressed') != 'true':
        t.page.locator(f'button[data-way="{way}"]').click()
        t.pause(.5)
    if aircraft:
        take(t, '.task-choice', '[data-pick]', aircraft)
    if place:
        take(t, '.task-place', '[data-port-area]', place)
    t.settle()


def take(t, box, tabs, name):
    """A card of the shelf by its name: it lies on one of the tabs."""
    for tab in [None, *t.page.locator(tabs).all()]:
        if tab:
            tab.click()
            t.pause(.4)
        card = t.page.locator(box).filter(has=t.page.get_by_text(name, exact=True)).filter(visible=True)
        if card.count():
            card.first.click()
            t.pause(.5)
            return
    raise NotShown(f'{name} on the shelf')


def start_shelf(t):
    t.page.locator('.task-button--primary').filter(visible=True).first.click()
    t.pause(1)


def open_page(t, name):
    address, shown = PAGES[name]
    t.open(MAP + address, timeout=180)
    t.until("() => !document.querySelector('.studio-shell__loading') && !document.querySelector('.domain-arrival')", 'the page opens', 120)
    t.see(shown, 60)
    quiet(t)
    t.settle()


def control(t, name):
    """An item of the menu 컨트롤 at the right end of the bar: 운용 환경, 이해관계자, 라이브러리, 날씨, 설정, 시각화."""
    menu = t.page.locator('#app-operation-tools')
    if not menu.is_visible():
        t.page.locator('.app-topbar__more-button').click()
        t.see('#app-operation-tools')
    menu.locator('button', has_text=name).filter(visible=True).first.click()
    t.pause(.8)


def fleet(t):
    return t.page.evaluate(FLEET)


def flying(t):
    return [a for a in fleet(t) if a['phase'] not in RESTING and a['height'] > 150]


def wait_flying(t, count=1, seconds=420, model=''):
    t.until("([count, model]) => {const g = globalThis.aerodtDiagnostics?.globe; return [...(g?.entityScene.items.values() ?? [])]"
            ".filter(i => i.entity.kind === 'uam' && i.entity.altitude_m > 150 && !['parked', 'landing', 'taxi', 'boarding', 'charging']"
            ".includes(i.entity.flight_phase) && String(i.assetId).startsWith(model)).length >= count}",
            f'{count} aircraft in the air', seconds, [count, model])
    for _ in range(200):  # the one just counted may have come down to a stand meanwhile
        found = [a for a in flying(t) if str(a['model']).startswith(model)]
        if len(found) >= count:
            return found[0]
        t.pause(.3)
    raise NotShown(f'{count} aircraft in the air')


def choose_ports(t, ports=PORTS):
    t.see('label.dm-row-name', 60)
    for name in ports:  # one that is chosen already stays so: a click would take it out again
        row = t.page.locator('label.dm-row-name', has_text=name).filter(visible=True).first
        if not row.evaluate('label => label.control.checked'):
            row.click()
    t.settle()


def same_day(t, number='4711'):
    """동일 조건 반복 with a number of its own: the passengers of every walk are the same ones. Without it each timetable is another one."""
    if not t.page.locator('#dm-head-seed').is_visible():
        t.page.get_by_text('고급 설정', exact=True).filter(visible=True).first.click()
        t.pause(.6)
    if t.page.locator('#dm-head-seed').get_attribute('aria-expanded') != 'true':
        t.page.locator('#dm-head-seed').click()
    t.page.locator('#demand-seed-fixed').check()
    t.page.locator('#demand-seed').fill(number)
    t.settle()


def schedule(t, ports=PORTS, before=None, seconds=420):
    """운항 조건 to a finished timetable. `before(t)` may change the conditions first."""
    t.asked = ports, before
    done = "[...document.querySelectorAll('button')].some(b => b.textContent.trim() === '시뮬레이션에 적용' && b.checkVisibility())"
    empty = "[...document.querySelectorAll('p, div, span')].some(n => n.textContent.trim() === '버티포트 2곳 이상 선택 필요' && n.checkVisibility())"
    for last in (False, False, True):
        choose_ports(t, ports)
        if before:
            before(t)
        same_day(t)
        t.button('스케줄링 시작').click()
        t.until(f"() => {done}" + ('' if last else f" || {empty}"), 'the finished timetable', seconds)
        if t.page.evaluate(f'() => {done}'):
            break
        t.log('  the page says that fewer than two vertiports are chosen, chosen again')
    t.settle()


def apply_schedule(t, seconds=240, again=True):
    """The timetable becomes the day of the map. A day that an earlier scene left open is ended first, as the page asks for."""
    refused = "() => [...document.querySelectorAll('p, div, span')].some(n => /^기존 운항이 진행 중입니다/.test(n.textContent.trim()) && n.checkVisibility())"
    day = ("() => document.querySelector('#scenario-console:not([hidden]), #scenario-mini:not([hidden])')?.checkVisibility() "
           "&& [...(globalThis.aerodtDiagnostics?.globe?.entityScene.items.values() ?? [])].some(i => i.entity.kind === 'uam')")
    t.press('시뮬레이션에 적용')
    t.pause(3)
    if t.button('시뮬레이션에 적용').count() and not t.page.evaluate(refused) and not t.page.locator('#operations-loading[open]').count():
        # The page was still busy with the timetable and did not take the first click. When it did take it, the window
        # goes away under this one.
        with contextlib.suppress(PlaywrightError):
            t.button('시뮬레이션에 적용').click(timeout=5000)
    t.until(f"() => ({refused})() || ({day})()", 'the bar of the day and its aircraft', seconds)
    if t.page.evaluate(refused):
        if not again:
            raise NotShown('the page says that another day is still running')
        close_windows(t)
        t.page.locator('button').filter(has_text='운항 제어 다시 열기').filter(visible=True).first.click()
        t.pause(1)
        end_day(t)
        close_day(t)
        open_map(t, '/multi')
        schedule(t, *getattr(t, 'asked', (PORTS, None)))
        return apply_schedule(t, seconds, again=False)
    t.until("() => !document.querySelector('#operations-loading[open]')", 'the loading picture goes away', seconds)
    t.settle()


def close_windows(t):
    for name in ('패널 닫기', '시간표 닫기', '작업 닫기', '작업 닫기 (운항은 계속)'):
        found = t.button(name)
        if found.count() and found.is_visible():
            found.click()
            t.pause(.4)


def press_id(t, *names):
    """The button of the wide bar of the day or of the narrow one, whichever is on the screen."""
    t.page.locator(', '.join('#' + name for name in names)).filter(visible=True).first.click()
    t.pause(.4)


def wide(t):
    """The wide bar of the day."""
    if not t.page.locator('#scenario-console').is_visible() and t.page.locator('#scenario-restore').is_visible():
        press_id(t, 'scenario-restore')


def group(t, name):
    """Opens one of the menus of the bar: scenario-choose-speed, scenario-details, scenario-more."""
    wide(t)
    button = t.page.locator(f'#{name}')
    if button.get_attribute('aria-expanded') != 'true':
        button.click()
        t.pause(.5)


def speed(t, value):
    group(t, 'scenario-choose-speed')
    press_id(t, f'scenario-speed-{value}')


def play(t):
    press_id(t, 'scenario-play', 'scenario-mini-play')


def hold_day(t):
    press_id(t, 'scenario-pause', 'scenario-mini-pause')


def end_day(t):
    """운항 끝내기, and its question."""
    if t.page.locator('#scenario-mini-close').is_visible():  # the narrow bar; in the cockpit it is the only one
        press_id(t, 'scenario-mini-close')
    else:
        if not t.page.locator('#scenario-end').is_visible():
            group(t, 'scenario-more')
        press_id(t, 'scenario-end')
    t.see('#scenario-end-prompt')


def close_day(t, seconds=120):
    press_id(t, 'scenario-end-confirm')
    t.until("() => !document.querySelector('#scenario-console')?.checkVisibility() && !document.querySelector('#scenario-mini')?.checkVisibility()", 'the bar goes away', seconds)


def unfold(t):
    """The strip of the selected aircraft with its buttons: it can stand folded to one line."""
    button = t.button('요약 펼치기')
    if button.count():
        button.click()
        t.pause(.6)


def view(t, name):
    """The view of the aircraft in the middle, from the menu 시점 of the bar: pilot, chase, fpv, ground, top, map, the
    two ways of 추적 (heading, free) and, in a day of many aircraft, focus (기체 찾기)."""
    if not t.page.locator('#single-flight-views').is_visible():
        t.page.locator('.app-topbar button[aria-label="시점"]').filter(visible=True).first.click()
        t.pause(.4)
    name = {'cockpit': 'pilot'}.get(name, name)
    t.page.locator(f'#single-flight-views [data-chase="{name}"], #single-flight-views [data-view="{name}"]').click()
    t.pause(.5)


def act(t, name):
    """A button of the strip of the selected aircraft (data-action); opens the menu it lies in."""
    if name in ('focus', 'follow', 'cockpit') and t.page.locator('.app-topbar button[aria-label="시점"]').filter(visible=True).count():
        return view(t, 'free' if name == 'follow' else name)  # where the bar has the views the strip has readings only
    unfold(t)
    button = t.page.locator(f'#aircraft-dashboard [data-action="{name}"]').first
    holder = t.page.locator('#aircraft-dashboard .adb-menu').filter(has=t.page.locator(f'[data-action="{name}"], [data-follow="{name}"]')).first
    for _ in range(3):  # leaving the seat moves the strip, and that closes the menu again
        if button.is_visible():
            break
        holder.locator('summary').click()
        t.pause(.6)
    button.click()
    t.pause(.5)


def small_day(t, before=None, run=True, ports=PORTS):
    """A day of three vertiports, made and started with the buttons a user presses."""
    open_map(t, '/multi')
    schedule(t, ports, before)
    apply_schedule(t)
    close_windows(t)
    if run:
        play(t)


def select(t, name):
    """Chooses an aircraft and brings it into view, as a click on it does."""
    t.page.evaluate("id => {const g = globalThis.aerodtDiagnostics.globe; g.select(id); g.focus(true);}", name)
    t.see('#aircraft-dashboard', 30)
    t.until("() => !globalThis.aerodtDiagnostics?.globe?.approach", 'the camera arrives', 40)
    unfold(t)
    t.pause(1)


def tracking(t):
    return t.page.evaluate("() => {const g = globalThis.aerodtDiagnostics.globe; return [g.tracking, g.followStyle]}")


def camera(t):
    """Longitude, latitude, height and heading of the camera."""
    return t.page.evaluate("""() => {const g = globalThis.aerodtDiagnostics.globe, c = g.viewer.camera, p = c.positionCartographic, d = 180 / Math.PI;
      return [p.longitude * d, p.latitude * d, p.height, c.heading * d, c.pitch * d]}""")


def clock(t):
    return t.page.evaluate("() => document.querySelector('#scenario-clock')?.textContent || document.querySelector('#scenario-mini-clock')?.textContent")


def runs(t, seconds=30):
    """The clock of the day goes on."""
    before = clock(t)
    t.until("before => (document.querySelector('#scenario-clock')?.textContent || '') !== before", 'the clock of the day runs', seconds, before)
    return [before, clock(t)]


def map_picture(t):
    return t.drawn('#globe canvas')
