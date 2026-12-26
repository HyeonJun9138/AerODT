"""Reconstruction of a drone's pictures (드론 영상 실사화): flight, recognition, position without GPS, records, photos, training."""
import time

from steps import Enough, numbers, scene

from areas.home import research_task, unlock_research

AREA = 'Drone view reconstruction'
ROOT = '.block-comparison'


def go(t, address='#/drone/ai_labs/reality_view'):
    unlock_research(t, '#/drone')
    research_task(t, address)
    t.see('.reality-stage', 120)
    t.see(ROOT, 120)
    t.settle(40)


NO_PICTURES = 'the campus is drawn from photographs of V-World: this server has no key of the user, so the page opens and says so, and no flight begins'


def flies(t, *names):
    """Whether the scene of the campus could be built. If not, the functions `names` show the page and its sentence only."""
    t.until("() => [...document.querySelectorAll('.block-controls .adt-btn--primary')].some(n => n.checkVisibility() && !n.disabled) || /읽을 수 없습니다/.test(document.body.innerText)",
            'the flight can begin, or a sentence why not', 180)
    if not t.has_text('읽을 수 없습니다'):
        return True
    for name in names:
        with t.step(name) as s:
            s.fact('settings', t.lines('.block-settings label > span')[:14])
            s.fact('sentence', [x for x in t.texts() if '읽을 수 없습니다' in x][:1])
            s.cannot(NO_PICTURES)
    return False


def view(t, name):
    button = t.page.locator(f'[data-view="{name}"]').filter(visible=True).first
    button.click()
    t.pause(1)
    t.until("() => !document.querySelector('.reality-sheet')?.hasAttribute('data-loading')", 'the page', 60)
    t.pause(1)


def field(t, label):
    return t.page.get_by_label(label, exact=True).filter(visible=True).first


def start(t, seconds=240):
    t.until("() => [...document.querySelectorAll('.block-controls .adt-btn--primary')].some(n => n.checkVisibility() && !n.disabled)", 'the flight can begin', 180)
    t.page.locator('.block-controls .adt-btn--primary').filter(visible=True).first.click()
    t.until("() => [...document.querySelectorAll('.block-comparison button')].some(n => /비행 종료/.test(n.textContent) && n.checkVisibility() && !n.disabled)", 'the flight begins', seconds)


def street(t):
    """The page inside the right half."""
    return next((f for f in t.page.frames if f != t.page.main_frame and f.evaluate("() => Boolean(document.querySelector('.street-map, #street-panel'))")), None)


def choice(t, key):
    """One of the choices of 비행 설정: course, weather, pilot, camera, level, traffic, wind."""
    return t.page.locator(f'.block-comparison select[data-{key}]').first


NO_MODEL = 'this server has no recognition (its models, or the environment they run in): the flight goes on without it'


def told(t):
    """The lines of the flight's panel on pictures taken and recognised, to be noted."""
    return [x for x in t.lines('.block-comparison') if ' Hz' in x or 'kbps' in x][:3]


def far(t):
    """The way flown so far, of the line 비행 거리."""
    return numbers(t.page.evaluate("() => document.querySelector('.block-comparison').innerText.match(/비행 거리\\s*([\\d.]+)/)?.[1] ?? '0'"))[0]


def recognised(t, seconds=0):
    """Whether the pictures come back recognised: how often stands in the panel of the flight."""
    end = time.time() + seconds
    while True:
        rate = t.page.evaluate("() => document.querySelector('.block-comparison').innerText.match(/인식 ([\\d.]+) Hz/)?.[1] ?? '0'")
        if numbers(rate)[0] > 0:
            return True
        if time.time() > end:
            return False
        t.pause(1)


def again(t):
    """The course is short: a function that needs the drone in the air gets a flight of its own."""
    ends = t.button('비행 종료', exact=False)
    if ends.count():
        ends.click()
        t.pause(2)
    start(t)


def answers(t):
    """How many of the flight's pictures each address of the recognition has answered, counted from now on: 'photoreal' with 200,
    'photoreal 429' with another number."""
    count = {}

    def answered(response):
        if '/api/v1/drone/urban/' in response.url and response.request.method == 'POST':
            name = response.url.split('/urban/')[1].split('?')[0] + ('' if response.status == 200 else f' {response.status}')
            count[name] = count.get(name, 0) + 1
    t.page.on('response', answered)
    return count


