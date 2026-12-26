"""Research rows of AAM: landing pictures, a connected device, the monitor of an aircraft, another server, the sensors."""
import json
import math
import socket
import threading
import time

from steps import scene

from areas.home import research_task, unlock_research

AREA = 'Research'
PORT = 13  # above the port of the tour's own server


class Device:
    """A small sender: attitude, acceleration and position as one JSON line, ten times a second."""

    def __init__(self, port):
        self.port, self.ends, self.sent = port, threading.Event(), 0
        self.thread = threading.Thread(target=self.run, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *problem):
        self.ends.set()
        self.thread.join(5)

    def run(self):
        while not self.ends.is_set():
            try:
                with socket.create_connection(('127.0.0.1', self.port), 2) as line:
                    while not self.ends.wait(.1):
                        self.sent += 1
                        now = int(time.time() * 1000)
                        angle = self.sent / 20
                        line.sendall(json.dumps({'version': 1, 'device_id': 'tour_sender', 'seq': self.sent, 'sent_at_unix_ms': now, 'attitude': {
                            'roll_deg': 15 * math.sin(angle), 'pitch_deg': 6 * math.cos(angle), 'yaw_deg': (self.sent * 2) % 360 - 180}}).encode() + b'\n')
            except OSError:
                self.ends.wait(.5)


@scene('landing.scene', 'landing.verification')
def landing(t):
    t.start()
    unlock_research(t)
    with t.step('landing.scene') as s:
        research_task(t, '#/uam/operations_twin/landing_assist')
        t.see('.la-root', 90)
        t.until("() => !document.querySelector('.cd-wait')?.checkVisibility() && document.querySelector('.la-root canvas')", 'the picture of the approach', 240)
        t.settle(60)
        s.fact('scenes', t.page.locator('.la-scenarios button').evaluate_all('nodes => nodes.map(n => n.textContent.trim().slice(0, 30))'))
        s.fact('models', t.page.locator('.la-model-select option').all_text_contents())
        t.page.locator('.la-play').first.click()
        t.pause(5)
        s.note('texts', t.lines('.cd-height, .cd-status__text'))
        s.expect(t.drawn('.la-cabin') > 10, 'the approach is drawn')
        s.picture('approach')
        t.page.locator('.la-tabs button').filter(has_text='AI').first.click() if t.page.locator('.la-tabs button').filter(has_text='AI').count() else None
        t.pause(1)
        rain = t.page.locator('.la-conditions label, .la-conditions button').filter(has_text='안개').first
        if rain.count():
            rain.click()
            t.pause(1)
            t.until("() => !document.querySelector('.cd-wait')?.checkVisibility()", 'the scene with fog', 240)
            s.picture('fog')
    with t.step('landing.verification') as s:
        t.page.locator('.la-tabs button').filter(has_text='검증').first.click()
        t.settle()
        s.fact('buttons', t.lines('.la-root button')[:16])
        t.button('검증 시작').click()
        t.until("() => /시나리오 검증 [1-9]\\d*\\/\\d+/.test(document.querySelector('.la-root').innerText)", 'the first scenario is judged', 240)
        s.note('state', [x for x in t.texts() if '시나리오 검증' in x])
        s.picture('running')
        stop = t.page.locator('.la-root button').filter(has_text='멈춤').filter(visible=True).first
        s.fact('can be stopped', stop.count() > 0)
        if stop.count():
            stop.click()
            t.pause(4)
            counted = [x for x in t.texts() if '시나리오 검증' in x]
            t.pause(12)
            s.expect(counted == [x for x in t.texts() if '시나리오 검증' in x], 'it stands still after the stop')


