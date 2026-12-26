"""Design (설계) in four steps: a shape is drawn, compared and optimised, examined with AVL, tuned and checked in flight, and stands on the shelf of 비행 시뮬레이션."""
from steps import numbers, scene

AREA = 'Aircraft design'
ROOM = '.fd-room'
PAGES = {'shape': '#/uam/flight_design', 'model': '#/uam/flight_design/model', 'control': '#/uam/flight_design/control', 'check': '#/uam/flight_design/check'}
STANDS = {'shape': '.fd-plan > svg', 'model': '.am-table tbody', 'control': '.fd-control .fd-tables b, .fd-control .fd-tables td', 'check': '.fd-check [data-flight]'}


def ready(t, seconds=120):
    t.see(ROOM, seconds)
    t.until("() => document.querySelector('.fd-facts')?.textContent.match(/\\d/) && document.querySelector('.fd-plan .fd-grip') && !document.querySelector('.fd-library').disabled",
            'the drawing of the aircraft', seconds)
    t.settle()


def new_design(t, shape='kp2a', first=''):
    """A design of one's own from a ready shape. The first time the page opens with the sheet of the shapes by itself."""
    t.open(first + PAGES['shape'])
    t.see(ROOM, 120)
    t.until("() => document.querySelector('.fd-shapes') || document.querySelector('.fd-facts')?.textContent.match(/\\d/)", 'the shapes or the last design', 120)
    if not t.page.locator('.fd-shapes').count():
        t.page.locator('.fd-library').select_option('new')
        t.see('.fd-shapes')
    shapes = t.lines('.fd-shapes [data-shape]')
    with t.page.expect_response(lambda reply: '/flight-lab/preview' in reply.url, timeout=120000):  # the 3D model of the new aircraft
        t.page.locator(f'.fd-shapes [data-shape="{shape}"]').click()
    t.until("() => !document.querySelector('.fd-shapes')", 'the sheet closes', 60)
    ready(t)
    return shapes


def go_on(t, step):
    """The button at the right end of the bar: it saves the design and leads to the next step."""
    t.page.locator('.fd-next').click()
    t.until("name => location.hash === name", f'the step {step}', 60, PAGES[step])
    t.see(STANDS[step], 60)
    t.settle()


def facts(t):
    return t.lines('.fd-facts > *')


def shape(t):
    """Everything that a pulled point can change: the drawing and the figures under it."""
    return [t.page.locator('.fd-plan > svg').inner_html(), facts(t)]


def do(t, name):
    t.page.locator(f'{ROOM} [data-do="{name}"]').filter(visible=True).first.click()
    t.pause(.6)


def fold(t, name):
    """Opens a folded part of the panel."""
    box = t.page.locator(f'{ROOM} details[data-fold="{name}"]').first
    if not box.evaluate('n => n.open'):
        box.locator('summary').click()
        t.pause(.4)
    return box


