"""3D models and Cinema: list of models, motion, looks, pictures, films, model file."""
import re
import zipfile

from steps import scene

AREA = '3D models and Cinema'
ROOT = '.mg-root'
CANVAS = '.mg-canvas, .mg-scene canvas'


def ready(t, address, seconds=120):
    t.open(address)
    t.see(ROOT, seconds)
    shown(t, seconds)


def shown(t, seconds=120):
    t.until("() => document.querySelector('.mg-tile') && !/수신 중/.test(document.querySelector('.mg-status__text, .mg-status')?.textContent ?? '')", 'the model has come', seconds)
    t.settle(40)
    t.pause(1.5)


def tab(t, name):
    """모델, 정보, 조명, 촬영, 동작."""
    button = t.page.locator('.adt-toolbar button, .studio-shell__slot button').filter(has_text=name).filter(visible=True).first
    if button.get_attribute('aria-pressed') != 'true':
        button.click()
        t.pause(.8)


def shot(t):
    return t.page.locator(CANVAS).first.screenshot()


def choose(t, words):
    tab(t, '모델')
    search = t.page.get_by_label('모델 이름 검색').filter(visible=True).first
    search.fill(words)
    t.pause(.6)
    tiles = t.page.locator('.mg-tile').filter(visible=True)
    exact = tiles.filter(has_text=re.compile(rf'^\s*{re.escape(words)}\s*$'))  # designs that other areas saved stand first in the list
    (exact if exact.count() else tiles).first.click()
    t.pause(1)
    shown(t)
    search.fill('')


@scene('cinema.models', 'cinema.motion', 'cinema.glb')
def models(t):
    t.start()
    with t.step('cinema.models') as s:
        for name in ('uam', 'drone', 'satellite', 'cinema'):
            ready(t, f'#/library/{name}')
            groups = t.page.locator('.mg-group').evaluate_all("nodes => nodes.map(n => [n.querySelector('.adt-section-title')?.textContent.trim(), n.querySelectorAll('.mg-tile').length])")
            s.fact(name, [group for group in groups if group[0] != '내 설계'])  # designs saved by other areas
            s.expect(groups and t.drawn(CANVAS) > 6, f'models and a picture under {name}')
            s.picture(name)
        tab(t, '정보')
        s.fact('information', t.lines('.mg-kv dt'))
        s.note('values', t.lines('.mg-kv dd'))
        s.expect(len(s.facts['information']) >= 4, 'size and materials')
    with t.step('cinema.motion') as s:
        choose(t, 'KP2A')
        tab(t, '동작')
        s.fact('controls', t.lines('.mg-motion-panel label, .mg-motion-panel button')[:40])
        slider = t.page.locator('.mg-motion-panel input[type=range]').filter(visible=True).first
        before = shot(t)
        slider.evaluate("n => {n.value = n.max; n.dispatchEvent(new Event('input', {bubbles: true})); n.dispatchEvent(new Event('change', {bubbles: true}))}")
        t.pause(3)
        s.expect(shot(t) != before, 'the part moves')
        s.picture('tilt')
        door = t.page.locator('.mg-motion-panel button, .mg-motion-panel label').filter(has_text='문 열기').filter(visible=True).first
        if door.count():
            door.click()
            t.pause(3)
            s.picture('door')
        fault = t.page.locator('.mg-fault button, .mg-motion-panel button, .mg-motion-panel label').filter(has_text='고장').filter(visible=True).first
        s.fact('fault', fault.count() > 0)
        if fault.count():
            fault.click()
            t.pause(3)
            s.picture('fault')
    with t.step('cinema.glb') as s:
        tab(t, '정보')
        path = t.download(lambda: t.page.locator('a, button').filter(has_text='GLB 받기').filter(visible=True).first.click(), 90)
        s.fact('head', path.read_bytes()[:4].decode(errors='replace'))
        s.fact('bytes', path.stat().st_size)
        s.expect(s.facts['head'] == 'glTF', 'a model file')


