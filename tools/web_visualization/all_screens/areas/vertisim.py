"""Vertiport design (VertiSim): presets, drawing, automatic layout, operation, analysis, replay in 3D, terminal."""
import re

from steps import finite, numbers, scene

AREA = 'Vertiport design (VertiSim)'
ADDRESS = '#/uam/design_analysis/vertiport'
AT = """([wx, wy]) => {const svg = document.querySelector('.vs-plan'), box = svg.getBoundingClientRect(),
  [vx, vy, vw, vh] = svg.getAttribute('viewBox').split(' ').map(Number), k = Math.min(box.width / vw, box.height / vh);
  return [box.left + box.width / 2 + (wx - vx - vw / 2) * k, box.top + box.height / 2 + (-wy - vy - vh / 2) * k];}"""
PAD = """name => {const n = [...document.querySelectorAll('.vs-plan .vs-label')].find(e => e.textContent === name);
  return n ? [Number(n.getAttribute('x')), -(Number(n.getAttribute('y')) - 1.1)] : null;}"""


def at(t, x, y):
    return t.page.evaluate(AT, [x, y])


def pad(t, name):
    return t.page.evaluate(PAD, name)


def parts(t):
    """FATO, stands, chargers and links as the panel at the right counts them."""
    t.page.locator('.vs-plan').press('Escape')
    t.page.locator('.vs-plan').press('Escape')
    return t.lines('.vs-tags .vs-tag')


def tool(t, name):
    t.page.locator(f'.vs-tool[aria-label="{name}"]').click()


def mode(t, name):
    t.page.locator(f'.vs-modes button[data-mode="{name}"]').click()


def preset(t, number=0):
    t.press('프리셋', exact=False)
    t.see('.vs-preset')
    cards = t.page.locator('.vs-preset')
    count, name = cards.count(), t.lines('.vs-preset__name')[number]
    cards.nth(number).click()
    t.until("() => document.querySelector('.vs-plan .vs-fato') && !document.querySelector('.vs-presets:not([hidden]) .vs-ask')", 'the layout of the preset')
    return count, name


@scene('vertisim.open', 'vertisim.draw', 'vertisim.auto', 'vertisim.save')
def drawing(t):
    t.start()
    t.open(ADDRESS, '.vs-plan .vs-fato')
    with t.step('vertisim.open') as s:
        t.settle()
        count, name = preset(t)
        s.fact('presets', count)
        t.until("name => document.querySelector('.vs-name').value.includes(name.split(' ')[0])", 'the name of the preset', argument=name)
        t.settle()
        s.fact('name', t.page.locator('.vs-name').input_value())
        s.fact('parts', parts(t))
        s.expect(count >= 18, 'all vertiports of the workspace')
        t.until("() => document.querySelector('.vs-root').dataset.scene === 'real'", 'the 3D scene', 60)
        t.pause(3)
    with t.step('vertisim.auto') as s:
        t.press('열기와 새로 만들기')
        t.see('.vs-doc-menu [aria-label="배치 유형"]')
        choices = t.lines('.vs-doc-menu select[aria-label="배치 유형"] option') or t.page.locator('select[aria-label="배치 유형"] option').all_text_contents()
        s.fact('kinds of layout', choices)
        s.picture('choices')
        make = t.page.locator('.vs-doc-menu:not([hidden]) .vs-doc-menu__part', has_text='새 설계').locator('button').filter(visible=True).first
        s.note('button', make.inner_text())
        make.click()
        ask = t.page.locator('.vs-doc-menu .vs-ask button').first
        if ask.is_visible():
            ask.click()
        t.until("() => document.querySelector('.vs-doc-menu:not([hidden])') === null", 'the menu closes')
        t.settle()
        s.fact('parts', parts(t))
        t.pause(2)  # checked anew a moment after the last change
        s.fact('checks', t.text('.vs-check-chip'))
        s.expect(numbers(' '.join(s.facts['parts'])), 'a layout with parts')
    with t.step('vertisim.draw') as s:
        before = parts(t)
        first = pad(t, 'G1')
        boxes = t.page.evaluate("() => document.querySelector('.vs-plan').getAttribute('viewBox').split(' ').map(Number)")
        free = (first[0], boxes[1] * -1 - boxes[3] * .12)  # an empty place near the upper edge
        tool(t, '주기장')
        t.page.mouse.click(*at(t, *free))
        after = parts(t)
        s.fact('a stand is added', [before, after])
        s.expect(before != after, 'the count of the stands grows')
        tool(t, '선택')
        start = pad(t, 'G1')
        t.pause(.3)
        t.drag(at(t, *start), at(t, start[0] - 2, start[1] - 7), steps=20)
        t.pause(.7)
        moved = pad(t, 'G1')
        s.fact('a stand is dragged', [round(moved[0] - start[0]), round(moved[1] - start[1])])
        s.expect(abs(moved[1] - start[1]) > 3, 'the stand follows the hand')
        s.picture()
        t.page.keyboard.press('Control+z')
        t.until("start => {const n = [...document.querySelectorAll('.vs-plan .vs-label')].find(e => e.textContent === 'G1'); return Math.abs(Number(n.getAttribute('x')) - start[0]) < .2}",
                'Ctrl+Z brings the stand back', argument=start)
        t.page.keyboard.press('Control+y')
        t.page.keyboard.press('Control+z')
        t.page.keyboard.press('Control+z')
        s.fact('after undoing', parts(t))
        s.expect(s.facts['after undoing'] == before, 'undoing gives the first layout')
        t.page.locator('.vs-plan').press('0')
        t.until("() => document.querySelector('.vs-check-chip:not([hidden])')", 'the checks beside the drawing')
        s.fact('checks', t.text('.vs-check-chip'))
    with t.step('vertisim.save') as s:
        name = '둘러보기 버티포트'
        t.fill('버티포트 이름', name)
        t.answer_to(lambda: t.press('저장'), '/vertiport-studio')
        t.settle()
        s.fact('status', t.text('.vs-status'))
        t.press('열기와 새로 만들기')
        t.until("name => [...document.querySelectorAll('select[aria-label=\"저장한 설계 열기\"] option')].some(o => o.textContent.includes(name))",
                'the study in the list of 열기', argument=name)
        t.pause(.5)


