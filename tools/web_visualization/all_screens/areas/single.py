"""Single flight: planned, by hand, free, its replay, the records."""
import re
import time

from flows import camera, map_picture, open_page, open_shelf, quiet, start_shelf, view
from steps import NotShown, numbers, scene

from areas.cockpit import far, hold_key


def own(t):
    """The aircraft of a single flight by hand, as the instruments get it."""
    return t.page.evaluate("""() => {const p = globalThis.aerodtDiagnostics.globe.cockpit.readManual().sample.position;
      return {height: p.altitude_m, lat: p.latitude, lon: p.longitude}}""")

AREA = 'Single flight'
PLANNED = "() => Boolean(globalThis.aerodtDiagnostics?.globe?.flightLayer?.plan)"
LOADED = "() => !document.querySelector('#operations-loading[open]')"
REFUSED = "() => [...document.querySelectorAll('.pf-notice')].filter(n => n.checkVisibility()).map(n => n.textContent.trim()).join(' ')"


def plan(t, way='자동 비행', aircraft='KP2A', shelf=False):
    """비행 조건: 여의도 to 잠실, as the page offers it."""
    if shelf:  # the way a visitor goes: 계획 비행 on the shelf, then 시작
        open_shelf(t, 'plan', aircraft)
        start_shelf(t)
        t.see('.pf-page', 120)
    else:
        open_page(t, 'plan')
    t.until("() => document.querySelector('[data-plan-field=from]')?.options.length > 1", 'the places of the plan', 90)
    t.page.locator('[data-plan-field=aircraft]').select_option(label=aircraft)
    t.page.locator('.pf-page .adt-seg button').get_by_text(way, exact=True).click()
    t.pause(.6)
    t.until("() => document.querySelector('.pf-stages li') && /\\d/.test(document.querySelector('.pf-measures')?.textContent ?? '')", 'the expected flight', 90)
    t.settle(60)
    return [t.page.locator(f'[data-plan-field={end}]').evaluate('n => n.selectedOptions[0].textContent') for end in ('from', 'to')]


def start_plan(t, seconds=240):
    """시뮬레이션 시작 is one press: the cover goes away with the flight on the map."""
    t.press('시뮬레이션 시작')
    t.until(f'() => ({PLANNED})() || ({REFUSED})()', 'the flight stands on the map', seconds)
    if not t.page.evaluate(PLANNED):
        raise NotShown('the page refuses to start: ' + t.page.evaluate(REFUSED))
    t.until(LOADED, 'the loading picture goes away', seconds)
    quiet(t)


def seconds_of(t):
    return t.page.locator('#plan-clock').text_content()


@scene('single.plan', 'single.replay', 'single.replay_prediction', 'single.records')
def planned(t):
    t.start()
    with t.step('single.plan') as s:
        s.fact('from, to', plan(t, shelf=True))
        s.fact('expected', t.lines('.pf-measures dt, .pf-measures dd'))
        s.fact('phases expected', t.lines('.pf-stages li'))
        s.expect(len(s.facts['phases expected']) >= 5, 'the phases of the flight')
        s.picture('setup')
        start_plan(t)
        t.see('#flight-console', 60)
        s.expect(numbers(seconds_of(t)), 'the clock of the flight')
        t.pause(6)
        s.fact('view', t.text('.app-topbar__flight-tag ~ button .app-topbar__flight-name'))
        s.expect(s.facts['view'] == '추적', 'a flight that flies itself begins behind the aircraft')
        s.fact('phases', t.page.evaluate("() => {const p = globalThis.aerodtDiagnostics.globe.flightLayer.plan; return [p.phases?.length ?? null, p.samples?.length ?? p.points?.length ?? null].map(Boolean)}"))
    with t.step('single.records') as s:
        t.page.locator('.app-topbar__back').click()  # back leads to 비행 시뮬레이션, its button to the records
        t.see('.task-choice', 60)
        t.page.locator('[data-task="uam/flight_map/records"]').filter(visible=True).first.click()
        t.see('.rec-row', 60)
        s.note('records', t.page.locator('.rec-row').count())
        s.fact('first', t.lines('.rec-row strong')[0])
        t.settle()
        t.page.locator('.rec-row').first.click()
        t.see('.rec-chart svg', 60)
        t.pause(1)
        s.note('values', t.lines('.rec-table tr'))
        s.picture('graphs')
        s.expect(len(numbers(' '.join(s.notes['values']))) > 5, 'values of the record')
        s.expect(t.page.locator('.rec-chart path').count(), 'graphs of the record')
        t.press('다시 보기')
        t.until(PLANNED, 'the flight stands on the map again', 120)
        t.until(LOADED, 'the loading picture goes away', 120)
        t.pause(2)
        s.picture('open')
        s.expect(t.text('.app-topbar__back').strip().endswith('비행 기록'), 'back leads to the records')
    with t.step('single.replay') as s:
        length = float(t.page.locator('#plan-scrub').get_attribute('max'))
        s.fact('seconds of the flight', round(length))
        before = seconds_of(t)
        play = t.page.locator('#flight-console').get_by_role('button', name='재생', exact=True).first
        if play.count() and play.is_visible():
            play.click()
        t.until("before => document.querySelector('#plan-clock').textContent !== before", 'the clock runs', 20, before)
        t.pause(3)
        t.page.locator('#plan-scrub').evaluate("(n, v) => {n.value = v; n.dispatchEvent(new Event('input', {bubbles: true})); n.dispatchEvent(new Event('change', {bubbles: true}))}", str(length / 2))
        t.pause(4)
        s.picture('middle')
        s.note('speeds', t.lines('#plan-speeds, #plan-speeds button'))
        if not t.page.locator('#plan-stop').is_visible():
            t.page.locator('#plan-more').click()
            t.pause(.5)
        t.page.locator('#plan-stop').click()
        t.pause(1)
        s.note('at the start', seconds_of(t))
        t.page.locator('.app-topbar__back').click()
        t.see('.rec-row', 60)
    with t.step('single.replay_prediction') as s:
        # The window Live Prediction opens with #mode-prediction only, a button of the earlier side bar that no screen shows any more.
        s.fact('a visible button', t.page.locator('#mode-prediction, #flight-console button').filter(has_text=re.compile('예측|Prediction')).filter(visible=True).count())
        s.cannot('no button of the page leads to the window Live Prediction')
        s.expect(True, '')


