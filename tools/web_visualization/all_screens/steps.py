"""What an area file is made of: scenes, and the steps inside them.

A scene starts at an address and walks on like a user; each step proves one function of the list:

    @scene('home.ring', 'home.aam_tasks')
    def home(t):
        t.open('#/home')
        with t.step('home.ring') as s:
            ...clicks...
            s.fact('cards', names)            the same in both programs, otherwise the report shows it
            s.note('fps', 28)                 written down, not compared (depends on the moment)
            s.expect(len(names) == 3, 'three cards')

A step that raises or whose expectation fails counts as not working; the walk goes on with the next one.
"""
import contextlib
from contextlib import contextmanager
import json
import math
import os
import re
import time
import traceback
from urllib.parse import urlsplit

from playwright.sync_api import Error as PlaywrightError

import answers
from wording import as_now, either

SCENES = {}


# The first picture of the program gives up after a while and offers 다시 시도 when the computer has much to do. A user presses
# it; so does this, twice at most, and the step gets the remark `second attempts`.
# Another connection to the same browser can answer a question of the page with no before the tour does: answered in the page.
# Some windows live in a shadow root, which document.querySelector does not look into: tourAll and tourOne do.
PATIENT = """window.tourAll = (what, root = document) => {const found = [...root.querySelectorAll(what)];
  for (const node of root.querySelectorAll('*')) if (node.shadowRoot) found.push(...window.tourAll(what, node.shadowRoot)); return found};
window.tourOne = what => document.querySelector(what) ?? window.tourAll(what)[0] ?? null;
document.addEventListener('click', event => {const n = event.composedPath()[0]?.closest?.('button, summary, a, label, [role=tab], [role=switch], [role=option], input, select') ?? event.target?.closest?.('button');
  if (n) console.debug('tour: pressed ' + (n.getAttribute('aria-label') || n.textContent || n.title || n.id || n.name || '').trim().replace(/\\s+/g, ' ').slice(0, 60))}, true);
window.confirm = text => {console.info('tour: question ' + text); return true};
if (window === top) {const left = () => Number(sessionStorage.getItem('tour-left') ?? 6); setInterval(() => {
  const button = ['retry', 'operations-loading-retry'].map(id => document.getElementById(id)).concat([...document.querySelectorAll('#home button')].filter(n => n.textContent.trim() === '다시 시도')).find(n => n?.checkVisibility());
  if (left() > 0 && button?.checkVisibility()) {sessionStorage.setItem('tour-left', left() - 1); console.warn('tour: second attempt after: ' + (button.closest('#loading, #operations-loading, #home')?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 120)); button.click()}
}, 1500)}"""


def scene(*ids, area=None, **options):
    """`phone=True`: 390x844 with touch. `fresh=False`: keep the browser context (sign-in, storage) of the scene before."""
    def add(walk):
        SCENES.setdefault(area or walk.__module__.rsplit('.', 1)[-1], []).append((ids, walk, options))
        return walk
    return add


# Every wait may take so many times longer than on a quiet computer before the tour gives up. A sign that comes ends the
# wait at once, so this costs time only where something does not come.
SLOW = float(os.environ.get('AERODT_TOUR_SLOW', '2.5'))
# Width and height of the window of every scene that asks for no other one: AERODT_TOUR_SIZE=1280x720 is a small laptop.
SIZE = tuple(int(part) for part in os.environ.get('AERODT_TOUR_SIZE', '1440x900').split('x'))


class Enough(Exception):
    """The step ends here, without a fault: `cannot` has said why."""


class Refused(Exception):
    """The program offers a file and its server does not give it."""


class NotShown(AssertionError):
    pass


# Sentences of the program that mean something went wrong, wherever they stand on the screen.
TROUBLE = re.compile(r'(오류|실패|불러오지 못|못했습니다|할 수 없습니다|연결이 끊|Error|error|undefined|NaN|\[object )')

