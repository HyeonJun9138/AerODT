"""Home and frame: the ring of solutions, task lists, search, language, theme, sound, sidebar, version, research lock."""
import re

from steps import scene

AREA = 'Home and frame'


def cards(t):
    return t.page.locator('.domain-card').evaluate_all("nodes => nodes.map(n => n.dataset.domain)")


def front(t):
    return t.page.locator('.domain-card[data-slot="front"]').get_attribute('data-domain')


def bring_front(t, domain):
    for _ in range(6):
        if front(t) == domain:
            return
        before = front(t)
        t.page.locator('.domain-arrow--next').click()
        t.until("before => document.querySelector('.domain-card[data-slot=front]')?.dataset.domain !== before", 'the ring turns', argument=before)
        t.pause(.6)


def tasks(t):
    return t.lines('[data-home-cards] .task-button strong')


def task_list(t, address, wait=60):
    t.open(address, 'dialog#home[data-directory="tasks"]')
    t.until("() => document.querySelectorAll('[data-home-cards] .task-button, [data-home-cards] .task-choice, [data-task-actions] button').length", 'rows of the task list', wait)
    t.settle()


def give_number(t):
    t.see('#research-code', 60)
    t.page.locator('#research-code').fill(t.values['pin'])
    t.page.locator('.research-access button[type=submit]').click()


def unlock_research(t, address='#/uam'):
    """Opens the rows of 연구실 the way a user does. The lock belongs to the page: a new load asks again."""
    task_list(t, address)
    t.page.locator('[data-research="open"]').click()
    give_number(t)
    t.see('dialog#home[data-research="true"]')
    t.settle()


def open_lab(t, address='#/uam/flight_lab/tunnel'):
    """A room of 연구실 by its address: the number is asked for before anything is loaded."""
    t.open(address)
    give_number(t)


def research_task(t, address):
    """One row of 연구실, after unlock_research. A new load of the page would ask for the research number again."""
    key = address.split('?')[-1].lstrip('?#/')
    back = t.page.locator('button').filter(has_text=re.compile(r'^\s*연구실\s*$')).filter(visible=True).first
    if not t.page.locator('dialog#home[open]').count() and back.count():
        back.click()
        t.see('dialog#home[data-research="true"]')
        t.settle()
    row = t.page.locator(f'dialog#home[open] [data-task="{key}"], dialog#home[open] [data-task$="{key.split("/", 1)[1]}"]').filter(visible=True).first
    if row.count():
        row.click()
    else:
        t.page.evaluate('address => {location.hash = address}', '#/' + key)
    t.pause(2)


@scene('home.ring', 'home.aam_tasks', 'home.task_list', 'home.search')
def ring(t):
    t.start()
    with t.step('home.ring') as s:
        t.see('.domain-card[data-slot="front"]')
        s.fact('cards', cards(t))
        s.fact('names', t.lines('.domain-card'))
        first = front(t)
        order = [first]
        for key in ('ArrowRight', 'ArrowRight', 'ArrowRight', 'End', 'Home'):
            t.page.keyboard.press(key)
            t.pause(.9)
            order.append(front(t))
        s.fact('turning with arrows, End and Home', order)
        s.expect(set(order) == set(cards(t)) and order[3] == first, 'every card comes to the front')
        bring_front(t, 'aam')
    with t.step('home.aam_tasks') as s:
        t.page.locator('.domain-card[data-domain="aam"]').click()
        t.see('.aam-choice')
        t.pause(.8)
        s.fact('three parts', t.lines('.aam-choice'))
        s.expect(t.page.locator('.aam-choice').evaluate_all('nodes => nodes.map(n => n.dataset.domain)') == ['flight_design', 'drone', 'uam'], 'design, flight simulation, operations')
        s.expect(t.page.locator('.aam-lab').is_visible(), '연구실 is a button beside them')
        s.fact('address', t.page.evaluate('location.hash'))
        s.picture()
        t.page.keyboard.press('Escape')
        t.see('.domain-card[data-slot="front"]')
    with t.step('home.task_list') as s:
        for place in ('uam', 'satellite', 'drone'):
            if place == 'drone':
                t.open('#/drone', 'dialog#home[data-directory="tasks"]')
                t.see('.task-choice')
                t.settle()
                s.fact(place, t.lines('.task-choices h3'))
            else:
                task_list(t, f'#/{place}')
                s.fact(place, t.lines('[data-home-cards] .task-group h3, [data-home-cards] .task-button strong, .task-button--primary'))
            s.picture(place)
        s.expect(len(s.facts['uam']) > 6 and len(s.facts['satellite']) > 2, 'rows in both lists')
    with t.step('home.search') as s:
        task_list(t, '#/uam')
        t.page.keyboard.press('/')
        s.expect(t.page.evaluate("document.activeElement.type === 'search'"), 'the / key goes to the search')
        found = {}
        # The names of the pages of before lead to what took their place, from any list of AAM.
        for word in ('버티포트', 'VDT', '비행체 설계', '비행체 분석', '조종 연습', '통합 운항', '풍동', '없는단어'):
            t.page.locator('.task-search input').fill(word)
            t.see('.task-results')
            found[word] = [t.text('.task-results'), *tasks(t)]
        s.fact('found', found)
        s.expect(all(len(rows) > 1 for word, rows in found.items() if word != '없는단어') and len(found['없는단어']) == 1, 'only rows with the word')
        t.page.locator('.task-search input').fill('버티포트')
        s.picture()


