"""Roles: the windows of the pilot, the PSU, the vertiport and the decisions."""
import re

from flows import control, small_day, speed, wait_flying
from steps import numbers, scene

AREA = 'Roles'


def role(t, name):
    if not t.page.locator('.stakeholder-workspace').filter(visible=True).count():
        control(t, '이해관계자')
        t.see('.stakeholder-workspace')
    tab = t.page.locator(f'#stakeholder-tab-{name}')
    if tab.count() and tab.is_visible():
        tab.click()
    t.pause(1)
    t.settle()


@scene('roles.pilot', 'roles.profile', 'roles.psu', 'roles.vertiport', 'roles.decisions')
def roles(t):
    t.start()
    small_day(t)
    speed(t, 10)
    wait_flying(t, 2)
    speed(t, 1)
    with t.step('roles.pilot') as s:
        role(t, 'pilot')
        chosen = t.page.locator('.pilot-console select').filter(visible=True).first
        offered = chosen.locator('option').evaluate_all('nodes => nodes.map(n => n.value)')
        s.note('aircraft', offered)
        s.expect(len([x for x in offered if x]) >= 2, 'the aircraft in the air to choose from')
        said = []
        for value in [x for x in offered if x][:2]:
            chosen.select_option(value)
            t.pause(2)
            t.settle()
            said.append(t.text('.pilot-console'))
            s.picture(str(len(said)))
        s.expect(len(set(said)) == len(said), 'each aircraft has its own instruction')
        s.expect(all(re.search(r'\d+(\.\d+)? m\b', x) and re.search(r'\d m/s', x) for x in said), 'height and speed of the aircraft')
        s.fact('radar beside it', t.button('주변 레이더').count() > 0)
        s.expect(t.page.locator('.pilot-console').count(), 'the console of the pilot')
    with t.step('roles.profile') as s:
        if not t.page.locator('#pilot-apply').is_visible():
            t.press('운항 파라미터', exact=False)
        t.see('#pilot-apply')
        fields = t.page.locator('input[id^="pilot-"]')
        s.fact('fields', fields.evaluate_all('nodes => nodes.map(n => [n.id, n.value, n.min, n.max])'))
        first = fields.first
        before = first.input_value()
        first.fill('99999')
        t.page.locator('#pilot-apply').click()
        t.pause(1.5)
        s.fact('wrong value refused', first.evaluate('n => !n.checkValidity()') or t.page.locator('.sim-error:not(:empty)').count() > 0)
        s.picture('refused')
        t.page.locator('#pilot-reset').click()
        t.pause(1)
        s.fact('기본값', first.input_value())
        value = float(before) - 1
        first.fill(f'{value:g}')
        t.page.locator('#pilot-apply').click()
        t.pause(2)
        s.fact('kept', first.input_value())
        s.expect(s.facts['wrong value refused'], 'a wrong value is refused')
        s.expect(s.facts['기본값'] == before, '기본값 gives the value of before back')
    with t.step('roles.psu') as s:
        role(t, 'psu')
        t.see('.psu-monitor, .psu-control', 40)
        t.until("() => [...document.querySelectorAll('.psu-counts button')].filter(n => /[0-9]/.test(n.innerText)).length >= 4", 'the figures of the region', 40)
        s.note('values', [re.sub(r'\s+', ' ', value) for value in t.page.locator('.psu-counts button').all_inner_texts()])
        s.fact('figures', [value.rsplit(' ', 1)[0] for value in s.notes['values']])
        s.picture('region')
        near = t.page.locator('button').filter(has_text='접근').filter(has_text='데크').filter(visible=True).first
        if near.count():
            near.click()
            t.pause(1)
            t.settle()
        tabs = t.page.locator('.psu-view-tabs button').filter(visible=True)
        s.fact('views', t.lines('.psu-view-tabs button'))
        for index in range(tabs.count()):
            tabs.nth(index).click()
            t.pause(2)
            t.settle()
            s.picture(str(index + 1))
        s.expect(tabs.count() >= 3, 'the views of the PSU')
        s.expect(numbers(' '.join(s.notes['values'])), 'figures of the traffic')
        search = t.page.locator('.psu-monitor input[type=search], .psu-control input[type=search]').filter(visible=True).first
        if search.count():
            search.fill('잠실')
            t.pause(1)
            s.fact('search', True)
            s.picture('search')
    with t.step('roles.vertiport') as s:
        role(t, 'vertiport')
        t.see('.vp-console', 40)
        ports = t.page.locator('.stakeholder-workspace select').filter(visible=True).first
        s.fact('vertiports', ports.locator('option').evaluate_all('nodes => nodes.map(n => n.textContent.trim())'))
        ports.select_option(index=1)
        t.pause(2)
        t.settle()
        s.fact('columns', t.lines('.vp-console th'))
        s.picture()
        s.expect(t.drawn('.vp-console') > 5, 'the picture of the deck')
        s.expect(len(s.facts['vertiports']) >= 3, 'the three vertiports')
    with t.step('roles.decisions') as s:
        t.page.locator('#stakeholder-decisions').click()
        t.see('.dc-window')
        t.settle()
        tabs = t.page.locator('.dc-tabs button')
        s.fact('rules', t.lines('.dc-tabs button'))
        for index in range(tabs.count()):
            tabs.nth(index).click()
            t.pause(1)
            s.picture(str(index + 1))
        s.expect(t.page.locator('.dc-svg').count(), 'the drawing of the rule')
        # The chart of the vertiport has had no slider of its own since 2026-12-26: a value of the PSU is moved.
        tabs.first.click()
        t.pause(.5)
        slider = t.page.locator('.dc-slider input, input.dc-slider').filter(visible=True).first
        before = slider.input_value()
        slider.focus()
        t.page.keyboard.press('ArrowRight')
        t.page.keyboard.press('ArrowRight')
        t.pause(.5)
        s.note('value', [before, slider.input_value()])
        s.expect(slider.input_value() != before, 'the value moves')
        t.page.locator('.dc-primary').filter(visible=True).first.click()
        t.pause(2)
        s.note('answer', t.lines('.dc-window [role=status]'))
        t.press('초기 상태로', exact=False)
        for _ in range(20):
            if slider.input_value() == before:
                break
            t.pause(.5)
        s.expect(slider.input_value() == before, 'the first value is back')