VISIBLE_TEXT = """() => {
  const out = [], top = [...document.querySelectorAll('dialog[open]')].filter(d => d.matches(':modal')).pop() ?? document.body;
  const read = root => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const text = walk.currentNode.data.trim(), box = walk.currentNode.parentElement;
      if (!text || !box || ['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(box.tagName)) continue;
      if (!box.checkVisibility({visibilityProperty: true, opacityProperty: true})) continue;
      const r = box.getBoundingClientRect();
      if (r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth) out.push(text);
    }
    for (const node of root.querySelectorAll('*')) if (node.shadowRoot) read(node.shadowRoot);
  };
  if (top) read(top);  // no body while a page is being loaded
  return out;
}"""

# Everything a user could read or press: buttons with their state, fields with their value, and the drawings as one sum of their points.
CONTROLS = """() => {
  const out = [], tidy = text => (text ?? '').trim().replace(/\\s+/g, ' ').slice(0, 60);
  const sum = text => {let a = 5381, b = 52711; for (let i = 0; i < text.length; i++) {a = (a * 33 ^ text.charCodeAt(i)) >>> 0; b = (b * 31 + text.charCodeAt(i)) >>> 0} return a.toString(36) + b.toString(36)};
  const seen = n => {if (!n.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false; const r = n.getBoundingClientRect();
    return r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth};
  const top = [...document.querySelectorAll('dialog[open]')].filter(d => d.matches(':modal')).pop() ?? document.body;
  const read = root => {
    for (const n of root.querySelectorAll('*')) {
      if (n.shadowRoot) read(n.shadowRoot);
      const field = ['INPUT', 'SELECT', 'TEXTAREA'].includes(n.tagName);
      if (!field && !n.matches('button, summary, a[href], [role=tab], [role=switch], [role=option], [role=radio], svg') || !seen(n)) continue;
      const name = tidy(n.getAttribute('aria-label') || n.labels?.[0]?.textContent || (field ? n.name || n.id : n.textContent) || n.title);
      if (n.tagName === 'svg') {
        const box = n.getBoundingClientRect(), marks = [...n.querySelectorAll('path, polyline, polygon, line, rect, circle')];
        if (box.width > 90 && box.height > 60 && marks.length > 2) out.push(`[drawing] ${tidy(n.getAttribute('aria-label') || n.getAttribute('class'))} ${marks.length} ` +
          sum(marks.map(m => ['d', 'points', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r'].map(a => m.getAttribute(a) ?? '').join(' ')).join('|')));
        continue;
      }
      const state = [n.disabled && 'off', ['aria-pressed', 'aria-checked', 'aria-selected', 'aria-expanded'].filter(a => n.getAttribute(a) === 'true').map(a => a.slice(5)).join(' '),
        n.tagName === 'INPUT' && ['checkbox', 'radio'].includes(n.type) && n.checked && 'checked'].filter(Boolean).join(', ');
      const value = field && !['checkbox', 'radio', 'password', 'file'].includes(n.type) ? ' = ' + tidy(n.tagName === 'SELECT' ? n.selectedOptions[0]?.textContent : n.value) : '';
      if (name || value) out.push(`[${field ? 'field' : 'button'}] ${name}${value}${state ? ` (${state})` : ''}`);
    }
  };
  if (top) read(top);  // no body while a page is being loaded
  return out;
}"""

BUSY = """() => (window.tourAll ?? (what => [...document.querySelectorAll(what)]))('[aria-busy="true"],[data-loading="true"],progress')
  .filter(e => e.checkVisibility({visibilityProperty: true, opacityProperty: true}) && e.getBoundingClientRect().width).length"""


class Step:
    def __init__(self, tour, name):
        self.tour, self.name = tour, name
        self.facts, self.notes, self.failed, self.pictures = {}, {}, [], []
        self.about, self.more = '', ()  # more: lines beside those that stand on the screen at the end

    def fact(self, name, value):
        self.facts[name] = value
        return value

    def note(self, name, value):
        self.notes[name] = value
        return value

    def expect(self, condition, what):
        if not condition:
            self.failed.append(what)
        return bool(condition)

    def picture(self, tag=''):
        self.tour.picture(self, tag)

    def cannot(self, why):
        """This computer or these rules do not allow the rest of the step."""
        self.about = why


