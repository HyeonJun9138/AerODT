"""Sign-in and accounts: login, joining, passwords, own account, monitor, administration, notices of the server."""
import re
import time

from steps import numbers, scene

AREA = 'Sign-in and accounts'
LOGIN = '/account/login'


def type_in(t, **fields):
    for name, value in fields.items():
        t.page.locator(f'input[name="{name}"]').fill(value)


def send(t):
    t.page.locator('form button.primary').click()


def alert(t):
    t.until("() => document.querySelector('.error[role=alert]')?.textContent.trim()", 'the refusal under the form')
    return t.text('.error[role=alert]')


def log_in(t, email, password):
    t.page.goto(t.origin + LOGIN)
    type_in(t, username=email, password=password)
    send(t)


@scene('account.login.open', 'account.login', 'account.logout')
def login(t):
    t.start(signed_in=False)
    member = t.values['member']
    with t.step('account.login.open') as s:
        t.page.goto(t.origin + '/')
        t.page.wait_for_url('**' + LOGIN)
        cover = t.page.evaluate("""async () => {const i = new Image(); i.src = '/account/cover.png'; await i.decode(); return i.naturalWidth}""")
        s.expect(cover > 500, 'the cover picture is there')
        s.fact('words', [w for w in ('로그인', '회원가입', '비밀번호 찾기', '개발자 버전', '이메일', '비밀번호') if t.has_text(w)])
        s.expect(len(s.facts['words']) == 6, 'fields, buttons and links of the sign-in page')
        t.until("() => /^v\\d/.test(document.querySelector('[data-server-version]').textContent)", 'the version beside the logo')
    with t.step('account.login') as s:
        type_in(t, username=member['email'], password='wrong value 1!')
        t.page.get_by_role('button', name='비밀번호 표시').click()
        s.fact('password shown after the eye', t.page.locator('input[name=password]').get_attribute('type'))
        send(t)
        s.fact('refusal', alert(t))
        s.expect(t.page.url.endswith('/login'), 'the sign-in page stays')
        s.picture('refused')
        t.page.wait_for_load_state('networkidle')  # the refusal comes with a new page: what is typed while it loads is gone
        type_in(t, username=member['email'], password=member['password'])
        send(t)
        t.page.wait_for_url(re.compile(r'/(#.*)?$'))
        t.home_ready()
        s.expect(t.page.locator('.domain-card').count() > 0, 'home opens')
    with t.step('account.logout') as s:
        t.page.goto(t.origin + '/account')
        t.until("() => document.getElementById('memory').textContent.includes('GiB')", 'the account page')
        old = t.context.cookies()
        t.press('로그아웃')
        t.page.wait_for_url('**' + LOGIN)
        t.context.add_cookies(old)
        s.fact('answer to the old cookie', t.page.evaluate("async () => (await fetch('/api/v1/host/session')).status"))
        s.expect(s.facts['answer to the old cookie'] == 401, 'the old cookie is refused')


@scene('account.developer')
def developer(t):
    t.start(signed_in=False)
    with t.step('account.developer') as s:
        t.sign_in()
        t.settle()
        s.fact('cards', t.page.locator('.domain-card').evaluate_all('cards => cards.map(c => c.dataset.domain)'))
        s.expect(len(s.facts['cards']) == 3, 'three solution cards')


@scene('account.join', 'account.password')
def joining(t):
    t.start(signed_in=False)
    first, second = 'Tour-first-12!', 'Tour-second-34!'
    email = f'joined{int(time.time())}@example.test'
    with t.step('account.join') as s:
        t.page.goto(t.origin + LOGIN)
        t.page.get_by_role('link', name='회원가입').click()
        type_in(t, name='김 시험', email=email, password='short1!', confirm='short1!')
        send(t)
        s.fact('a short password is stopped in the form', t.page.locator('input[name=password]:invalid').count())
        type_in(t, password=first, confirm=second)
        send(t)
        s.fact('different passwords', alert(t))
        type_in(t, name='김 시험', email=t.values['member']['email'], password=first, confirm=first)
        send(t)
        s.fact('used address', alert(t))
        s.picture('refused')
        type_in(t, name='김 시험', email=email, password=first, confirm=first)
        send(t)
        t.until("() => document.querySelector('h1').textContent.includes('가입 완료')", '가입 완료')
        s.picture()
        log_in(t, email, first)
        t.page.wait_for_url(re.compile(r'/(#.*)?$'))
        t.home_ready()
    with t.step('account.password') as s:
        t.page.goto(t.origin + '/account')
        t.press('로그아웃')
        t.page.get_by_role('link', name='비밀번호 찾기').click()
        type_in(t, email=email)
        send(t)
        code = t.see('output').inner_text()
        # The value in the development mailbox is a proof: the picture is taken after it has left the screen.
        t.page.get_by_role('link', name='로그인으로 이동').click()
        type_in(t, username=email, password=code)
        send(t)
        t.page.wait_for_url('**/account/password')
        s.picture()
        type_in(t, password=second, confirm=second)
        send(t)
        t.until("() => document.querySelector('h1').textContent.includes('설정 완료')", '설정 완료')
        log_in(t, email, first)
        s.fact('old password', alert(t))
        log_in(t, email, second)
        t.page.wait_for_url(re.compile(r'/(#.*)?$'))
        t.home_ready()


