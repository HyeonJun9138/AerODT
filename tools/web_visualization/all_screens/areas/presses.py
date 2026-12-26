"""Every button of the rooms, one after the other: what does the page say after it? A button that lost its work says nothing any more.

The other areas use the functions with a purpose; here nothing is left out because nobody thought of it. What a press shows is a line of
the screen: `[press NAME] words`. Only lines that both walks of the old program have are compared (compare.py), so clocks do no harm.
"""
import re
import time

from flows import open_map, open_page, open_shelf, small_day
from steps import scene

from areas.aircraft_design import PAGES, STANDS, go_on, new_design
from areas.home import open_lab, research_task, unlock_research
from areas.single import plan, seat, start_plan
from areas.vehicle import ready

AREA = 'Every button'
ROOMS = {
    'vertisim': '#/uam/design_analysis/vertiport',
    'trafficsim': '#/uam/design_analysis/routes',
    'commsim': '#/uam/design_analysis/infrastructure',
    'psusim': '#/uam/design_analysis/psu',
    'watch': '#/uam/design_analysis/operations_watch',
    'design': '#/uam/flight_design',
    'lab': '#/uam/flight_lab/tunnel',
    'vehicle': '#/uam/flight_test_twin/vdt',
    'landing': '#/uam/operations_twin/landing_assist',
    'link': '#/uam/flight_test_twin/link_test',
    'live': '#/uam/flight_test_twin/monitor',
    'drone': '#/drone/flight_sim/fly',
    'satellite': '#/satellite/satellite_observation/live',
    'orbit': '#/satellite/orbit_sim/orbit',
    'orbit_run': '#/satellite/orbit_sim/operations',
    'cinema': '#/library/cinema',
}
RESEARCH = ('landing', 'link', 'live')  # rows behind the number of 연구실
# Leaving, deleting, files, long calculations and switches of the whole window: other steps use these.
LEAVE = (r'^AAM$|^Drone$|^Satellite$|^Back to|^Advanced Air|^Connection and|돌아가기|삭제|종료|끝내기|로그아웃|목록|^홈|내려받기|다운로드|저장|취소|적용|바로가기|전체 화면|녹화|촬영|초기화|나가기|내 계정|(?<!도착지 )바꾸기|소리|어두운 화면|밝은 화면|'
         r'시작|생성|만들기|열기|가져오기|불러오기|최적화|튜닝|분석|계산|검증|추천|사이드바|출처|기록|닫기|연결')
WORK = """([inside, outside]) => {
  const top = [...document.querySelectorAll('dialog[open]')].filter(d => d.matches(':modal')).pop() ?? document.body;
  return [...top.querySelectorAll('button, summary, [role=tab], [role=switch], [role=radio]')].filter(n => {
    if (n.disabled || n.closest(outside) || (inside && !n.closest(inside)) || !n.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false;
    const r = n.getBoundingClientRect(); return r.width && r.height}).map(n => {
      const name = (n.getAttribute('aria-label') || n.textContent || n.title || '').trim().replace(/\\s+/g, ' ').slice(0, 50);
      n.dataset.tourName = name; return name})}"""
REACH = """() => [...document.querySelectorAll('button, summary, [role=tab]')].filter(n => {
  if (n.disabled || n.closest('.app-sidebar, #home') || !n.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false;
  const r = n.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return top && n.contains(top)}).length"""
COVERED = """() => [...document.querySelectorAll('#operations-loading[open], .drs-loading, .studio-shell__loading')].some(n => n.checkVisibility())"""
PRESS = """name => {const n = [...document.querySelectorAll('[data-tour-name]')].find(n => n.dataset.tourName === name && !n.disabled && n.checkVisibility());
  if (!n) return false; n.scrollIntoView({block: 'nearest'}); const r = n.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  if (!top || !(n.contains(top) || top.contains(n))) return false; n.click(); return true}"""
# The buttons of the list a button stands in.
KIN = """name => {let list = [...document.querySelectorAll('[data-tour-name]')].find(n => n.dataset.tourName === name)?.parentElement;
  while (list && list.querySelectorAll('[data-tour-name]').length < 4) list = list.parentElement;
  return [...list?.querySelectorAll('[data-tour-name]') ?? []].map(n => n.dataset.tourName)}"""


def shown(t):
    from steps import CONTROLS
    lines = {re.sub(r'\s+', ' ', x)[:90] for x in t.texts()} | set(t.page.evaluate(CONTROLS))
    return {re.sub(r'\d+([.,:]\d+)*', '#', line) for line in lines}