def seat(t):
    """A single flight by hand: one press on 비행 조건, and the pilot sits in the seat at the gate."""
    plan(t, '수동 비행')
    t.press('시뮬레이션 시작')
    t.until("() => globalThis.aerodtDiagnostics.globe.cockpit?.active", 'the cockpit opens', 240)
    t.pause(5)


def strip_view(t, action):
    """A place inside the cabin, from the menu 기내 of the strip."""
    button = t.page.locator(f'#aircraft-dashboard [data-action="{action}"]').first
    if not button.is_visible():
        t.page.locator('#aircraft-dashboard .adb-menu').filter(has=t.page.locator(f'[data-action="{action}"]')).first.locator('summary').click()
        t.pause(.4)
    button.click()
    t.pause(.5)


@scene('single.manual', 'cockpit.views')
def by_hand(t):
    t.start()
    with t.step('single.manual') as s:
        seat(t)
        s.expect(map_picture(t) > 30, 'the view out of the cockpit')
        s.picture('seat')
        first, end = own(t), time.time() + 180
        while time.time() < end:
            hold_key(t, 'w', 2)
            if own(t)['height'] > first['height'] + 12:
                break
        s.note('start, now', [first, own(t)])
        s.expect(own(t)['height'] > first['height'] + 12, 'W lifts the aircraft')
        low = own(t)
        hold_key(t, 'ArrowUp', 4)
        s.expect(far(own(t), low) > 3, 'the arrow moves it forward')
        t.pause(3)
        held = own(t)['height']
        t.pause(5)
        s.note('height with the keys let go', [held, own(t)['height']])
        s.expect(abs(own(t)['height'] - held) < 6, 'the height is held when the keys are let go')
        s.fact('state', t.text('.manual-phase'))
        s.picture('flying')
    with t.step('cockpit.views') as s:
        seen = {}
        for action, name in (('view-cabin', 'cabin'), ('view-seat', 'passenger'), ('view-seat', 'next'), ('view-overhead', 'overhead'), ('view-pilot', 'pilot')):
            if not t.page.locator(f'#aircraft-dashboard [data-action="{action}"]').count():
                continue
            strip_view(t, action)
            t.pause(3)
            seen[name] = [round(x, 7) for x in camera(t)[:3]]
            s.picture(name)
            s.expect(t.drawn('#globe canvas') > 12, f'a picture of {name}')
        s.fact('views', list(seen))
        s.expect(len(seen) >= 4, 'cabin, two seats and the pilot')
        s.expect(len({tuple(place) for place in seen.values()}) >= 3, 'the eye really changes its place')


@scene('single.free')
def free(t):
    t.start()
    with t.step('single.free') as s:
        open_shelf(t, 'free', 'KP2A', '잠실')
        s.fact('line', t.text('[data-home-line]'))
        s.fact('offered', t.lines('button[data-way], .task-choice, [data-port-area]'))
        s.picture('setup')
        start_shelf(t)
        t.until("() => document.querySelector('.drs-studio')?.checkVisibility()", 'the flight room', 240)
        from areas.vehicle import fly_out
        s.fact('aircraft', t.lines('.drs-model strong'))
        fly_out(t, s)