@scene('reality.course', 'reality.fly', 'reality.stereo', 'reality.photoreal', 'reality.visual_fix', 'reality.map_save')
def flight(t):
    t.start(width=1600)
    go(t)
    if not flies(t, 'reality.course', 'reality.fly', 'reality.stereo', 'reality.photoreal', 'reality.visual_fix', 'reality.map_save'):
        return
    with t.step('reality.course') as s:
        keys = ('course', 'level', 'traffic', 'weather', 'pilot', 'camera-mode', 'wind', 'wind-from')
        offered = {key: choice(t, key).locator('option').evaluate_all('nodes => nodes.map(n => [n.value, n.textContent])') for key in keys}
        s.fact('offered', offered)
        s.expect(all(len(offered[key]) > 1 for key in keys), 'every choice offers something')
        s.picture('first')
        kept = {key: choice(t, key).input_value() for key in keys}
        for key in keys:  # everything another way, then back
            other = next(value for value, name in offered[key] if value != kept[key] and '착륙' not in name)  # a landing takes the other choices away
            if choice(t, key).is_visible():
                choice(t, key).select_option(other)
            t.pause(.4)
        t.pause(4)
        s.picture('other')
        s.fact('chosen', {key: choice(t, key).input_value() for key in keys})
        s.expect(all(choice(t, key).input_value() != kept[key] for key in ('course', 'level', 'traffic', 'weather')), 'the choices stay')
        for key in keys:
            if choice(t, key).is_visible():
                choice(t, key).select_option(kept[key])
            t.pause(.4)
        t.pause(2)
    with t.step('reality.fly') as s:
        count = answers(t)
        start(t)
        end = time.time() + 200
        while far(t) < 2 and time.time() < end:  # the drone waits for its cameras first
            t.pause(2)
        before = far(t)
        t.pause(12)
        s.note('way', [before, far(t)])
        s.expect(far(t) > before + 5, 'the drone moves along its course')
        s.expect(t.drawn('.block-panes') > 40, 'the campus with its people and cars')
        s.picture('flying')
        t.page.locator('.block-controls .adt-btn--primary').filter(visible=True).first.click()  # 일시정지
        t.pause(2)
        held = far(t)
        t.pause(4)
        s.expect(far(t) == held, 'the flight pauses')
        t.page.locator('.block-controls .adt-btn--primary').filter(visible=True).first.click()
        t.pause(4)
        s.expect(far(t) > held, 'and goes on')
        s.fact('recognition', recognised(t, 20))
        if not s.facts['recognition']:
            s.cannot(NO_MODEL)
        else:
            objects = "() => Number(document.querySelector('.block-comparison').innerText.match(/객체 (\\d+)/)?.[1] ?? 0)"
            end = time.time() + 60  # the first pictures come slowly while the detector is made ready
            while (count.get('wide-traffic', 0) <= 20 or t.page.evaluate(objects) <= 5) and time.time() < end:
                t.pause(1)
            s.note('objects', t.page.evaluate(objects))
            s.expect(t.page.evaluate(objects) > 5, 'people and cars are recognised')
            s.expect(count.get('wide-traffic', 0) > 20, 'by the server, picture after picture')
            s.note('told', [told(t), dict(count)])
            s.picture('recognised')
    with t.step('reality.stereo') as s:
        if not recognised(t):
            s.fact('sentence', t.lines('.block-comparison [role=status]')[:2])
            s.cannot(NO_MODEL)
            raise Enough
        inner = street(t)
        if s.expect(inner, 'the reconstruction'):
            inner.locator('[popovertarget="street-layers"]').first.click()
            s.fact('layers', inner.evaluate("() => [...document.querySelectorAll('#street-layers button')].map(n => (n.firstChild?.textContent ?? '').trim())"))
            ground = inner.locator('[data-terrain]').first
            if s.expect(ground.count() and ground.is_visible(), 'the switch of the ground'):
                state = lambda: inner.evaluate("() => document.querySelector('[data-terrain-status]').textContent.trim()")  # noqa: E731
                ground.click()
                end = time.time() + 40
                while not numbers(state()) and time.time() < end:
                    t.pause(1)
                s.note('ground', [state(), told(t), dict(count)])
                s.picture()
                if not numbers(state()):
                    s.cannot(f'the ground from two pictures needs the graph of the surfaces, which the user gave up on 12 December: the page says "{state()}"')
                ground.click()
                s.expect(state() == '꺼짐', 'the switch turns off')
            t.page.keyboard.press('Escape')
    with t.step('reality.photoreal') as s:
        if not recognised(t):
            s.fact('sentence', t.lines('.block-comparison [role=status]')[:2])
            s.cannot(NO_MODEL)
            raise Enough
        again(t)
        recognised(t, 60)
        inner = street(t)
        button = inner.locator('[data-look="photo"]').first if inner else None
        if s.expect(button is not None and button.count(), 'the choice 실사화'):
            end = time.time() + 60
            while not (button.is_visible() and button.is_enabled()) and time.time() < end:
                t.pause(1)
            s.fact('possible', button.is_visible() and button.is_enabled())
            if s.facts['possible']:
                button.click()
                end = time.time() + 100  # the student is made ready first
                while count.get('photoreal', 0) < 5 and time.time() < end:
                    t.pause(1)
                t.pause(4)
                s.note('photographs', [told(t), dict(count)])
                s.expect(count.get('photoreal', 0) >= 5, 'the server paints the pictures')
                s.expect(button.get_attribute('aria-pressed') == 'true', 'the photograph is chosen')
                s.picture('photo')
                inner.locator('[data-look="model"]').first.click()
                t.pause(1)
                s.expect(button.get_attribute('aria-pressed') == 'false', 'and back to the models')
            else:
                s.cannot('the photoreal student or its environment is not on this server')
    with t.step('reality.visual_fix') as s:
        again(t)
        recognised(t, 60)
        switch = t.page.locator('.block-gps-denied').filter(visible=True).first
        if s.expect(switch.count(), 'the switch GPS 끊김'):
            switch.click()
            end = time.time() + 100  # the maps are read first
            while count.get('visual-fix', 0) < 20 and time.time() < end and recognised(t):
                t.pause(1)
            s.note('error', [t.lines('.block-visual-fix'), told(t), dict(count)])
            s.picture('denied')
            if recognised(t):
                s.expect(count.get('visual-fix', 0) >= 20, 'the pictures say where the drone is')
                s.expect(any(numbers(x) for x in t.lines('.block-visual-fix')), 'and the panel says how far off')
            else:
                s.cannot(NO_MODEL)
            switch.click()
            t.pause(2)
    with t.step('reality.map_save') as s:
        saves = t.page.locator('#export-observed-map')
        inner = next((f for f in t.page.frames if f.query_selector('#export-observed-map')), None)
        s.fact('offered', bool(inner and inner.locator('#export-observed-map').is_visible()) or bool(saves.count() and saves.is_visible()))
        if s.facts['offered']:
            path = t.download(lambda: inner.locator('#export-observed-map').click(), 90)
            s.expect(path.read_bytes().startswith(b'ply'), 'a file of points')
        else:
            s.cannot('the points come from the graph of the surfaces, which the user gave up on 12 December: the button stays away')
    ends = t.button('비행 종료', exact=False)
    if ends.count():
        ends.click()
        t.pause(2)


