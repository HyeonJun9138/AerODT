"""Map workspace: globe, map data, environment, graphics, layers, navigation, windows, models."""
from flows import camera, control, ground_loaded, map_picture, open_map
from steps import scene

AREA = 'Map workspace'


DETAILS = '#view-settings [data-settings-group="details"]'


def part(t, name):
    """A row of 설정 or of 시각화, by its id."""
    return t.page.locator(f'#{name}').filter(visible=True)


def shut(t):
    """설정 stands in front of everything until it is closed."""
    if t.page.locator('#view-settings[open]').count():
        t.page.keyboard.press('Escape')
        t.pause(.5)


def display(t):
    """설정 (platform/web/view_settings_window.js), with its part 세부 설정 open."""
    if not t.page.locator('#view-settings[open]').count():
        control(t, '설정')
        t.see('#view-settings')
    if t.page.locator(DETAILS).get_attribute('open') is None:
        t.page.locator(DETAILS + ' > summary').click()


def background(t):
    """시각화, page 배경 지도: the switches for terrain, names and airspace."""
    shut(t)
    if not t.page.locator('#uam-display-menu').is_visible():
        control(t, '시각화')
        t.see('#uam-display-menu')
    t.page.locator('#uam-display-menu button', has_text='배경 지도').first.click()
    t.see('#map-visibility')


def rows(t, part):
    return t.lines(f'{part} .scene-row-label, {part} .setting-row > span:first-child, {part} label > span:first-child, {part} b')


def switch(t, name):
    """Presses a switch twice and tells what it said before, between and after."""
    button = part(t, name).first
    said = [button.get_attribute('aria-pressed')]
    for _ in range(2):
        button.click()
        t.pause(1.2)
        said.append(button.get_attribute('aria-pressed'))
    return said


def choices(t, name):
    return t.page.locator(f'[data-scene-row="{name}"] [data-choice]').filter(visible=True).evaluate_all('nodes => nodes.map(n => [n.dataset.choice, n.textContent.trim()])')


