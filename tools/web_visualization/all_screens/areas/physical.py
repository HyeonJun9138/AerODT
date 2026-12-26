"""Physical UAM server: the console that makes sensor data of flying aircraft, as a program of its own."""
import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.request

import answers
from steps import NotShown, scene

AREA = 'Physical UAM server'
PORT = 8  # above the port of the tour's own server


class Console:
    """The server `python main.py -m server.physical_uam`, on a port and with a workspace of the tour."""

    def __init__(self, tour, above=PORT):
        self.tour, self.port, self.process = tour, tour.server.port + above, None
        self.root, self.workspace = tour.server.root, tour.server.base.parent / f'physical_{above}'  # two areas can have one at the same time
        self.origin = f'http://127.0.0.1:{self.port}'

    def __enter__(self):
        if self.workspace.exists():
            shutil.rmtree(self.workspace)
        shutil.copytree(self.root / 'data/workspace/simulation', self.workspace / 'simulation')
        environment = {**os.environ, 'PYTHONPATH': os.pathsep.join((str(self.root / 'platform'), str(self.root))),
                       'PYTHONDONTWRITEBYTECODE': '1', 'AERODT_CELESTRAK': 'off', 'TOUR_PLANTS': json.dumps(list(getattr(self.tour.server, 'plants', ())))}
        log = open(self.workspace.parent / 'physical.log', 'ab')
        self.process = subprocess.Popen(
            [sys.executable, str(Path(answers.__file__).with_name('physical_host.py')), str(self.workspace / 'answers'), '--flight', str(self.root / 'configs/physical_uam/front_tiltrotor_research.json'),
             '--idle', '--host', '127.0.0.1', '--port', str(self.port), '--workspace', str(self.workspace), '--physics-workers', '2'],
            cwd=self.root, env=environment, stdout=log, stderr=subprocess.STDOUT, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        end = time.time() + 120
        while time.time() < end:
            with contextlib.suppress(OSError):
                if urllib.request.urlopen(self.origin, timeout=2).status == 200:
                    return self
            if self.process.poll() is not None:
                raise NotShown('the Physical server ended by itself, see physical.log')
            time.sleep(.3)
        self.__exit__()
        raise NotShown('the Physical server did not start')

    def __exit__(self, *problem):
        if self.process and self.process.poll() is None:
            with contextlib.suppress(OSError):
                answers.fetch(self.workspace / 'answers', self.tour.folder.parent / 'answers')
            subprocess.run(['taskkill', '/PID', str(self.process.pid), '/T', '/F'], capture_output=True) if os.name == 'nt' else self.process.kill()
            self.process.wait(20)

    def open(self):
        page = self.tour.page
        page.goto(self.origin, wait_until='domcontentloaded', timeout=150000)
        self.tour.until("() => document.querySelectorAll('#flight-list > *').length", 'the list of the flights', 60)
        self.tour.settle()

    def play(self, seconds=180):
        # The sentence of an earlier refusal stays on the page: it must not be taken for the answer to this click.
        self.tour.page.evaluate("() => document.querySelector('#feedback').classList.remove('error')")
        self.tour.page.locator('#play').click()
        self.tour.until("() => document.querySelector('#feedback.error') || /생성 중/.test(document.querySelector('#status').textContent)", 'the aircraft run', seconds)
        if self.tour.page.locator('#feedback.error').count():
            raise NotShown('the console says: ' + self.tour.text('#feedback'))

    def start_fleet(self):
        """The day of the example file, from its first take-off, flown through the console by a user."""
        first = self.tour.page
        page = self.tour.watch(self.tour.context.new_page())
        self.tour.page = page
        try:
            self.open()
            small_day(self.tour)
            page.locator('#execution-scope').select_option('fleet')
            page.locator('#time-mode').select_option('plan')
            page.locator('#terrain').select_option('flat')  # with its terrain the old console answers with the name of the second flight only
            self.play()
            self.tour.pause(5)
        finally:
            self.tour.page = first
            page.close()
            first.bring_to_front()


def small_day(t):
    """Three flights of the example, brought in as a file as a user does: the whole example asks for more stands
    than one of its vertiports has, and the console refuses to fly it."""
    lines = (t.server.root / 'data/workspace/simulation/examples/fpl_all.csv').read_text(encoding='utf-8-sig').splitlines()
    # Each from and to a place of its own: two flights that share a FATO end in a refusal that names a flight and no reason.
    head, chosen, places = lines[0].split(','), [], set()
    for line in lines[1:]:
        row = dict(zip(head, line.split(',')))
        ends = {row['origin_vertiport_id'], row['destination_vertiport_id']}
        if not ends & places and len(chosen) < 3:
            chosen.append(line)
            places |= ends
    path = t.server.base.parent / 'tour_flights.csv'
    path.write_text('\n'.join([lines[0], *chosen]) + '\n', encoding='utf-8-sig')
    t.page.locator('#plan-file').set_input_files(str(path))
    t.until("() => /tour_flights/.test(document.querySelector('#plan-source').selectedOptions[0]?.textContent) && document.querySelectorAll('#flight-list .flight-row').length === 3", 'the file in the list', 60)
    t.pause(1)
    t.settle()


def choose_table(t):
    source = t.page.locator('#plan-source')
    names = source.locator('option').all_text_contents()
    table = next((i for i, name in enumerate(names) if 'csv' in name.lower() or '프로젝트' in name), 0)
    source.select_option(index=table)
    t.pause(2)
    t.settle()
    return names


@scene('physical.plan', 'physical.environment', 'physical.run', 'physical.operations', 'physical.sensors')
def console(t):
    t.start(signed_in=False)
    with Console(t) as server:
        with t.step('physical.plan') as s:
            server.open()
            s.fact('plans', choose_table(t))
            s.note('flights', t.text('#flight-count'))
            t.page.locator('#terrain').select_option('flat')  # the page says so itself: there is no height field here
            t.page.locator('#execution-scope').select_option('fleet')
            t.page.locator('#flight-list .flight-row').first.click()
            t.pause(2)  # the choice of a flight throws a running preview away
            t.page.locator('#preview').click()
            t.until("() => document.querySelector('#map-route')?.children.length || document.querySelector('#feedback.error')", 'the route on the map', 120)
            s.fact('sentence', t.text('#feedback'))
            t.settle()
            s.fact('route', t.text('#preview-route'))
            t.page.locator('#execution-scope').select_option('single')
            t.page.locator('#flight-list .flight-row').first.click()
            t.pause(2)
            t.page.locator('#preview').click()
            t.pause(1)
            t.until("() => document.querySelector('#profile')?.children.length || document.querySelector('#feedback.error')", 'the height profile', 60)
            t.settle()
            s.fact('one flight', t.text('#feedback'))
            if t.page.locator('#feedback.error').count():
                # The old program refuses the preview of every table with more than one aircraft (KeyError in
                # rotation_parking.py) and shows the number of a flight only. The solved flight of the list does open.
                t.page.locator('#plan-source').select_option(index=next(i for i, name in enumerate(s.facts['plans']) if 'json' in name))
                t.pause(2)
                t.settle()
                t.page.locator('#flight-list .flight-row').first.click()
                t.pause(1)
                t.page.locator('#preview').click()
                t.pause(1)
                t.until("() => document.querySelector('#profile')?.children.length > 3", 'the height profile', 60)
            s.fact('phases', t.lines('#phase-strip > *'))
            s.expect(t.drawn('#profile') > 3, 'the height profile')
            small_day(t)
            t.page.locator('#execution-scope').select_option('fleet')
        with t.step('physical.environment') as s:
            t.page.locator('#terrain').select_option('flat')
            t.pause(1)
            s.fact('height field', t.page.locator('#flat-row').is_visible())
            t.page.locator('#port-select').select_option(index=1)
            t.pause(.5)
            t.page.locator('#port-height').fill('12')
            t.page.locator('#edit-port').click()
            t.pause(1)
            t.page.locator('#port-select').select_option(index=0)
            t.page.locator('#port-select').select_option(index=1)
            s.fact('draft', [t.text('#dirty'), t.page.locator('#port-height').input_value()])
            path = t.download(lambda: t.page.locator('#export-env').click())
            s.fact('file', path.suffix)
            t.page.locator('#restore-env').click()
            t.pause(1)
            t.page.locator('#port-select').select_option(index=0)
            t.page.locator('#port-select').select_option(index=1)
            s.fact('restored', [t.text('#dirty'), t.page.locator('#port-height').input_value()])
            t.page.locator('#environment-file').set_input_files(str(path))
            t.pause(2)
            s.fact('imported', t.text('#dirty'))
            t.page.locator('#restore-env').click()
            t.pause(1)
            s.expect(s.facts['draft'] != s.facts['restored'], 'the change is a draft until Play')
        with t.step('physical.run') as s:
            t.page.locator('#time-mode').select_option('plan')
            server.play()
            t.pause(5)
            s.note('state', [t.text('#aircraft'), t.text('#phase'), t.text('#plan-clock')])
            before = t.text('#plan-clock')
            t.pause(3)
            s.expect(t.text('#plan-clock') != before, 'the clock runs')
            t.page.locator('#pause').click()
            t.pause(2)
            held = t.text('#plan-clock')
            t.pause(2)
            s.expect(t.text('#plan-clock') == held, 'the pause holds')
            t.page.locator('#resume').click()
            t.pause(1)
        with t.step('physical.operations') as s:
            t.page.locator('nav button[data-tab="fleet-view"]').click()
            t.until("() => document.querySelectorAll('#fleet-aircraft tr').length", 'the aircraft in the table', 60)
            s.note('aircraft', t.page.locator('#fleet-aircraft tr').count())
            s.fact('vertiports', t.page.locator('#fleet-ports > *').count())
            t.page.locator('#fleet-search').fill('zzzz')
            t.pause(1)
            s.fact('search without a hit', t.page.locator('#fleet-aircraft tr').filter(visible=True).count() <= 1)
            t.page.locator('#fleet-search').fill('')
            t.pause(1)
            s.expect(s.facts['vertiports'] > 2, 'the vertiports')
        with t.step('physical.sensors') as s:
            t.page.locator('nav button[data-tab="telemetry"]').click()
            t.until("() => document.querySelectorAll('#sensors tr').length >= 4 && document.querySelector('#packet').textContent.includes('{')", 'the packets', 60)
            s.fact('sensors', [re.match(r'[a-z]*', x)[0] for x in t.lines('#sensors tr')])
            packet = t.page.locator('#packet').text_content()
            s.fact('fields of a packet', sorted(json.loads(packet)))
            t.page.locator('#gnss-test').click()
            t.pause(4)
            s.note('after the loss', t.lines('#sensors tr'))
            s.picture('loss')
            t.page.locator('#sensor-profile').select_option('known_bias_v1')
            t.page.locator('#apply-sensor-profile').click()
            t.pause(2)
            s.note('profile', t.text('#sensor-profile-note'))
            t.page.locator('nav button[data-tab="operations"]').click()
            t.page.locator('#stop').click()
            t.pause(2)
