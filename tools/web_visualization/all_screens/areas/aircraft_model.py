"""The 6 degree of freedom model of a design (6자유도 모델): AVL by itself, the sections, the values under the pointer, the switch."""
from steps import scene

AREA = 'Model of a design'
PAGE = '.am-page'


def enter(t, seconds=120):
    t.open('#/uam/flight_design/model')
    t.see(PAGE, seconds)


def solved(t, seconds=90):
    """AVL begins by itself. Its sign goes when it has answered, or when the estimate has to do."""
    t.until("() => {const chip = document.querySelector('.am-tools .adt-chip'); return chip && chip.dataset.tone !== 'info' && document.querySelector('.am-graphs .am-graph')}",
            'the values of the model', seconds)
    t.settle()


def chip(t):
    return t.page.locator('.am-tools .adt-chip').first.inner_text().strip()


def rows(t):
    """The rows of the chosen section: name, value, unit, source."""
    return t.page.locator(f'{PAGE} tbody[data-now] tr:not(.am-group)').evaluate_all(
        'rows => rows.map(row => [...row.children].map(cell => cell.innerText.trim()))')


def choose(t, section):
    t.page.locator(f'.am-list [data-section="{section}"]').click()
    t.pause(.6)


def look_at(t, side):
    t.page.locator(f'.am-tools [data-side="{side}"]').click()
    t.pause(.5)


@scene('amodel.solve', 'amodel.sections', 'amodel.values', 'amodel.switch')
def model(t):
    t.start()
    with t.step('amodel.solve') as s:
        enter(t)
        solved(t)
        s.fact('what flies', chip(t))
        s.fact('sections', t.lines('.am-list button'))
        if t.page.locator('.am-tools [data-side]').count():
            s.expect(chip(t) == '비행 모델 AVL', 'the aircraft flies with the values of AVL')
        else:
            s.cannot('AVL is not installed for this server: ' + chip(t))
    sections = t.page.locator('.am-list [data-section]').evaluate_all('nodes => nodes.map(n => n.dataset.section)')
    with t.step('amodel.sections') as s:
        for section in sections:
            choose(t, section)
            told, graphs = rows(t), t.page.locator('.am-graphs .am-graph').count()
            s.fact(section, dict(rows=told, graphs=graphs))
            s.expect(told and graphs, f'{section} has rows and graphs')
            s.expect(all(value and '–' not in value for _, value, *_ in told), f'every row of {section} has a value')
            s.picture(section)
    with t.step('amodel.values') as s:
        choose(t, 'lift' if 'lift' in sections else 'drag')
        x, y = t.middle('.am-graphs canvas')
        seen = []
        for step in (-60, 0, 60):
            t.page.mouse.move(x + step, y)
            t.pause(.3)
            seen.append(t.page.locator('.am-note').filter(visible=True).first.inner_text())
        s.fact('under the pointer', seen)
        s.expect(len(set(seen)) == 3, 'the note follows the pointer')
        s.picture()
        t.page.mouse.move(5, 5)
    with t.step('amodel.switch') as s:
        if not t.page.locator('.am-tools [data-side]').count():
            s.cannot('without AVL there is nothing to choose')
        else:
            switch(t, s)


def switch(t, s):
    choose(t, 'stability')
    lattice = rows(t)
    look_at(t, 'formula')
    estimate = rows(t)
    s.fact('간이 계산', estimate)
    sources = {(row[3], other[3]) for row, other in zip(lattice, estimate)}
    s.expect(sources == {('AVL', '간이 계산'), ('형상 설계', '형상 설계')}, 'the sources change with the switch, what the design gives stays')
    s.expect([row[0] for row in estimate] == [row[0] for row in lattice] and estimate != lattice, 'the values change, the rows stay')
    s.expect(chip(t) == '비행 모델 AVL', 'what flies stays')
    s.picture()
    look_at(t, 'avl')
    s.expect(rows(t) == lattice, 'and back')