@scene('link.calibrate', 'link.monitor')
def device(t):
    t.start()
    unlock_research(t)
    device = t.server.port + PORT
    with Device(device):
        with t.step('link.calibrate') as s:
            research_task(t, '#/uam/flight_test_twin/link_test')
            t.see('.lts-root', 90)
            t.until("() => document.querySelector('.lts-asset')?.options?.length", 'the aircraft', 60)
            port = t.page.locator('.lts-root input[data-tt=port], .lts-field input').filter(visible=True)
            fields = port.evaluate_all("nodes => nodes.map(n => [n.dataset.tt, n.value])")
            s.note('fields', fields)
            for index, (name, value) in enumerate(fields):
                port.nth(index).fill(str(device) if value.isdigit() else '127.0.0.1')
                port.nth(index).press('Tab')
            t.page.locator('.lts-mode').click()
            t.page.locator('.lts-asset').select_option(index=1)
            t.pause(2)
            t.press('수신 시작')
            t.until("() => /수신 중/.test(document.querySelector('.lts-status')?.textContent ?? '')", 'the device is heard', 40)
            t.pause(3)
            s.fact('aircraft', t.page.locator('.lts-asset option').all_text_contents())

            t.press('현재 자세를 기준으로', exact=False)
            t.pause(4)
            s.expect(t.drawn('.lts-stage') > 8, 'the model moves with the device')
            if not t.page.locator('.lts-history').is_visible():
                t.page.locator('.adt-float-toggle[data-panel="history"]').click()
                t.pause(3)
            s.expect(t.drawn('.lts-history') > 2, 'the graph of the last minute')
        with t.step('link.monitor') as s:
            research_task(t, '#/uam/flight_test_twin/monitor')
            t.see('.vm-root', 90)
            t.until("() => !/불러오는/.test(document.querySelector('.vm-note')?.textContent ?? '')", 'the map', 120)
            t.pause(4)
            s.fact('views', t.lines('.vm-views button'))
            s.note('texts', t.lines('.vm-link, .vm-heard'))
            s.expect(t.has_text('수신'), 'what is received')
            s.expect(t.drawn('.vm-attitude') > 3, 'the horizon')
    research_task(t, '#/uam/flight_test_twin/link_test')


@scene('link.server')
def server(t):
    from areas.physical import Console
    t.start()
    with t.step('link.server') as s:
        with Console(t, 10) as console:
            console.start_fleet()
            unlock_research(t)
            research_task(t, '#/uam/operations_twin/twinning')
            t.see('.ot-root', 90)
            t.settle()
            s.picture('before')
            if not t.page.locator('.ot-host').filter(visible=True).count():  # the same button closes the window
                t.page.locator('.ot-link').click()
            t.see('.ot-host')
            t.page.locator('.ot-host').fill('127.0.0.1')
            t.page.locator('.ot-port').fill(str(console.port))
            t.page.locator('.ot-actions button').filter(has_text='연결').filter(visible=True).first.click()
            t.until("() => /받는 중|동기화됨|수신 중/.test(document.querySelector('.ot-link').textContent)", 'packets of the other server', 60)
            t.pause(6)
            s.note('state', t.lines('.ot-tile'))
            views = t.page.locator('.ot-views button')
            s.fact('views', t.lines('.ot-views button'))
            views.nth(views.count() - 1).click()
            t.pause(3)
            s.note('aircraft', t.page.locator('.ot-fleet tbody tr').count())
            s.expect(s.notes['aircraft'] > 0, 'aircraft of the other server')
            s.picture('fleet')
            if not t.page.locator('.ot-host').filter(visible=True).count():  # the same button closes the window
                t.page.locator('.ot-link').click()
            t.pause(1)
            t.page.locator('.ot-actions button').filter(has_text='연결 해제').filter(visible=True).first.click()
            t.pause(2)
            s.fact('after', t.has_text('연결 필요') or t.has_text('연결된 운용 시스템 없음'))
            s.expect(s.facts['after'], 'the connection ends')


@scene('link.alignment', 'link.calibration')
def sensors(t):
    t.start()
    for name in ('link.calibration', 'link.alignment'):
        with t.step(name) as s:
            s.cannot('no click leads there: the map of AAM does not offer the window Live Twinning (the same in both programs); the answers belong to the check of the addresses')