@scene('home.last_task', 'home.switch', 'home.sidebar', 'home.sound')
def frame(t):
    t.start()
    t.open('#/uam/design_analysis/psu', '.pl-root')
    t.settle()
    with t.step('home.sidebar') as s:
        bar = t.page.locator('#app-sidebar')
        s.fact('rows', t.lines('#app-sidebar .app-sidebar__row'))
        width = bar.bounding_box()['width']
        t.page.keyboard.press('Control+Backslash')
        t.until("w => Math.abs(document.getElementById('app-sidebar').getBoundingClientRect().width - w) > 60", 'the bar folds', argument=width)
        t.pause(.5)
        s.fact('widths', [width, bar.bounding_box()['width']])
        s.picture('folded')
        t.page.keyboard.press('Control+Backslash')
        t.until("w => Math.abs(document.getElementById('app-sidebar').getBoundingClientRect().width - w) < 2", 'the bar opens', argument=width)
        t.page.locator('#app-sidebar .app-sidebar__row').first.focus()
        for key in ('End', 'Home', 'ArrowDown'):
            t.page.keyboard.press(key)
        s.fact('arrows reach', t.page.evaluate("document.activeElement.getAttribute('aria-label')"))
    with t.step('home.sound') as s:
        t.page.locator('.app-sidebar__sound').click()
        t.see('#app-sound')
        s.fact('controls', t.lines('#app-sound label, #app-sound .adt-field, #app-sound h2'))
        slider = t.page.locator('#app-sound input[type=range]').first
        s.fact('sliders', t.page.locator('#app-sound input[type=range]').count())
        slider.evaluate("e => {e.value = '35'; e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true}));}")
        s.picture()
        t.page.reload()
        t.see('.pl-root', 60)
        t.page.locator('.app-sidebar__sound').click()
        s.fact('kept after a reload', t.page.locator('#app-sound input[type=range]').first.input_value())
        s.expect(s.facts['kept after a reload'] == '35', 'the level is kept')
        t.page.keyboard.press('Escape')
        s.note('hearing', 'needs a person with speakers')
    with t.step('home.last_task') as s:
        t.page.locator('.app-sidebar__brand').click()
        t.see('dialog#home[open]')
        t.settle()
        s.picture()
        t.page.locator('[data-home-close]').click()
        t.see('.pl-root')
        t.until("() => !document.getElementById('home').open", 'the start page is gone')  # the address below is written back with it
        s.fact('address', t.page.evaluate('location.hash'))
        s.expect('psu' in s.facts['address'], 'the same screen is back')
    with t.step('home.switch') as s:
        t.settle()
        t.page.locator('.app-sidebar__domain').click()
        t.pause(1.5)
        if t.page.locator('.domain-back').is_visible():  # the page of the tasks stands in between when the map is open
            t.page.locator('.domain-back').click()
        t.see('.domain-card[data-slot="front"]')
        bring_front(t, 'satellite')
        t.page.locator('.domain-card[data-domain="satellite"]').click()
        t.see('.domain-confirm')
        s.fact('question', t.text('.domain-confirm'))
        s.picture()
        t.page.locator('.domain-confirm__no').click()
        t.see('.domain-confirm', state='hidden')
        s.expect(t.page.locator('.domain-card').count() > 0, '취소 stays')
        t.page.locator('.domain-card[data-domain="satellite"]').click()
        t.page.locator('.domain-confirm__yes').click()
        t.page.wait_for_url(re.compile('#/satellite'), timeout=60000)
        t.see('dialog#home[data-directory="tasks"]', 60)
        t.settle()
        s.fact('address', t.page.evaluate('location.hash'))