@scene('reality.forecast')
def by_hand(t):
    t.start(width=1600)
    go(t)
    if not flies(t, 'reality.forecast'):
        return
    with t.step('reality.forecast') as s:
        choice(t, 'pilot').select_option('manual')
        t.pause(1)
        start(t)
        t.pause(8)
        t.page.locator('.reality-stage').focus()
        t.page.keyboard.down('w')
        t.pause(3)
        t.page.keyboard.down('d')
        t.pause(3)
        s.picture('steering')
        inner = street(t)
        s.fact('line of the next seconds', bool(inner and inner.evaluate("() => Boolean(document.querySelector('.street-world canvas, .street-map canvas'))")))
        t.page.keyboard.up('d')
        t.page.keyboard.up('w')
        s.expect(numbers(t.page.evaluate("() => document.querySelector('.block-comparison').innerText.match(/지상 속도\\s*([\\d.]+)/)?.[1] ?? '0'"))[0] > 3, 'W flies the drone')
        s.expect(far(t) > 5, 'over the campus')
        if not recognised(t):
            s.cannot(NO_MODEL)
        else:
            s.expect(s.facts['line of the next seconds'], 'the picture with the way of the next seconds')
        ends = t.button('비행 종료', exact=False)
        if ends.count():
            ends.click()
            t.pause(2)