@scene('map.globe', 'home.credits', 'map.navigation', 'map.focus', 'map.windows', 'map.exports', 'map.ai_library')
def globe(t):
    t.start()
    with t.step('map.globe') as s:
        open_map(t)
        s.note('all tiles in time', ground_loaded(t))
        t.pause(3)
        s.expect(map_picture(t) > 40, 'the picture of the map is not empty')
        s.fact('bar', t.lines('.app-topbar__tools button'))
        s.fact('chips', t.lines('#layers button'))
    with t.step('home.credits') as s:
        t.page.locator('.app-sidebar__credit').click()
        t.see('#app-credits')
        s.fact('sources', t.text('#app-credits'))
        s.expect(len(s.facts['sources']) > 20, 'a list of sources')
        s.picture()
        t.page.keyboard.press('Escape')
        t.see('#app-credits', state='hidden')
    with t.step('map.navigation') as s:
        start = camera(t)
        x, y = t.middle('#globe')
        t.drag((x + 200, y), (x + 60, y + 60))
        t.pause(1.5)
        dragged = camera(t)
        t.page.mouse.move(x + 100, y)
        t.page.mouse.wheel(0, -600)
        t.pause(1.5)
        wheeled = camera(t)
        moved = {'drag': abs(dragged[0] - start[0]) + abs(dragged[1] - start[1]) > 1e-5 or abs(dragged[3] - start[3]) > .5,
                 'wheel': wheeled[2] < dragged[2] * .98}
        t.page.locator('#globe canvas').first.focus()
        for name, key, part in (('W', 'w', slice(0, 2)), ('D', 'd', slice(0, 2)), ('Q', 'q', slice(3, 4)), ('Z', 'z', slice(2, 3))):
            for seconds in (1, 2, 4):  # the map may still glide from the wheel, or a slow picture take no notice of a short press
                before = camera(t)[part]
                t.page.keyboard.down(key)
                t.pause(seconds)
                t.page.keyboard.up(key)
                t.pause(.5)
                moved[name] = any(abs(a - b) > 1e-6 for a, b in zip(before, camera(t)[part]))
                if moved[name]:
                    break
        t.page.locator('#north').click()
        t.pause(2)
        moved['north'] = min(camera(t)[3] % 360, 360 - camera(t)[3] % 360) < 2
        t.page.locator('#zoom-out').click()
        t.pause(1.5)
        t.page.locator('#scene-mode').click()
        t.pause(3)
        moved['2D'] = t.page.locator('#scene-mode').get_attribute('aria-pressed') == 'true'
        flat = 0
        for _ in range(20):  # the flat map asks for its pictures anew
            flat = map_picture(t)
            if flat > 25:
                break
            t.pause(1)
        s.note('colours of the flat map', flat)
        s.fact('flat map drawn', flat > 25)
        s.picture('2d')
        t.page.locator('#scene-mode').click()
        t.pause(3)
        t.page.locator('#top').click()
        t.pause(2)
        moved['from above'] = camera(t)[4] < -80
        t.page.locator('#reset').click()
        t.pause(4)
        moved['home view'] = abs(camera(t)[1] - 37.5) < .6
        s.fact('answers', moved)
        for name, right in moved.items():
            s.expect(right, name)
    with t.step('map.focus') as s:
        t.page.locator('#focus-exit').click()
        t.pause(1)
        s.fact('panels in focus', t.page.locator('.app-topbar__tools').is_visible())
        s.picture()
        t.page.keyboard.press('Escape')
        t.pause(1)
        s.fact('panels after Escape', t.page.locator('.app-topbar__tools').is_visible())
        s.expect(s.facts['panels after Escape'] and not s.facts['panels in focus'], 'the panels go away and come back')
    with t.step('map.windows') as s:
        seen = {}
        title = '.mw-title, .ww-window .ww-title, #drawer[data-open="true"] #drawer-title'
        for index, name in enumerate(('시뮬레이션 설정', '운항 결과', '운용 환경', '이해관계자', '라이브러리', '날씨', '설정')):
            if index < 2:
                t.press(name, inside=t.page.locator('.app-topbar__tools'))
                t.pause(.8)
            else:
                control(t, name)
            t.settle()
            seen[name] = t.lines(title)[:3]
            s.picture(str(index + 1))
            if name in ('날씨', '설정'):  # they stand in front of everything until they are closed
                seen[name] = seen[name] or t.lines('dialog[open] h2')[:1]
                t.page.keyboard.press('Escape')
                t.pause(.5)
        s.fact('windows', seen)
        s.expect(sum(bool(x) for x in seen.values()) >= 5, 'each button opens its window')
        for close in ('작업 닫기', '패널 닫기', '닫기'):
            if t.button(close).count():
                t.button(close).click()
                t.pause(.5)
    with t.step('map.exports') as s:
        control(t, '라이브러리')
        t.settle()
        head = t.page.locator('.library-group-head').filter(has_text='데이터 추출').first
        if head.get_attribute('aria-expanded') != 'true':
            head.click()
        t.see('.library-export', 40)
        t.settle()
        for one in t.page.locator('.library-export .library-head').filter(visible=True).all():
            one.click()
            t.pause(.3)
        s.fact('kinds', t.lines('.library-export .library-title'))
        s.fact('files', [row[:3] for row in t.files('.library-export a.library-download')])
        s.expect(len(s.facts['kinds']) >= 5, 'the kinds of data')
        s.picture()
        t.page.keyboard.press('Escape')
        t.pause(.5)
    with t.step('map.ai_library') as s:
        control(t, '라이브러리')
        t.settle()
        s.fact('groups', t.lines('.library-group-head strong'))
        for head in t.page.locator('.library-group-head').filter(visible=True).all():
            head.click()
            t.pause(.4)
        t.settle()
        s.fact('sources', t.lines('.library-group .library-head strong')[:12])
        s.expect(len(s.facts['groups']) >= 3, 'the groups of the library')
        model = t.page.locator('.library-model').filter(visible=True).first
        if model.count():
            model.click()
            t.see('.ai-library')
            t.settle()
            s.fact('models', t.lines('.ai-library-text strong, .ai-library-head h2, .ai-library-pick'))
            s.expect(len(s.facts['models']) > 2, 'models in the list')
        else:
            s.cannot('the list of the AI models hangs on the windows Live Twinning and Prediction, and no button of the AAM map leads there; the library itself was opened')