@scene('cinema.look', 'cinema.image', 'cinema.turntable', 'cinema.flight', 'cinema.hide')
def studio(t):
    t.start()
    ready(t, '#/library/cinema')
    choose(t, 'KP2A')
    with t.step('cinema.look') as s:
        tab(t, '조명')
        looks = t.page.locator('.mg-look').filter(visible=True)
        s.fact('looks', t.lines('.mg-look'))
        seen = [shot(t)]
        for index in (1, 4, looks.count() - 1):
            looks.nth(index).click()
            t.pause(3)
            t.settle(40)
            seen.append(shot(t))
            s.picture(str(index + 1))
        s.expect(len(set(seen)) == len(seen), 'each look is another picture')
        s.fact('controls', t.page.locator('.mg-stack input[type=range]').evaluate_all("nodes => nodes.map(n => n.getAttribute('aria-label'))"))
        looks.first.click()
        t.pause(2)
    with t.step('cinema.image') as s:
        tab(t, '촬영')
        s.fact('sizes', t.page.get_by_label('이미지', exact=True).first.locator('option').all_text_contents())
        s.fact('films', t.page.get_by_label('영상', exact=True).first.locator('option').all_text_contents())
        t.page.get_by_label('이미지', exact=True).first.select_option(index=0)
        path = t.download(lambda: t.page.locator('button').filter(has_text='이미지 저장').filter(visible=True).last.click(), 120)
        from PIL import Image
        picture = Image.open(path)
        s.fact('picture', [picture.format, *picture.size])
        s.expect(len(set(picture.convert('RGB').resize((80, 50)).getdata())) > 60, 'the model is in the picture')
        cut = t.page.locator('.mg-cutout').first
        if cut.count():
            cut.click()
            t.pause(1)
            clear = Image.open(t.download(lambda: t.page.locator('button').filter(has_text='이미지 저장').filter(visible=True).last.click(), 120))
            s.fact('clear ground', clear.mode == 'RGBA' and min(clear.getchannel('A').resize((40, 40)).getdata()) == 0)
            s.expect(s.facts['clear ground'], 'a picture without its ground')
            cut.click()
        six = t.page.locator('button').filter(has_text='6면 저장').filter(visible=True).first
        if six.count():
            path = t.download(lambda: six.click(), 180)
            s.fact('six sides', len(zipfile.ZipFile(path).namelist()))
            s.expect(s.facts['six sides'] == 6, 'six pictures')
    with t.step('cinema.turntable') as s:
        t.page.locator('.mg-tabs button').filter(has_text='녹화').first.click()
        t.pause(.6)
        if not t.page.get_by_label('길이', exact=True).first.is_visible():
            t.page.locator('summary, button').filter(has_text='회전 영상').filter(visible=True).first.click()
            t.pause(.6)
        t.page.get_by_label('길이', exact=True).first.select_option(index=0)
        t.page.get_by_label('영상', exact=True).first.select_option(index=0)
        path = t.download(lambda: t.page.locator('button').filter(has_text='회전 영상 저장').filter(visible=True).first.click(), 240)
        s.fact('film', path.suffix)
        s.note('bytes', path.stat().st_size)
        s.expect(path.stat().st_size > 100000, 'a film')
    with t.step('cinema.flight') as s:
        t.page.locator('.mg-tabs button').filter(has_text='비행').first.click()
        t.pause(1)
        t.settle(60)
        s.fact('shots', t.lines('.mg-shots button'))
        s.fact('places', t.page.get_by_label('출발지', exact=True).first.locator('option').count())
        s.picture('form')
        t.page.locator('.mg-submit').filter(visible=True).first.click()
        t.until("() => /이륙|순항|탑승|지상 이동|생성 중|재생|준비 중/.test(document.querySelector('.mg-root').innerText)", 'the film is made', 60)
        t.pause(15)
        s.note('state', t.lines('.mg-status'))
        s.picture('flying')
        s.expect(t.drawn(CANVAS) > 20, 'the aircraft on its way')
        stop = t.page.locator('.mg-status button, button').filter(has_text='취소').filter(visible=True).first
        if stop.count():
            stop.click()
            t.pause(2)
    with t.step('cinema.hide') as s:
        t.page.keyboard.press('Escape')
        panel = t.page.get_by_placeholder('이름 검색')  # of the list of the models; the small bar with the button itself stays
        seen = [panel.is_visible()]
        t.press('패널 숨기기', exact=False)
        t.pause(1)
        seen.append(panel.is_visible())
        s.picture('hidden')
        t.press('패널 표시', exact=False)
        t.pause(1)
        seen.append(panel.is_visible())
        s.fact('panels', seen)
        s.expect(seen == [True, False, True], 'the panels go and come back')
