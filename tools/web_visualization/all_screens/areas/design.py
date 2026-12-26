"""Operating environment (운용 환경): vertiports, routes, conflicts with buildings, design report."""
import contextlib
import re
import zipfile

from playwright.sync_api import Error as PlaywrightError

from flows import control, ground_loaded, open_map
from steps import NotShown, numbers, scene

AREA = 'Operating environment'
PLACE = '투어 시험장'


def aim(t, lon, lat, height=2500):
    """The map looks straight down at a place, so that a click in the middle hits it."""
    t.page.evaluate("""([lon, lat, height]) => {const g = globalThis.aerodtDiagnostics.globe, C = globalThis.Cesium;
      g.viewer.camera.cancelFlight(); g.viewer.camera.setView({destination: C.Cartesian3.fromDegrees(lon, lat, height), orientation: {heading: 0, pitch: -Math.PI / 2, roll: 0}})}""",
                    [lon, lat, height])
    t.pause(2)
    ground_loaded(t, 30)


def click_map(t, dx=0, dy=0):
    x, y = t.middle('#globe')
    t.page.mouse.click(x + dx, y + dy)
    t.pause(1.2)


def names(t):
    return t.lines('#vertiport-list li, #vertiport-list [data-id], #vertiport-list button')


def click_point(t, place):
    """A click on a point of the network, where it stands on the screen now: a new point moves the camera."""
    aim(t, place[1] + .004, place[0], 5000)
    x, y = t.page.evaluate("""([lat, lon]) => {const C = globalThis.Cesium, s = globalThis.aerodtDiagnostics.globe.viewer.scene, box = s.canvas.getBoundingClientRect();
      const at = (C.SceneTransforms.worldToWindowCoordinates ?? C.SceneTransforms.wgs84ToWindowCoordinates).call(C.SceneTransforms, s, C.Cartesian3.fromDegrees(lon, lat, 391));
      return [box.x + at.x, box.y + at.y]}""", place)
    t.page.mouse.click(x, y)
    t.pause(1.2)


def counts(t):
    """Points, FATOs, links (and corridors) of the line under the buttons."""
    return [int(n) for n in numbers(t.text('#route-summary'))]