@scene('home.language', 'home.theme', 'home.version', 'home.research_lock')
def settings(t):
    t.start()
    with t.step('home.language') as s:
        task_list(t, '#/uam')
        korean = tasks(t)
        t.page.locator('[data-home-language="en"]').click()
        t.until("before => document.querySelector('[data-home-cards] .task-button strong').textContent !== before", 'English words', argument=korean[0])
        t.settle()
        t.pause(1)
        s.fact('English', t.texts())
        left = [word for word in t.texts() if re.search('[가-힣]', word) and word != '한국어']
        s.expect(not left, f'no Korean word stays: {left[:4]}')
        s.picture()
        t.page.reload()
        t.see('dialog#home[data-directory="tasks"]', 60)
        t.settle()
        s.expect(tasks(t) != korean, 'English stays after a reload')
        t.page.locator('[data-home-language="ko"]').click()
        t.settle()
        s.expect(tasks(t) == korean, 'Korean again')
    with t.step('home.theme') as s:
        look = "() => [document.documentElement.dataset.theme, getComputedStyle(document.getElementById('home')).color]"
        first = t.page.evaluate(look)
        t.page.locator('[data-home-theme]').click()
        t.pause(.8)
        second = t.page.evaluate(look)
        s.fact('theme and colour of the text', [first, second])
        s.expect(first[0] != second[0] and first[1] != second[1], 'the colours change')
        s.picture()
        t.page.locator('[data-home-theme]').click()
    with t.step('home.version') as s:
        t.page.locator('#home-updates').click()
        t.see('#release-history')
        t.until("() => document.querySelectorAll('.release-list article').length", 'versions in the list')
        s.fact('versions listed', t.page.locator('.release-list article').count())
        shown = set(t.page.locator('[data-server-version]').evaluate_all("nodes => nodes.map(n => n.textContent.trim()).filter(Boolean)"))
        s.note('version', sorted(shown))
        s.expect(len(shown) == 1, 'one number everywhere')
        s.picture()
        t.page.keyboard.press('Escape')
    with t.step('home.research_lock') as s:
        ask = """path => fetch(path, {cache: 'no-store'}).then(r => r.status)"""
        # The lock of the server is seen from outside, without a cookie: a landing record needs it. This browser may have opened it before.
        s.fact('locked', t.page.evaluate("path => fetch(path, {cache: 'no-store', credentials: 'omit'}).then(r => r.status)", '/api/landing-assist'))
        task_list(t, '#/uam')
        t.page.locator('[data-research="open"]').click()
        wrong = str((int(t.values['pin']) + 1) % 10000).zfill(4)
        t.page.locator('#research-code').fill(wrong)
        t.page.locator('.research-access button[type=submit]').click()
        t.until("() => document.querySelector('.research-access [role=status]').textContent", 'the refusal')
        s.fact('refusal', t.text('.research-access [role=status]'))
        t.page.locator('#research-code').fill(t.values['pin'])
        t.page.locator('.research-access button[type=submit]').click()
        t.see('dialog#home[data-research="true"]')
        t.settle()
        s.fact('rows', tasks(t))
        s.expect(len(s.facts['rows']) > 1, 'rows of 연구실')
        s.fact('open', t.page.evaluate(ask, '/api/landing-assist'))
        s.picture()
        t.page.locator('[data-research="close"]').click()
        t.pause(.5)
        s.fact('locked again', t.page.evaluate(ask, '/api/landing-assist'))


ANDROID = 'Mozilla/5.0 (Linux; Android 15; SM-S931N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'


@scene('home.sidebar', 'home.ring', 'home.full_screen')
def phone(t):
    t.start(phone=True, user_agent=ANDROID)
    with t.step('home.ring') as s:
        t.see('.domain-card[data-slot="front"]')
        t.settle()
        s.expect(t.page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'nothing hangs over the edge of the phone')
    t.open('#/uam/design_analysis/psu', '.pl-root')
    t.settle()
    with t.step('home.sidebar') as s:
        opener = t.page.locator('[aria-controls="app-sidebar"], .app-topbar__menu, [data-sidebar-open], .app-sidebar__toggle').filter(visible=True).first
        opener.tap()
        t.see('#app-sidebar')
        t.pause(.6)
        s.picture()
        t.pause(.3)
    with t.step('home.full_screen') as s:  # the row is there on an Android phone only
        t.page.locator('.app-sidebar__full').tap()
        t.until('() => document.fullscreenElement', 'full screen')
        s.fact('row', t.text('.app-sidebar__full'))
        s.picture()
        t.page.locator('.app-sidebar__full').tap()
        t.until('() => !document.fullscreenElement', 'back from full screen')