@scene('adesign.draw', 'adesign.undo', 'adesign.save', 'adesign.suggest', 'adesign.optimize', 'adesign.analysis', 'adesign.to_lab')
def drawing(t):
    t.start()
    with t.step('adesign.draw') as s:
        s.fact('shapes', new_design(t))
        s.expect(len(s.facts['shapes']) == 13, 'thirteen shapes to begin with')
        s.fact('steps', t.lines('.fd-step'))
        s.fact('sheets', t.page.locator(f'{ROOM} [data-do]').evaluate_all('nodes => [...new Set(nodes.map(n => n.dataset.do))].filter(d => /^(part|plane|tab)/.test(d))'))
        s.fact('values', facts(t))
        first = shape(t)
        box = max((grip.bounding_box() for grip in t.page.locator('.fd-grip').filter(visible=True).all()), key=lambda b: b['x'])  # the tip of the wing
        x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        t.drag((x, y), (x + 14, y + 6))
        t.pause(1.5)
        s.fact('a pulled point changes the values', shape(t) != first)
        s.fact('sizes afterwards', t.lines('.fd-plan > svg text'))
        for sheet in [d for d in s.facts['sheets'] if d.startswith('part')]:
            do(t, sheet)
            s.picture(sheet.split(':')[1])
        if t.page.locator(f'{ROOM} [data-do="plane:side"]').count():
            do(t, 'plane:side')
            s.picture('side')
        s.expect(s.facts['a pulled point changes the values'], 'a pulled point changes the values')
        s.expect(t.drawn('.fd-model') > 10, 'the 3D model')
    with t.step('adesign.undo') as s:
        now = shape(t)
        do(t, 'undo')
        t.pause(1)
        back = shape(t)
        do(t, 'redo')
        t.pause(1)
        again = shape(t)
        s.fact('undo changes, redo restores', [back != now, again == now])
        s.expect(back != now and again == now, 'the last change goes and returns')
    with t.step('adesign.save') as s:
        name = t.page.locator(f'{ROOM} input[data-key=name]').filter(visible=True).first
        if not name.count():
            do(t, 'part:body')
        name.fill('투어 시험기')
        name.press('Tab')
        t.pause(1)
        s.expect(t.text('.fd-state') == '저장 전', 'the bar says that it is not saved')
        saved = t.answer_to(lambda: t.page.locator('.fd-save').click(), '/flight-lab/save')
        s.fact('answer', sorted(saved)[:12])
        t.until("() => /R\\d+ 저장됨/.test(document.querySelector('.fd-state').textContent)", 'the bar says that it is saved', 30)
        s.fact('in the list', any('투어 시험기' in x for x in t.page.locator('.fd-library option').all_text_contents()))
        s.expect(s.facts['in the list'], 'the design stands in the select')
    with t.step('adesign.suggest') as s:
        do(t, 'part:study')
        run = t.page.locator(f'{ROOM} [data-do="run:suggest"]').filter(visible=True).first
        run.scroll_into_view_if_needed()
        run.click()
        t.until("() => document.querySelector('.fd-room [data-do=dismiss]') && !document.querySelector('.fl-wait')?.checkVisibility()", 'the sets are compared', 180)
        t.settle()
        s.fact('values', t.lines('.fd-properties .fl-line, .fd-properties .fl-stats, .fd-properties tr')[:16])
        s.expect(numbers(' '.join(s.facts['values'])), 'sets with their times')
        s.picture('sets')
        do(t, 'dismiss')
    with t.step('adesign.optimize') as s:
        if not t.page.locator(f'{ROOM} [data-do="run:optimize"]').filter(visible=True).count():
            do(t, 'part:study')
        run = t.page.locator(f'{ROOM} [data-do="run:optimize"]').filter(visible=True).first
        if not run.count() or not run.is_enabled():
            s.fact('possible', False)
            s.cannot('DESAIN is not installed for this server')
        else:
            run.click()
            t.pause(3)
            s.picture('running')
            t.until("() => document.querySelector('.fd-room [data-do=dismiss]') && !document.querySelector('.fl-wait')?.checkVisibility()", 'the search ends', 900)
            t.settle()
            s.fact('values', t.lines('.fd-properties .fl-line, .fd-properties .fl-stats, .fd-properties tr')[:20])
            s.expect(numbers(' '.join(s.facts['values'])), 'the best shape and its gain')
            do(t, 'dismiss')
    with t.step('adesign.analysis') as s:
        go_on(t, 'model')
        t.until("() => {const tools = document.querySelector('.am-tools'); return tools?.textContent && !tools.querySelector('[data-tone=info]')}", 'AVL answers, or says why not', 180)
        t.settle()
        s.fact('state', t.lines('.am-tools > *'))
        s.fact('sections', t.lines('.am-list button'))
        s.fact('values', t.lines('.am-table tbody tr')[:20])
        s.expect(numbers(' '.join(s.facts['values'])), 'lift, drag and stability')
        s.expect(len(s.facts['sections']) >= 4 and t.page.locator('.am-graphs .am-graph').count() > 1, 'sections with their graphs')
        s.picture('model')
        if t.page.locator('.am-tools [data-side="formula"]').count():
            avl = t.lines('.am-table tbody tr')
            t.page.locator('.am-tools [data-side="formula"]').click()
            t.pause(.8)
            s.expect(t.lines('.am-table tbody tr') != avl, 'the switch shows the quick estimate beside AVL')
            t.page.locator('.am-tools [data-side="avl"]').click()
        else:
            s.cannot('AVL is not installed for this server')
    with t.step('adesign.to_lab') as s:
        go_on(t, 'control')
        go_on(t, 'check')
        s.fact('marks', t.page.locator('.fd-step').evaluate_all('nodes => nodes.map(n => n.dataset.mark)'))
        t.page.locator('.fd-next').click()
        t.until("() => location.hash.startsWith('#/drone') && document.querySelector('.task-choice')?.checkVisibility()", '비행 시뮬레이션', 60)
        t.until("() => [...document.querySelectorAll('.task-choice[aria-pressed=true]')].some(n => n.innerText.includes('투어 시험기'))", 'the design is chosen on the shelf', 60)
        t.settle()
        s.fact('chosen', [line for line in t.lines('.task-choice[aria-pressed=true]') if '투어' in line])
        s.expect(s.facts['chosen'], 'the design is chosen on the shelf')


@scene('adesign.save')
def questions(t):
    """What the page asks before something is lost, always beside the button that was pressed."""
    t.start()
    with t.step('adesign.save') as s:
        new_design(t, 'nori')
        t.answer_to(lambda: t.page.locator('.fd-save').click(), '/flight-lab/save')
        t.pause(1)
        first = shape(t)
        t.page.locator(f'{ROOM} .fl-controls input[type=range][data-key="length_m"]').focus()
        for _ in range(4):
            t.page.keyboard.press('ArrowRight')
        t.pause(1.5)
        s.expect(shape(t) != first, 'the shape is another one')
        t.page.locator('.fd-library').select_option('KP2A')
        t.see('.fd-ask')
        s.fact('question', t.lines('.fd-ask p, .fd-ask button'))
        s.picture('question')
        t.page.keyboard.press('Escape')
        t.pause(.5)
        s.expect(t.text('.fd-state') == '저장 전', 'nothing happens without an answer')
        saved = t.answer_to(lambda: t.page.locator('.fd-step').nth(1).click(), '/flight-lab/save')
        s.expect(saved['revision'] == 2, 'the next step saves the change')