@scene('design.vertiports', 'design.routes', 'design.conflicts', 'design.report', alone=True)
def environment(t):
    t.start()
    with t.step('design.vertiports') as s:
        open_map(t)
        control(t, '운용 환경')
        t.page.locator('#sim-tab-vertiports').click()
        t.see('#vertiport-form')
        s.note('before', len(names(t)))

        s.fact('fields', t.lines('#vertiport-form label'))
        aim(t, 126.985, 37.49)
        if t.page.locator('#vertiport-pick').is_visible():
            t.page.locator('#vertiport-pick').click()
        click_map(t, -150)  # the window covers the right half
        t.page.locator('#vertiport-form input[name=name]').fill(PLACE)
        t.pause(1.5)
        s.picture('preview')
        t.page.locator('#vertiport-save').click()
        t.pause(2)
        s.picture('saved')
        if t.page.locator('#vertiport-list-toggle').get_attribute('aria-expanded') != 'true':
            t.page.locator('#vertiport-list-toggle').click()
        with contextlib.suppress(NotShown):
            t.until("name => (document.querySelector('#vertiport-list')?.textContent ?? '').includes(name)", 'the new vertiport in the list', 40, PLACE)
        s.note('error', t.page.locator('#vertiport-error').text_content())
        s.expect(PLACE in t.page.locator('#vertiport-list').text_content(), 'the new vertiport stands in the list')
        entry = t.page.locator('#vertiport-list .sim-item', has_text=PLACE).first
        with contextlib.suppress(PlaywrightError):  # the list is drawn anew every second
            entry.scroll_into_view_if_needed()
        s.fact('row', entry.inner_text())
        s.picture('list')
        s.note('list drawn anew in 6 s', t.page.locator('#vertiport-list').evaluate("""async list => {let n = 0; const eye = new MutationObserver(() => n++);
            eye.observe(list, {childList: true}); await new Promise(done => setTimeout(done, 6000)); eye.disconnect(); return n}"""))
        for _ in range(4):  # 삭제, then 삭제 확인 on the same button; a list that is drawn anew just then takes no click
            if entry.count():
                entry.locator('.sim-danger').click()
                t.pause(1.5)
        s.expect(not any(PLACE in x for x in t.lines('#vertiport-list *')), 'the vertiport is gone')
        s.note('after', len(names(t)))
    with t.step('design.routes') as s:
        t.page.locator('#sim-tab-routes').click()
        t.see('#route-add')
        t.settle()
        aim(t, 126.99, 37.51, 6000)
        before, points = counts(t), []
        t.page.locator('#route-add').click()
        for name, dx, dy in (('투어 지점 1', 0, -60), ('투어 지점 2', 170, 40)):
            click_map(t, dx, dy)
            form = t.page.locator('.route-form').filter(visible=True).first
            form.wait_for(timeout=20000)
            form.locator('input[name=name]').fill(name)
            form.locator('input[name=altitude]').fill('1200')
            points.append([float(n) for n in re.findall(r'\d+\.\d{4,}', form.inner_text())][:2])
            t.pause(1.5)
            s.picture('point')
            form.locator('button[type=submit]').click()
            t.until("name => ![...document.querySelectorAll('.route-form')].some(n => n.checkVisibility())", 'the card closes', 30)
            t.pause(1)
        t.page.locator('#route-add').click()  # 지점 추가 끝내기
        t.pause(1)
        s.fact('two more points', [counts(t)[0] - before[0], counts(t)[2] - before[2]])
        s.expect(counts(t)[0] == before[0] + 2, 'two new points')
        if t.page.locator('#route-clear').is_visible():
            t.page.locator('#route-clear').click()
        click_point(t, points[0])
        s.fact('chosen', t.text('#route-status'))
        s.fact('card', t.lines('.route-form label'))
        click_point(t, points[1])  # and from there to the second one
        picture = t.page.locator('.route-profile').filter(visible=True).first
        picture.wait_for(timeout=20000)
        s.picture('kinds of links')
        picture.locator('[role=radio]:not([aria-disabled])').first.click()
        t.pause(2)
        s.fact('one more link', counts(t)[2] - before[2])
        s.expect(counts(t)[2] == before[2] + 1, 'the link stands in the network')
        s.picture('link')
        for point in points:  # the points take their link with them
            if t.page.locator('#route-clear').is_visible():
                t.page.locator('#route-clear').click()
            click_point(t, point)
            s.picture('card')
            for _ in range(2):
                t.page.locator('.sim-danger').filter(visible=True).last.click()  # 삭제, then 삭제 확인
                t.pause(1.2)
        s.expect(counts(t) == before, 'points and link are gone again')
    with t.step('design.conflicts') as s:
        t.page.locator('#route-check').click()
        t.pause(2)
        t.until("() => !/검사 중|계산 중|확인 중/.test(document.querySelector('#route-status')?.textContent ?? '')", 'the check ends', 180)
        t.settle()
        s.note('answer', t.text('#route-status'))
        s.fact('answer without numbers', ''.join(c for c in t.text('#route-status') if not c.isdigit())[:80])
        s.expect(t.text('#route-status'), 'an answer')
    with t.step('design.report') as s:
        t.page.locator('#sim-tab-reports').click()
        t.see('#design-report-generate', 60)
        t.settle()
        s.fact('kinds', t.page.locator('#design-report-kind option').evaluate_all('nodes => nodes.map(n => n.textContent)'))
        t.page.locator('#design-report-title').fill('투어 시험 보고서')
        t.page.locator('#design-report-generate').click()
        t.see('.design-report-downloads a, .design-report-downloads button', 300)
        t.settle()
        links = t.page.locator('.design-report-downloads a, .design-report-downloads button')
        s.fact('files', t.lines('.design-report-downloads a, .design-report-downloads button'))
        for index in range(links.count()):
            path = t.download(lambda: links.nth(index).click(), 120)
            inside = zipfile.ZipFile(path).namelist() if zipfile.is_zipfile(path) else []
            s.fact(f'inside {path.suffix}', sorted({name.split('/')[0] for name in inside}))
            s.note(f'bytes {path.suffix}', path.stat().st_size)
            if path.suffix == '.docx':
                text = re.sub('<[^>]+>', ' ', zipfile.ZipFile(path).read('word/document.xml').decode())
                s.fact('words of the report', len(text.split()))
                s.fact('pictures of the report', sum('media/' in name for name in inside))
                s.expect(len(text.split()) > 200, 'text in the report')
                s.expect('NaN' not in text and 'None' not in text, 'no empty value in the report')