@scene('account.stats_consent')
def consent(t):
    with_it, member = {}, t.values['member']
    t.start(signed_in=False)
    with t.step('account.stats_consent') as s:
        for given in (False, True):
            t.start(signed_in=False)
            seen = []
            t.page.on('request', lambda request: request.method == 'POST' and '/api/v1/host/performance' in request.url and seen.append(1))
            t.page.goto(t.origin + LOGIN)
            box = t.see('#measure')
            box.set_checked(given)
            s.picture()
            type_in(t, username=member['email'], password=member['password'])
            send(t)
            t.page.wait_for_url(re.compile(r'/(#.*)?$'))
            t.home_ready()
            end = time.time() + (45 if given else 15)
            while time.time() < end and not seen:
                t.pause(1)
            with_it[given] = bool(seen)
        s.fact('sample sent without and with consent', [with_it[False], with_it[True]])
        s.expect(with_it == {False: False, True: True}, 'a sample is sent only after consent')


@scene('account.install')
def install(t):
    with t.step('account.install') as s:
        t.start(signed_in=False)
        t.page.goto(t.origin + LOGIN)
        t.settle()
        s.fact('desktop', t.lines('#install'))
        t.start(signed_in=False, phone=True, user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 '
                '(KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1')
        t.page.goto(t.origin + LOGIN)
        t.see('.install__add').click()
        t.see('.install__guide')
        s.fact('phone', t.lines('.install__add') + t.lines('.install__why'))
        steps = t.lines('.install__guide li')
        s.fact('guide', steps)
        s.expect(len(steps) >= 2, 'a guide with steps for the phone')
        t.page.locator('.install__guide').scroll_into_view_if_needed()
        t.pause(.6)


@scene('account.page', 'account.workspace_return', 'account.workspaces', 'account.monitor', 'account.monitor_csv')
def own_account(t):
    t.start(signed_in=False)
    member = t.values['member']
    log_in(t, member['email'], member['password'])
    t.page.wait_for_url(re.compile(r'/(#.*)?$'))
    t.home_ready()
    home = t.page
    with t.step('account.workspaces') as s:
        # The aircraft performance test opens a private workspace without the globe.
        home.goto('about:blank')
        home.goto(t.origin + '/#/uam/design_analysis/vertiport')
        other = t.watch(t.context.new_page())
        other.goto(t.origin + '/#/uam/design_analysis/vertiport')
        for page in (home, other):
            page.wait_for_function("() => document.querySelector('.vs-plan .vs-fato')", timeout=90000)
        slots = [page.evaluate("async () => (await fetch('/api/health')).headers.get('x-aerodt-workspace')") for page in (home, other)]
        s.fact('each window has a workspace', [bool(slot) for slot in slots])
        s.expect(all(slots) and slots[0] != slots[1], 'two windows, two workspaces')
        other.close()
    account = t.page = t.watch(t.context.new_page())
    with t.step('account.page') as s:
        account.goto(t.origin + '/account')
        t.until("() => document.getElementById('memory').textContent.includes('GiB')", 'memory of the server')
        s.fact('name', t.text('#name'))
        s.fact('terms', t.lines('dt'))
        memory = numbers(t.text('#memory'))
        s.note('memory', t.text('#memory'))
        s.expect(memory and .05 < memory[0] < 60, 'a plausible use of memory')
        s.fact('windows of this sign-in', len(t.lines('#slots li')) > 0)
        s.expect(s.facts['windows of this sign-in'], 'the windows that were opened')
    with t.step('account.workspace_return') as s:
        before = len(t.lines('#slots li'))
        home.close()
        end = time.time() + 40
        while time.time() < end:
            t.page.locator('#slots button').last.click()
            t.until("() => document.getElementById('status').textContent.trim()", 'an answer to 반납')
            if '반납했습니다' in t.text('#status'):
                break
            t.pause(2)
        s.fact('answer', t.text('#status'))
        s.expect(len(t.lines('#slots li')) < before, 'the row is gone')
    with t.step('account.monitor') as s:
        master = t.values['master']
        t.press('로그아웃')
        log_in(t, master['email'], master['password'])
        t.page.wait_for_url('**/account/monitor*')
        t.page.locator('[data-tab=performance]').click()
        t.until("() => document.querySelectorAll('#sessions > *').length", 'rows of sessions')
        t.page.locator('#sessions > *').first.click()
        t.until("() => !document.getElementById('detail').hidden", 'the details of a session')
        s.expect(t.page.locator('#fpsChart *').count() > 0, 'a graph of the frames')
        s.note('sessions', len(t.lines('#sessions > *')))
        s.note('frames per second', t.text('#fps'))
        t.page.locator('#find').fill('no such device')
        t.until("() => !document.querySelector('#sessions button')", 'the search leaves nothing')
        t.page.locator('#find').fill('')
        t.until("() => document.querySelector('#sessions > *')", 'the list comes back')
    with t.step('account.monitor_csv') as s:
        t.until("() => !document.getElementById('export').disabled", '구간 CSV can be pressed')
        path = t.download(lambda: t.page.locator('#export').click())
        rows = path.read_text(encoding='utf-8-sig').splitlines()
        s.fact('columns', rows[0])
        s.expect(len(rows) > 1, 'rows in the file')