@scene('map.terrain', 'map.imagery', 'map.buildings', 'map.airspace', 'map.environment', 'map.graphics', 'map.layers', 'map.frame_record')
def settings(t):
    t.start()
    open_map(t)
    ground_loaded(t)
    display(t)
    with t.step('map.terrain') as s:
        s.fact('sources', t.page.locator(DETAILS + ' select').evaluate_all("nodes => nodes.map(n => [n.getAttribute('aria-label') || n.closest('label')?.textContent.slice(0, 12), [...n.options].map(o => o.textContent + (o.disabled ? ' (off)' : ''))])"))
        s.expect(len(s.facts['sources']) >= 2, 'lists of the map data')
        background(t)
        s.fact('switch', switch(t, 'terrain'))
        s.expect(len(set(s.facts['switch'])) == 2, 'the switch answers')
    with t.step('map.imagery') as s:
        t.press('시각화 닫기')
        display(t)
        select = next(n for n in t.page.locator(DETAILS + ' select').all() if any(w in n.inner_text() for w in ('Esri', '위성', '영상')))
        first, values = select.input_value(), select.locator('option:not([disabled])').evaluate_all('nodes => nodes.map(n => n.value)')
        s.fact('pictures', values)
        for value in [v for v in values if v != first][:2]:
            select.select_option(value)
            t.pause(1)
            ground_loaded(t, 30)
            t.pause(2)
            s.expect(map_picture(t) > 20, f'a picture with {value}')
            s.picture(value)
        select.select_option(first)
        t.pause(1)
    with t.step('map.buildings') as s:
        s.fact('sources', part(t, 'building-provider').first.locator('option').all_text_contents())
        s.fact('switch', switch(t, 'buildings'))
        s.expect(len(set(s.facts['switch'])) == 2, 'the switch answers')
    with t.step('map.airspace') as s:
        background(t)
        part(t, 'airspace').first.click()
        t.pause(3)
        t.settle()
        s.fact('switch', part(t, 'airspace').first.get_attribute('aria-pressed'))
        s.fact('zones', t.page.evaluate("() => {const g = globalThis.aerodtDiagnostics.globe, l = g.airspace ?? g.airspaceLayer; return l ? (l.zones?.length ?? l.features?.length ?? l.items?.length ?? Object.keys(l).length) : null}"))
        s.expect(s.facts['switch'] == 'true', 'the switch is on')
        s.picture()
        part(t, 'airspace').first.click()
    with t.step('map.environment') as s:
        t.press('시각화 닫기')
        display(t)
        s.fact('choices', {name: choices(t, name) for name in ('style', 'time', 'weather')})
        realistic = t.page.locator('[data-scene-row="style"] [data-choice="realistic"]').filter(visible=True).first
        if realistic.count():
            realistic.click()
            t.pause(1)
        before = map_picture(t)
        for name in ('time', 'weather'):
            offered = choices(t, name)
            for value, label in (offered[-1], offered[1]):
                button = t.page.locator(f'[data-scene-row="{name}"] [data-choice="{value}"]').filter(visible=True).first
                if button.is_enabled():
                    button.click()
                    t.pause(2.5)
                    s.expect(button.get_attribute('aria-checked') == 'true', f'{label} is chosen')
                    s.picture(value)
        s.note('colours before', before)
    with t.step('map.graphics') as s:
        offered = choices(t, 'quality')
        s.fact('화질', offered)
        for value, label in offered[1:] + offered[:1]:
            button = t.page.locator(f'[data-scene-row="quality"] [data-choice="{value}"]').filter(visible=True).first
            button.click()
            t.pause(2)
            s.expect(button.get_attribute('aria-checked') == 'true', f'{label} is chosen')
        letters = part(t, 'label-scale').first
        if letters.count():
            s.fact('글자 크기', [letters.get_attribute('min'), letters.get_attribute('max')])
    with t.step('map.frame_record') as s:
        # The button is there with ?diagnostics only; the tour hides it, because it lies over the map.
        press = "() => {const b = document.getElementById('frame-capture'); b.click(); return b.textContent}"
        s.fact('before', t.page.locator('#frame-capture').text_content())
        t.page.evaluate(press)
        t.pause(3)
        s.fact('during', t.page.locator('#frame-capture').text_content())
        path = t.download(lambda: t.page.evaluate(press))
        s.fact('file', path.suffix)
        s.expect(path.stat().st_size > 300, 'a file with the times of the frames')
    with t.step('map.layers') as s:
        shut(t)
        control(t, '시각화')
        t.see('#uam-display-menu')
        t.page.locator('#uam-display-menu button', has_text='운항 요소').first.click()
        t.pause(.5)
        names = t.lines('#uam-display-menu button, #uam-display-menu label')
        s.fact('items', names)
        s.picture()
        boxes = t.page.locator('#uam-display-menu [aria-pressed], #uam-display-menu [role=switch], #uam-display-menu input[type=checkbox]')
        state = "nodes => nodes.map(n => String(n.checked ?? n.getAttribute('aria-pressed') ?? n.getAttribute('aria-checked')))"
        shown = boxes.evaluate_all(state)
        s.fact('switches', len(shown))
        s.expect(len(shown) > 5, 'switches of the layers')
        off = t.page.locator('#uam-display-menu button', has_text='끄기').first
        if off.count():
            off.click()
            t.pause(1)
            s.fact('all off', sorted(set(boxes.evaluate_all(state))))
            s.picture('off')
            t.page.locator('#uam-display-menu button', has_text='켜기').first.click()
            t.pause(1)
            s.fact('all on', sorted(set(boxes.evaluate_all(state))))