@scene('reality.receiver', 'reality.playback', 'reality.field_photo', 'reality.training')
def pages(t):
    t.start(width=1600)
    go(t)
    with t.step('reality.playback') as s:
        view(t, 'recordings')
        s.picture('empty')
        inner = next((f for f in t.page.frames if 'receiver.html' in f.url), None)
        s.fact('text', inner.evaluate("() => document.body.innerText.trim().slice(0, 200)") if inner else None)
        address = inner.url.split('?')[0] if inner else ''
        s.expect(inner and s.facts['text'], 'the page of the records')
        view(t, 'sample')
        t.pause(4)
        s.picture('sample')
        s.expect(t.drawn('.reality-sheet') > 25, 'the recorded sample')
        inner = next((f for f in t.page.frames if 'street.html' in f.url), None)
        # The film itself is not in the page: the panel carries the number of the picture that it shows.
        s.fact('the film of the sample', inner.evaluate("() => Boolean(document.querySelector('main').dataset.frame)"))
        s.expect(s.facts['the film of the sample'], 'the film of the sample is played')
    with t.step('reality.field_photo') as s:
        view(t, 'photos')
        t.pause(6)
        inner = next((f for f in t.page.frames if 'field_photo.html' in f.url), None)
        s.fact('buttons', inner.evaluate("() => [...document.querySelectorAll('button')].filter(b => b.checkVisibility()).map(b => b.textContent.trim())"))
        s.expect(t.drawn('.reality-sheet') > 25, 'the photograph with the model')
    with t.step('reality.training') as s:
        view(t, 'training')
        t.pause(3)
        inner = next((f for f in t.page.frames if 'urban_report.html' in f.url), None)
        s.fact('text', inner.evaluate("() => document.body.innerText.trim().slice(0, 300)"))
        s.expect(s.facts['text'] and '실패' not in s.facts['text'], 'the numbers of the training, not the news that they are missing')
    with t.step('reality.receiver') as s:
        page = t.watch(t.context.new_page())
        try:
            page.goto(address + '?session=' + 'a' * 32, wait_until='domcontentloaded')
            page.wait_for_timeout(3000)
            s.fact('waits for its sender', page.evaluate("() => document.body.innerText.trim().slice(0, 120)"))
            page.screenshot(path=str(t.folder / 'reality.receiver.jpg'), type='jpeg', quality=72)
            s.pictures.append('reality.receiver')
            s.expect(s.facts['waits for its sender'], 'the page of the receiver')
        finally:
            page.close()


@scene('drone.visual_landing')
def mark(t):
    """The landing course: the place is chosen in the picture of the camera below, and the aircraft lands on it."""
    t.start(width=1600)
    go(t)
    if not flies(t, 'drone.visual_landing'):
        return
    with t.step('drone.visual_landing') as s:
        landing = choice(t, 'course').locator('option').filter(has_text='착륙').first
        choice(t, 'course').select_option(landing.get_attribute('value'))
        t.pause(1)
        start(t)
        t.until("() => [...document.querySelectorAll('iframe')].some(f => f.contentDocument?.querySelector('.street-landing-image')?.checkVisibility())", 'the picture to choose in', 240)
        inner = street(t)
        recognised(t, 45)  # the detector is made ready first
        end = time.time() + 45
        while recognised(t) and not inner.locator('.street-landing-image').is_enabled() and time.time() < end:
            t.pause(1)
        if not recognised(t):
            s.fact('the picture takes a place', inner.locator('.street-landing-image').is_enabled())
            s.cannot(NO_MODEL + ', and the picture in which the place is chosen stays closed')
            raise Enough
        inner.locator('.street-landing-image').click()
        for _ in range(3):
            t.page.keyboard.press('ArrowRight')
        t.pause(2)
        s.picture('mark')
        t.until("() => /착륙 대기/.test(document.querySelector('.block-comparison').innerText)", 'the drone above the landing area', 300)
        inner.get_by_role('button', name='H 표식 선택', exact=True).click()
        arm, end = inner.locator('.street-landing-arm'), time.time() + 30
        while not arm.is_enabled() and time.time() < end:
            t.pause(1)
        s.picture('ready')
        if not s.expect(arm.is_enabled(), 'the marker H is seen, and the landing may begin'):
            return
        arm.click()
        t.until("() => /착륙 완료/.test(document.querySelector('.block-comparison').innerText)", 'the landing on the marker', 180)
        s.note('state', t.lines('.block-timeline, .block-diagnostics')[:4])
        s.picture('landing')