@scene('admin.overview', 'admin.members', 'admin.password', 'admin.check')
def administration(t):
    t.start(signed_in=False)
    master = t.values['master']
    log_in(t, master['email'], master['password'])
    t.page.wait_for_url('**/account/monitor*')
    with t.step('admin.overview') as s:
        t.page.locator('[data-tab=overview]').click()
        t.until("() => /\\d/.test(document.getElementById('active-value').textContent)", 'the number of sessions')
        s.fact('headings', t.lines('#overview h2'))
        values = [t.text('#' + name) for name in ('active-value', 'login-count', 'cpu-value', 'ram-value', 'storage-pct')]
        s.note('values', values)
        s.expect(all(numbers(v) for v in values), 'every number is there')
        s.expect(t.page.locator('#login-plot *').count() > 3, 'bars of the sign-ins')
    with t.step('admin.check') as s:
        t.page.locator('#check-db').click()
        t.until("() => document.getElementById('db-result').textContent.trim() && !document.getElementById('check-db').disabled", 'the result of the check')
        s.fact('result', re.sub(r'\d+', '#', t.text('#db-result')))
    with t.step('admin.members') as s:
        t.page.locator('[data-tab=members]').click()
        t.until("() => document.querySelectorAll('#member-list .member-row').length > 1", 'the list of members')
        email = f'added{int(time.time())}@example.test'
        t.page.get_by_role('link', name='계정 추가').click()
        type_in(t, name='추가 회원', email=email, password='Tour-added-12!', confirm='Tour-added-12!')
        send(t)
        t.until("() => document.querySelector('h1').textContent.includes('가입 완료')", '가입 완료')
        t.page.goto(t.origin + '/account/monitor#members')
        t.page.locator('[data-tab=members]').click()
        remove = t.page.get_by_role('button', name=f'{email} 삭제')
        remove.click()
        t.page.locator('#admin-current').fill('not the password 1!')
        t.page.locator('#confirm-action').click()
        t.until("() => document.getElementById('action-error').textContent.trim()", 'the refusal of a wrong password')
        s.fact('refusal', t.text('#action-error'))
        s.picture('refused')
        t.page.locator('#admin-current').fill(master['password'])
        t.page.locator('#confirm-action').click()
        remove.wait_for(state='detached')
        s.fact('columns', t.lines('.member-head span'))
    with t.step('admin.password') as s:
        t.page.locator('#change-password').click()
        t.page.locator('#admin-current').fill(master['password'])
        changed = master['password'] + 'x'
        t.page.locator('#new-password').fill(changed)
        t.page.locator('#repeat-password').fill(changed)
        s.picture()
        t.page.locator('#confirm-action').click()
        t.until("() => location.pathname.endsWith('/login') || !document.getElementById('admin-dialog').open", 'the change is taken')
        master['password'], old = changed, master['password']
        t.start(signed_in=False)
        log_in(t, master['email'], old)
        s.fact('old password', alert(t))
        log_in(t, master['email'], changed)
        t.page.wait_for_url('**/account/monitor*')


@scene('account.server_notice', 'account.maintenance', last=True)
def server_leaves(t):
    """Last of all scenes: the server is told to restart and stays away for a while."""
    t.start()
    with t.step('account.server_notice') as s:
        t.server.ask_restart()
        t.see('.server-notice', 30)
        s.fact('title', t.text('.server-notice strong'))
        s.expect(numbers(t.text('.server-notice b')), 'the remaining seconds')
        s.picture()
        t.server.wait_gone()
    with t.step('account.maintenance') as s:
        with t.server.maintenance():
            t.page.goto(t.origin + '/', wait_until='domcontentloaded')
            s.fact('words', [re.sub(r'\d+', '#', line) for line in t.texts()])
            s.expect(len(s.facts['words']) >= 2, 'a notice in words')
            s.picture()
        t.server.start()
        # The page returns to the program by itself.
        t.until("() => location.pathname.startsWith('/account/login') || document.getElementById('home')", 'the page comes back by itself', 60)