def set_operation(t):
    mode(t, 'operate')
    t.see('.vs-form--ops')


@scene('vertisim.operations', 'vertisim.analyze', 'vertisim.replay')
def analysis(t):
    t.start()
    t.open(ADDRESS, '.vs-plan .vs-fato')
    preset(t)
    with t.step('vertisim.operations') as s:
        set_operation(t)
        t.settle()
        s.fact('cards', t.lines('.vs-form--ops .vs-card__title'))
        s.fact('total time of a turn', [line for line in t.texts() if '총 소요' in line or '총 ' in line][:4])
        hours = t.page.get_by_role('spinbutton', name='운영 시간', exact=True)
        s.fact('hours of operation', hours.input_value())
        hours.fill('6')
        hours.press('Tab')
        t.settle()
        s.expect(hours.input_value() == '6', 'the value is taken')
    with t.step('vertisim.analyze') as s:
        answer = t.answer_to(lambda: t.press('분석 실행'), '/vertiport-studio/analyze')
        t.see('.vs-results .vs-tiles')
        t.settle()
        tiles = s.fact('figures', t.tiles('.vs-results'))
        s.expect(len(tiles) >= 4 and any(numbers(v) for v in tiles.values()), 'figures of the result')
        s.fact('cards', t.lines('.vs-results .vs-card__title'))
        s.fact('flights', len(answer['timeline']['flights']))
        s.expect(t.page.locator('.vs-results svg rect, .vs-results svg path').count() > 10, 'graphs with marks')
        s.picture()
        t.page.locator('.vs-table').first.scroll_into_view_if_needed()
        s.fact('charges', t.lines('.vs-table tbody tr'))
        s.picture('lower')
    with t.step('vertisim.replay') as s:
        t.page.locator('.vs-stage-switch button[data-stage="scene"]').click()
        t.see('.vs-stage3d canvas')
        t.until("() => Number(document.querySelector('.vs-3d--scene')?.dataset.aircraftModels) > 0", 'aircraft in the 3D scene', 60)
        before = t.text('.vs-clock')
        t.page.get_by_role('button', name=re.compile('^120')).filter(visible=True).first.click()
        t.page.locator('.vs-transport button[aria-label="재생"]').click()
        t.until("before => document.querySelector('.vs-clock').textContent !== before", 'the clock of the replay runs', argument=before)
        t.pause(4)
        t.page.locator('.vs-transport button[aria-label="멈춤"]').click()
        s.note('clock', [before, t.text('.vs-clock')])
        # A fixed moment, so that both programs show the same picture.
        t.page.locator('.vs-slider').evaluate("e => {e.value = '1800'; e.dispatchEvent(new Event('input', {bubbles: true}));}")
        t.pause(2)
        s.fact('aircraft drawn at 30 minutes', int(t.page.locator('.vs-3d--scene').first.get_attribute('data-aircraft-models')))
        s.expect(t.drawn('.vs-stage3d canvas') > 20, 'the 3D picture is not empty')


@scene('vertisim.terminal', 'vertisim.terminal_run')
def terminal(t):
    t.start()
    t.open(ADDRESS, '.vs-plan .vs-fato')
    preset(t)
    with t.step('vertisim.terminal') as s:
        mode(t, 'terminal')
        t.see('.tt-scene canvas', 60)
        t.settle()
        t.press('데크 크기에 맞춤')
        t.pause(2)
        t.settle()
        s.fact('things to place', t.lines('.tt-tool__label'))
        s.expect(len(s.facts['things to place']) > 5, 'the palette of rooms')
        s.fact('checks', t.lines('.tt-check'))
        s.expect(t.drawn('.tt-scene canvas') > 20, 'the terminal is drawn')
    with t.step('vertisim.terminal_run') as s:
        t.press('운영 시작')
        t.until("() => document.querySelectorAll('.tt-kpi').length", 'the figures of the passengers', 90)
        t.settle()
        figures = s.fact('figures', t.lines('.tt-kpi'))
        s.expect(finite(numbers(' '.join(figures))) and numbers(' '.join(figures)), 'figures with numbers')
        s.fact('places', t.lines('.tt-table tbody tr'))
        t.press('혼잡도')
        clock = t.text('.tt-clock')
        if t.button('재생').is_visible():
            t.press('재생')
        t.until("before => document.querySelector('.tt-clock').textContent !== before", 'the clock runs', argument=clock)
        t.pause(3)