def numbers(text):
    """The numbers of a text, thousands separators taken away."""
    return [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?', re.sub(r'(?<=\d),(?=\d{3})', '', str(text)))]


def finite(values):
    return all(isinstance(v, (int, float)) and math.isfinite(v) for v in values)


# A day stands on the map, whatever window or view hides its bar.
OPEN_DAY = "() => document.getElementById('scenario-mini-close') && /\\d\\d:\\d\\d/.test(document.getElementById('scenario-mini-clock')?.textContent ?? '')"


class Tour:
    """One browser page walking through one program."""

    def __init__(self, browser, origin, values, folder, log, cache, ticket=None):
        self.browser, self.origin, self.values, self.folder, self.log, self.cache = browser, origin, values, folder, log, cache
        self.ticket = {} if ticket is None else ticket
        self.results, self.context, self.page, self.current = {}, None, None, None
        self.scene, self.pressed = None, set()
        self.before = {'page_errors': [], 'console_errors': [], 'requests': []}

    # ---- the browser

    def start(self, phone=False, width=SIZE[0], height=SIZE[1], signed_in=True, clean=True, **options):
        if self.context and not clean:
            self.name_scene()
            return self.page
        self.stop()
        options.setdefault('locale', 'ko-KR')
        options.setdefault('timezone_id', 'Asia/Seoul')
        options.setdefault('color_scheme', 'light')
        if phone:
            options.update(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
        else:
            options.update(viewport={'width': width, 'height': height}, device_scale_factor=1)
        self.context = self.browser.new_context(accept_downloads=True, **options)
        self.context.add_init_script(PATIENT)
        self.cache.serve(self.context)
        self.name_scene()
        self.page = self.watch(self.context.new_page())
        if signed_in:
            self.sign_in()
        return self.page

    def name_scene(self):
        """The server writes its answers down under this name (answers.py)."""
        if self.scene:
            self.context.add_cookies([{'name': answers.COOKIE, 'value': self.scene, 'url': self.origin}])

    def watch(self, page):
        page.set_default_timeout(12000 * SLOW)
        page.set_default_navigation_timeout(60000 * SLOW)
        page.on('pageerror', lambda error: self.wrote('page_errors', str(error).split('\n')[0][:300]))
        page.on('console', lambda message: message.type == 'error' and self.wrote('console_errors', clean(message.text)))
        page.on('console', lambda message: message.text.startswith('tour: second') and self.wrote('second attempts', message.text[28:]))
        page.on('response', lambda reply: reply.status >= 400 and self.wrote(
            'requests', f'{reply.status} {reply.request.method} {address(reply.url)}'))
        page.on('requestfailed', lambda request: self.failed_request(request))
        page.on('console', lambda message: message.text.startswith('tour: question') and self.wrote('dialogs', message.text[15:215]))
        page.on('console', lambda message: message.text.startswith('tour: pressed') and self.pressed.add(message.text[14:]))
        page.on('dialog', lambda dialog: (self.wrote('dialogs', dialog.message[:200]), dialog.accept()))
        return page

    def failed_request(self, request):
        why = str(request.failure or '')
        # A page that leaves, or a map that has turned away, ends its requests itself.
        if 'ERR_ABORTED' not in why:
            self.wrote('requests', f'{why.removeprefix("net::")} {request.method} {address(request.url)}')

    def wrote(self, kind, text):
        if '/api/visualization/vworld/' in text:  # map pictures of a provider: there today, gone tomorrow
            kind = 'map_pictures'
        place = self.current.trouble if self.current else self.before
        entries = place.setdefault(kind, [])
        if text not in entries and len(entries) < 25:
            entries.append(text)

    def end_open_day(self):
        """A day that a scene leaves open would refuse the days and flights of the next one: ended with its own buttons."""
        if self.page and not self.page.is_closed() and self.page.evaluate(OPEN_DAY):
            self.page.evaluate("document.getElementById('scenario-mini-close').click()")
            self.page.wait_for_timeout(700)
            self.page.evaluate("document.getElementById('scenario-end-confirm')?.click()")
            self.until(f'() => !({OPEN_DAY})()', 'the day is ended', 30)

    @contextlib.contextmanager
    def second_visitor(self):
        """Somebody else on the same server, with a browser window and a sign-in of their own, until the block ends."""
        other = Tour(self.browser, self.origin, self.values, self.folder / 'second', self.log, self.cache)
        other.scene = self.scene and self.scene + '.second'
        try:
            other.start()
            yield other
        finally:
            other.stop()

    def stop(self):
        if self.context:
            with contextlib.suppress(Exception):
                self.end_open_day()
            try:
                self.context.close()
            except Exception:
                pass
        self.context = self.page = None

    def sign_in(self):
        """As the developer. The program keeps eight sign-ins of one user and ends the oldest at the ninth, which would throw out
        a walker beside this one: so each walker signs in once and takes its ticket along."""
        ticket = self.ticket.get('cookies')
        if ticket:
            self.context.add_cookies(ticket)
            self.page.goto(self.origin + '/', wait_until='domcontentloaded')
            if '/account/login' not in self.page.url:
                self.home_ready()
                return
        self.page.goto(self.origin + '/account/login', wait_until='domcontentloaded')
        self.page.get_by_role('button', name='개발자 버전').or_(self.page.get_by_role('link', name='개발자 버전')).first.click()
        self.page.wait_for_url(re.compile(re.escape(self.origin) + r'/(#.*)?$'), timeout=60000 * SLOW)
        self.home_ready()
        self.ticket['cookies'] = [cookie for cookie in self.context.cookies() if cookie['name'] != answers.COOKIE]

    def home_ready(self):
        for _ in range(6):  # a server that has just started can answer later than the page waits: then it offers 다시 시도
            self.until("() => document.getElementById('home')?.open && (document.querySelectorAll('.home-card').length || "
                       "/목록 수신 실패/.test(document.getElementById('home').textContent))", 'the home', 180)
            if self.page.locator('.home-card').count():
                return
            self.log('  the home needed 다시 시도: ' + self.page.locator('#home').inner_text().replace('\n', ' ')[:120])
            self.button('다시 시도').click()
            self.pause(2)
        raise NotShown('the home: the list of the solutions does not come')

    # ---- moving and waiting

    def open(self, address, ready=None, timeout=90):
        """An address of the program, loaded as if typed into the address bar."""
        self.page.goto('about:blank')
        self.page.goto(self.origin + '/' + address, wait_until='domcontentloaded')
        if ready:
            self.see(ready, timeout)

    def see(self, selector, timeout=30, state='visible'):
        found = self.page.locator(selector).first
        found.wait_for(state=state, timeout=timeout * SLOW * 1000)
        return found

    def until(self, code, what, timeout=30, argument=None):
        """`code` is a JavaScript function that becomes true; the sentence `what` says what was waited for."""
        timeout *= SLOW if timeout <= 60 else min(SLOW, 1.5)
        code = code.replace('document.querySelectorAll(', 'tourAll(').replace('document.querySelector(', 'tourOne(')
        # Asked again and again from here: a page that loads itself a second time in between ends no wait this way.
        end, problem = time.time() + timeout, None
        while True:
            try:
                answer = self.page.evaluate(code, argument)
                if answer:
                    return answer
                problem = None
            except PlaywrightError as error:
                if self.page.is_closed() or 'onnection closed' in str(error):
                    raise
                problem = error  # the page is being loaded, or what is asked for is not there yet
            if time.time() > end:
                break
            self.page.wait_for_timeout(200)
        if problem:
            raise problem
        raise NotShown(f'not within {timeout:.0f} s: {what}')

    def settle(self, timeout=20):
        """Nothing on the screen says that it is still loading, and the text stands still for half a second."""
        end, last = time.time() + timeout, None
        while time.time() < end:
            now = (self.page.evaluate(BUSY), len(self.texts()))
            if now[0] == 0 and now == last:
                return True
            last = now
            self.page.wait_for_timeout(500)
        return False

    def pause(self, seconds):
        """Only where the thing to look at is time itself: an aircraft that flies, a clock that runs."""
        self.page.wait_for_timeout(int(seconds * 1000))

    def button(self, name, exact=True, inside=None):
        return (inside or self.page).get_by_role('button', name=either(name) if exact else name, exact=exact).filter(visible=True).first

    def press(self, name, exact=True, inside=None):
        self.button(name, exact, inside).click()

    def texts(self):
        return self.page.evaluate(VISIBLE_TEXT)

    def text(self, selector):
        return re.sub(r'[ \t]+', ' ', self.page.locator(selector).first.evaluate('n => n.innerText ?? n.textContent')).strip()

    def lines(self, selector):
        return [re.sub(r'\s+', ' ', item or '').strip() for item in self.page.locator(selector).filter(visible=True).all_inner_texts()]

    def tiles(self, inside=''):
        """The figures a studio shows on its tiles: {label: value}."""
        return self.page.evaluate("""root => Object.fromEntries([...document.querySelectorAll(root + ' .vs-tile')].filter(e => e.checkVisibility())
            .map(e => [e.querySelector('.vs-tile__label').textContent.trim(), e.querySelector('.vs-tile__value').textContent.trim()]))""", inside)

    def fill(self, label, value, exact=True):
        """Type a value into a field, and leave the field so that the page takes it."""
        field = self.page.get_by_label(label, exact=exact).filter(visible=True).first
        field.fill(str(value))
        field.press('Tab')
        return field

    def answer_to(self, act, part, timeout=90):
        """Do something that asks the server, and return its answer (JSON)."""
        with self.page.expect_response(lambda reply: part in reply.url, timeout=timeout * SLOW * 1000) as waiting:
            act()
        reply = waiting.value
        if reply.status >= 400:
            raise NotShown(f'the server answered {reply.status} to {part}')
        return reply.json()

    def drag(self, start, end, steps=10, button='left'):
        self.page.mouse.move(*start)
        self.page.mouse.down(button=button)
        self.page.mouse.move(*end, steps=steps)
        self.page.mouse.up(button=button)

    def middle(self, selector):
        box = self.page.locator(selector).first.bounding_box()
        return box['x'] + box['width'] / 2, box['y'] + box['height'] / 2

    def has_text(self, words):
        return any(words in item or words in as_now(item) for item in self.texts())

    def files(self, links):
        """What the server says to the links of these files, asked with the cookies of the page: [words, status, kind, first words]."""
        found = []
        for link in self.page.locator(links).filter(visible=True).all():
            reply = self.context.request.get(link.evaluate('n => n.href'))
            found.append([re.sub(r'\s+', ' ', link.inner_text()).strip(), reply.status, reply.headers.get('content-type', '').split(';')[0],
                          reply.body()[:60].decode('utf-8', 'replace') if reply.status != 404 else ''])
        return found

    def download(self, act, timeout=60):
        with self.page.expect_download(timeout=timeout * 1000) as waiting:
            act()
        item = waiting.value
        path = self.folder / 'files' / item.suggested_filename
        path.parent.mkdir(parents=True, exist_ok=True)
        broken = item.failure()
        if broken and item.url.startswith('http'):  # the shared browser now and then breaks off a file of the server: the same address again
            self.log(f'    {item.suggested_filename}: {broken}, asked again', quiet=True)
            reply = self.context.request.get(item.url, timeout=timeout * 1000)
            if reply.status == 404:
                raise Refused(item.suggested_filename)
            if not reply.ok:
                raise NotShown(f'the server answered {reply.status} to the file {item.suggested_filename}')
            path.write_bytes(reply.body())
        else:
            item.save_as(path)
        return path

    def shot(self, selector):
        """The picture of one element. An element that moves all the time is never still enough for its own screenshot."""
        found = self.page.locator(selector).first
        found.wait_for(timeout=12000 * SLOW)
        box = found.bounding_box()
        view = self.page.viewport_size
        if not box or box['x'] < 0 or box['y'] < 0 or box['x'] + box['width'] > view['width'] or box['y'] + box['height'] > view['height']:
            return found.screenshot()
        return self.page.screenshot(clip=box)

    def drawn(self, selector='canvas'):
        """How many different colours a canvas or an area of the screen shows: 1 or 2 means that nothing is drawn."""
        from io import BytesIO
        from PIL import Image
        picture = Image.open(BytesIO(self.shot(selector))).convert('RGB').resize((160, 100))
        return len({(r >> 4, g >> 4, b >> 4) for r, g, b in picture.getdata()})

    # ---- steps

    @contextmanager
    def step(self, name):
        s = Step(self, name)
        s.trouble, s.screen = {}, []
        self.current, began = s, time.time()
        problem = None
        try:
            yield s
        except Enough:
            pass
        except Refused as error:
            s.fact('file', f'the server refuses {error}')
            s.cannot('the button is offered and the server of this computer refuses the file (platform/server/simulation_host/desktop.py keeps the files it makes itself back)')
        except Exception as error:
            problem = str(error).split('Call log')[0].strip()[:600] or type(error).__name__
            s.failed.append(f'{type(error).__name__}: {problem}' if not isinstance(error, NotShown) else problem)
            self.log(''.join(traceback.format_exception(error))[-1500:], quiet=True)
        seconds = time.time() - began
        self.finish(s, seconds)
        if s.failed:
            self.log('    on the screen: ' + self.offered(), quiet=True)
        self.current = None

    def offered(self):
        """What could have been pressed: helps to correct a step that did not find its button."""
        try:
            return ' | '.join(self.page.evaluate("""() => [...document.querySelectorAll('button, summary, select, input, a[href], [role=tab], [role=option]')]
                .filter(n => {if (!n.checkVisibility({visibilityProperty: true})) return false; const r = n.getBoundingClientRect(),
                    top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return top && (n.contains(top) || top.contains(n))}).slice(0, 140).map(n => (n.id ? '#' + n.id + ' ' : '.' + (n.className?.split?.(' ').pop() ?? '') + ' ')
                + (n.getAttribute('aria-label') || (n.tagName === 'SELECT' ? n.selectedOptions[0]?.textContent : n.textContent) || n.type || '').trim().replace(/\\s+/g, ' ').slice(0, 32)
                + (n.disabled ? ' (off)' : ''))"""))
        except Exception as error:
            return str(error).split('\n')[0]

    def finish(self, s, seconds):
        try:
            shown = self.texts()
            s.screen = sorted({clean(re.sub(r'\s+', ' ', x))[:160] for x in shown} | set(self.page.evaluate(CONTROLS)) | set(s.more))
            troubles = [text[:160] for text in shown if TROUBLE.search(text)]
            if troubles:
                s.trouble['messages'] = troubles[:10]
            if not s.pictures or s.failed:
                self.picture(s)
        except Exception as error:
            s.trouble['picture'] = str(error).split('\n')[0][:200]
        before = self.results.get(s.name)
        result = {'works': not s.failed, 'failed': s.failed, 'facts': s.facts, 'notes': s.notes, 'seconds': round(seconds, 1),
                  'pictures': s.pictures, 'screen': s.screen, **({'cannot': s.about} if s.about else {}), **s.trouble}
        result = merged(before, result)
        self.results[s.name] = json.loads(answers.timeless(json.dumps(result, ensure_ascii=False, default=str)))
        self.log(f'  {"ok  " if result["works"] else "FAIL"} {s.name} {result["seconds"]} s {"; ".join(s.failed)[:200]}')

    def picture(self, s, tag=''):
        name = s.name + (f'-{tag}' if tag else '') + ('-phone' if self.page.viewport_size['width'] < 500 else '')
        path = self.folder / f'{name}.jpg'
        path.parent.mkdir(parents=True, exist_ok=True)
        self.page.screenshot(path=str(path), type='jpeg', quality=72, timeout=60000)
        if name not in s.pictures:
            s.pictures.append(name)


def merged(before, result):
    """One function shown in two scenes, for example on a phone too."""
    if not before:
        return result
    both = {**before, **result, 'works': before['works'] and result['works'], 'seconds': round(before['seconds'] + result['seconds'], 1)}
    for key, value in result.items():
        if isinstance(value, dict):
            both[key] = {**before.get(key, {}), **value}
        elif isinstance(value, list):
            both[key] = before.get(key, []) + [x for x in value if x not in before.get(key, [])]
    return both


def address(url):
    """Without the query: it can hold a key."""
    parts = urlsplit(url)
    host = '' if parts.hostname in ('127.0.0.1', 'localhost') else parts.hostname or ''
    return host + re.sub(r'/[0-9a-f-]{16,}', '/{id}', parts.path)[:140]


def clean(text):
    return re.sub(r'https?://[^\s"\'<>)]+', lambda found: address(found.group(0)), text)[:300]