def press_all(t, s, enter, most=130, inside='', stands=None):
    home = inside.startswith('#home')  # the pages above the rooms stand in the dialog that closes over a room
    where = [inside, '.app-sidebar' if home else '.app-sidebar, #home']
    done, answers, pressed, newest, loads = set(), [], 0, [], {}
    address = t.page.url
    while pressed < most:
        names = [name for name in t.page.evaluate(WORK, where) if name and name not in done and not re.search(LEAVE, name)]
        if not names:
            break
        # What the last press has brought comes first: a panel that opened is gone after the next button beside it.
        name = next((one for one in newest if one in names), names[0])
        done.add(name)
        before, kin = shown(t), t.page.evaluate(KIN, name)
        if not t.page.evaluate(PRESS, name):
            continue  # it lies under another window
        pressed += 1
        t.pause(.45)
        if t.page.evaluate(COVERED):  # another place or another aircraft of the flight room
            t.until(f'() => !({COVERED})()', f'the picture of the loading goes away after {name}', 180)
            # Each of the forty places takes its half minute, and they are walked with a purpose elsewhere: two of a list are enough here.
            first = kin[0] if kin else name
            loads[first] = loads.get(first, 0) + 1
            if loads[first] > 1:
                done.update(kin)
        newest = [one for one in t.page.evaluate(WORK, where) if one not in names and one not in done] + newest
        fresh = sorted(shown(t) - before)
        answers.append(f'[press {name}] ' + ('changes nothing' if not fresh else 'changes the page'))
        answers += [f'[press {name}] {line}' for line in fresh[:12]]
        if t.page.url.split('?')[0] != address.split('?')[0] or (not home and t.page.locator('dialog#home[open]').count()) or (stands and not stands()):  # it led to another room
            enter()
    s.more = answers
    s.note('pressed', pressed)
    s.expect(pressed > 2, 'buttons to press')


def room(name, address):
    @scene(f'press.{name}')
    def walk(t):
        t.start()

        def enter():
            if name in RESEARCH:
                unlock_research(t, '#/uam')
                research_task(t, address)
            elif name == 'lab':
                open_lab(t, address)
            else:
                t.open(address)
            last, still, end = -1, 0, time.time() + 240
            while still < 3 and time.time() < end:  # ready when the number of the buttons that can be reached stands still
                t.pause(2)
                now = t.page.evaluate(REACH)
                still = still + 1 if now > 3 and now == last else 0
                last = now
            t.settle(60)

        with t.step(f'press.{name}') as s:
            enter()
            press_all(t, s, enter)
    walk.__name__ = name


for one, where in ROOMS.items():
    room(one, where)


def desk(name, first, again=None, inside='', stands=None):
    """A page that needs something beside its address: an aircraft in the select, a flight in the list."""
    @scene(f'press.{name}')
    def walk(t):
        t.start()
        with t.step(f'press.{name}') as s:
            first(t)
            press_all(t, s, lambda: (again or first)(t), inside=inside, stands=stands and (lambda: t.page.locator(stands).filter(visible=True).count()))
    walk.__name__ = name


def own_step(step):
    """A step of a new design, reached with the button at the right end of the bar as a person does."""
    def first(t):
        new_design(t, 'alto')
        for one in ('model', 'control', 'check'):
            go_on(t, one)
            if one == step:
                return

    def again(t):
        t.open(PAGES[step])
        t.see(STANDS[step], 120)
        t.settle()
    return first, again


def recorded(t):
    plan(t)
    start_plan(t)
    open_page(t, 'records')


for step in ('model', 'control', 'check'):
    desk('design_' + step, *own_step(step))
    desk('kp2_' + step, lambda t, step=step: ready(t, step))
desk('shelf', open_shelf, inside='#home', stands='.task-choice')
desk('plan', lambda t: open_page(t, 'plan'))
desk('records', recorded, lambda t: open_page(t, 'records'))


@scene('press.map')
def day(t):
    """The map with a small day: the bar, its menus, the windows."""
    t.start()
    with t.step('press.map') as s:
        def enter():
            open_map(t, '/multi')
            small_day(t)

        enter()
        press_all(t, s, enter)


@scene('press.cockpit')
def cockpit(t):
    """Every switch and every page of the instruments, in the seat of a single flight by hand that stands at its gate."""
    t.start()
    with t.step('press.cockpit') as s:
        seat(t)
        press_all(t, s, lambda: seat(t), inside='[class*=cockpit]',
                  stands=lambda: t.page.evaluate("() => Boolean(globalThis.aerodtDiagnostics?.globe?.cockpit?.active)"))