@scene('map.touch')
def phone(t):
    t.start(phone=True)
    with t.step('map.touch') as s:
        open_map(t)
        ground_loaded(t)
        for name in ('작업 닫기', '패널 닫기'):
            if t.button(name).count():
                t.button(name).click()
        t.pause(1)
        hand = t.context.new_cdp_session(t.page)

        def touch(kind, *points):
            hand.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in enumerate(points)]})

        before = camera(t)
        for y in (380, 600, 250):  # a name on the map takes the first touch for itself
            touch('touchStart', (195, y))
            for step in range(1, 11):
                touch('touchMove', (195 - 9 * step, y + 4 * step))
                t.pause(.03)
            touch('touchEnd')
            t.pause(1.5)
            after = camera(t)
            if abs(after[0] - before[0]) + abs(after[1] - before[1]) > 1e-6:
                break
        touch('touchStart', (150, 380), (240, 380))
        for step in range(1, 13):
            touch('touchMove', (150 - 6 * step, 380), (240 + 6 * step, 380))
            t.pause(.03)
        touch('touchEnd')
        t.pause(2)
        near = camera(t)
        s.note('camera', [before, after, near])
        s.fact('one finger moves the map', abs(after[0] - before[0]) + abs(after[1] - before[1]) > 1e-6 or abs(after[3] - before[3]) + abs(after[4] - before[4]) > .5)
        s.fact('two fingers come nearer', near[2] < after[2] * .95)
        s.expect(s.facts['one finger moves the map'], 'the map follows a finger')
        s.expect(s.facts['two fingers come nearer'], 'two fingers zoom')
        s.expect(t.page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'nothing hangs over the edge')
