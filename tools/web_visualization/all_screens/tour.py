"""Go through every screen function of AerODT with a real browser, in the old program and in the new one, and compare.

    python tools/web_visualization/all_screens/tour.py                     the new program, every area, compared with the kept old one
    python ... tour.py --program both                                      both programs now, with pictures of both in the contact sheets
    python ... tour.py --area home map                                     some areas
    python ... tour.py --only day.play                                     the scene that shows this function
    python ... tour.py --program old --again                               the old program a second time: is the tour itself steady?
    python ... tour.py --keep                                              keep the results of <out>/old as the ones to compare with
    python ... tour.py --compare                                           only put the results that are there side by side

Needs the program's own Python (web_venv: fastapi, playwright, Pillow), Chrome or Edge and a graphics card. Each program runs as
a server of its own on a port between 18960 and 18999 with a workspace of its own below --out; nothing else is touched.
Result: <out>/RESULT.md, <out>/result.json, <out>/sheets/<area>.jpg. The exit code is 1 when a function that works in the old
program does not work in the new one.
"""
import argparse
import contextlib
import functools
import importlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE))

import answers  # noqa: E402
import compare  # noqa: E402
import ground  # noqa: E402
import planted  # noqa: E402
import steps  # noqa: E402

AREAS = ('accounts', 'home', 'map', 'design', 'single', 'fleet', 'day', 'cockpit', 'hand_flight', 'roles', 'results', 'vertisim', 'trafficsim',
         'commsim', 'psusim', 'research', 'aircraft_design', 'aircraft_model', 'aircraft_lab', 'vehicle', 'drone',
         'flight_shelf', 'aam_flights', 'reality', 'satellite', 'cinema', 'physical', 'presses')
# Seconds of the longest areas: they begin first, so that the walkers end at about the same time.
LONG = {'aam_flights': 2400, 'hand_flight': 1300, 'presses': 900, 'cockpit': 500, 'results': 340, 'flight_shelf': 420, 'day': 330, 'map': 300, 'fleet': 260, 'accounts': 260, 'single': 250, 'design': 180, 'home': 170,
        'roles': 160, 'vertisim': 150}
BROWSER = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check',
           '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--force-color-profile=srgb',
           '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
# Libraries the page loads from the outside: fetched once, then served from the folder of the tour.
LIBRARIES = ('https://cdn.jsdelivr.net/', 'https://cesium.com/downloads/', 'https://fonts.')


def kill(process):
    if process and process.poll() is None:
        subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'], capture_output=True) if os.name == 'nt' else process.kill()
        process.wait(30)


class Server:
    plants = ()

    def __init__(self, root, base, port, extra, orthophoto, said=None):
        self.root, self.base, self.port, self.extra, self.orthophoto, self.process, self.writing = root, base, port, extra, orthophoto, None, None
        self.said = said or base.parent / 'server.log'
        self.origin = f'http://127.0.0.1:{port}'

    def launch(self, *more):
        command = [sys.executable, str(HERE / 'host.py'), '--root', str(self.root), '--base', str(self.base), '--port', str(self.port)]
        if self.extra:
            command += ['--extra', str(self.extra)]
        if self.orthophoto:
            command += ['--orthophoto', str(self.orthophoto)]
        if self.plants:
            command += ['--plant', json.dumps(self.plants)]
        self.log = open(self.said, 'ab')
        flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
        self.process = subprocess.Popen(command + list(more), stdout=self.log, stderr=subprocess.STDOUT, creationflags=flags)

    def answers(self):
        try:
            with urllib.request.urlopen(self.origin + '/account/login', timeout=3) as reply:
                return reply.status
        except urllib.error.HTTPError as error:
            return error.code
        except OSError:
            return 0

    def wait(self, wanted, seconds=180):
        end = time.time() + seconds
        while self.answers() != wanted:
            if self.process.poll() is not None and wanted:
                raise SystemExit(f'the server ended by itself, see {self.said}')
            if time.time() > end:
                raise SystemExit(f'the server did not answer {wanted} within {seconds} s')
            time.sleep(.25)

    def start(self):
        self.launch()
        self.wait(200)
        self.values = json.loads((self.base / 'test_values.json').read_text(encoding='utf-8'))
        return self

    def stop(self):
        kill(self.process)
        self.process = None

    def ask_restart(self):
        (self.base / 'restart').touch()

    def wait_gone(self, seconds=90):
        """It has left when nothing answers any more. Its process goes on: it writes down the answers of the whole walk, minutes of work."""
        end = time.time() + seconds
        while self.answers():
            if time.time() > end:
                raise TimeoutError(f'the server still answers {seconds} s after it was told to restart')
            time.sleep(.25)
        self.writing = self.process

    def written(self, seconds=900):
        if self.writing:
            with contextlib.suppress(subprocess.TimeoutExpired):
                self.writing.wait(seconds)
            kill(self.writing)
            self.writing = None

    @contextlib.contextmanager
    def maintenance(self):
        self.launch('--maintenance')
        try:
            self.wait(503)
            yield
        finally:
            self.stop()


class LibraryCache:
    def __init__(self, folder):
        self.folder = folder
        folder.mkdir(parents=True, exist_ok=True)

    def serve(self, context):
        for start in LIBRARIES:
            context.route(start + '**', self.answer)
        context.route(ground.ADDRESS + '**', ground.answer)

    def answer(self, route):
        import hashlib
        request = route.request
        if request.method != 'GET':
            return route.continue_()
        body = self.folder / hashlib.sha256(request.url.encode()).hexdigest()[:24]
        head = body.with_suffix('.json')
        try:
            if not head.exists():
                reply = route.fetch()
                if reply.status != 200:
                    return route.fulfill(response=reply)
                mine = f'.{threading.get_ident()}'  # two walkers may ask for one file at the same moment
                for target, content in ((body, reply.body()), (head, json.dumps({'content-type': reply.headers.get('content-type', ''),
                                                                                'access-control-allow-origin': '*'}).encode())):
                    target.with_name(target.name + mine).write_bytes(content)
                    with contextlib.suppress(PermissionError):
                        target.with_name(target.name + mine).replace(target)
            route.fulfill(status=200, headers=json.loads(head.read_text()), body=body.read_bytes())
        except Exception:  # the page has gone, or the outside does not answer
            with contextlib.suppress(Exception):
                route.abort()


class Browser:
    """One browser for all walkers: each of them opens windows of its own in it."""

    def __init__(self, channel, port):
        from playwright.sync_api import sync_playwright
        self.play = sync_playwright().start()
        self.address = f'http://127.0.0.1:{port}'
        self.browser = self.play.chromium.launch(channel=channel, headless=True, args=[*BROWSER, f'--remote-debugging-port={port}'])
        threading.Thread(target=self.even, daemon=True).start()

    @staticmethod
    def even():
        """The tour runs below normal priority (turn.py) and so does the browser's first process, but the browser puts its
        page processes back to normal. On a busy computer they then keep their own first process from working, and every
        page of the browser stands still for a minute. All parts get the priority of the tour."""
        try:
            import psutil
        except ImportError:
            return
        own = psutil.Process()
        while True:
            with contextlib.suppress(psutil.Error):
                level = own.nice()
                for child in own.children(recursive=True):
                    with contextlib.suppress(psutil.Error):
                        if child.name() in ('chrome.exe', 'msedge.exe') and child.nice() != level:
                            child.nice(level)
            time.sleep(1)

    def close(self):
        with contextlib.suppress(Exception):
            self.browser.close()
        with contextlib.suppress(Exception):
            self.play.stop()


class Program:
    """The tour through one program: its server, and `side` walkers that take one area after the other."""

    def __init__(self, name, root, args, areas, port, browser):
        self.name, self.args, self.areas, self.browser = name, args, areas, browser
        self.folder = args.out / name
        base = self.folder / 'server'
        self.elsewhere = root.resolve() in base.resolve().parents  # a server keeps its data outside of the program folder (host.py)
        if self.elsewhere:
            base = Path(tempfile.gettempdir()) / f'aerodt_all_screens_{port}' / 'server'
        with socket.socket() as taken:
            if taken.connect_ex(('127.0.0.1', port)) == 0:
                raise SystemExit(f'port {port} is in use: another tour runs, or --port')
        if base.exists():
            shutil.rmtree(base)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.report = self.folder / 'results.json'
        self.known = json.loads(self.report.read_text(encoding='utf-8')) if self.report.exists() else {}
        pressed = self.folder / 'pressed.json'
        self.pressed = json.loads(pressed.read_text(encoding='utf-8')) if pressed.exists() else {}
        self.protocol = open(self.folder / 'tour.log', 'a', encoding='utf-8')
        self.lock = threading.Lock()
        self.parts = {}  # {function: {scene: result}} of this run
        self.done = False  # the whole tour was walked
        self.second = False  # the walk through what did not work the first time
        self.root = root
        self.server = Server(root, base, port, args.extra, args.orthophoto, self.folder / 'server.log')
        self.server.plants = args.plant

    def log(self, text, quiet=False):
        with self.lock:
            self.protocol.write(f'{time.strftime("%H:%M:%S")} {text}\n')
            self.protocol.flush()
            if not quiet:
                print(f'{time.strftime("%H:%M:%S")} {self.name:4} {text}', flush=True)

    def walk(self, area, scenes, browser, ticket):
        """The scenes of one area, one after the other, in one walker."""
        began = time.time()
        walker = steps.Tour(browser, self.server.origin, self.server.values, self.folder / area, self.log, LibraryCache(self.args.out / 'libraries'), ticket)
        walker.server = self.server
        try:
            for ids, walk, _ in scenes:
                started, walker.results = time.time(), {}
                walker.scene = f'{area}.{walk.__name__}' + ('.2' if self.second else '')
                try:
                    walk(walker)
                except Exception as error:
                    if not browser.is_connected() or 'onnection closed' in str(error) or 'has been closed' in str(error):  # the tour was stopped: what is known stays as it is
                        return
                    first = (str(error).splitlines() or [type(error).__name__])[0][:300]
                    self.log(f'  {area}.{walk.__name__} ended: {first}')
                    self.log(''.join(traceback.format_exception(error))[-1800:] + '\n    on the screen: ' + walker.offered(), quiet=True)
                    with contextlib.suppress(Exception):
                        walker.page.screenshot(path=str(self.folder / area / f'ended-{walk.__name__}.jpg'), type='jpeg', quality=72)
                    for missing in set(ids) - set(walker.results):
                        walker.results[missing] = {'works': False, 'failed': [f'not reached: {first}'], 'facts': {}, 'notes': {}, 'pictures': [], 'seconds': 0}
                for missing in set(ids) - set(walker.results):
                    walker.results[missing] = {'works': False, 'failed': ['the scene has no step for it'], 'facts': {}, 'notes': {}, 'pictures': [], 'seconds': 0}
                self.log(f'  scene {area}.{walk.__name__} {time.time() - started:.0f} s', quiet=True)
                with self.lock:  # which buttons no step presses: read by gaps.py
                    self.pressed[f'{area}.{walk.__name__}'] = sorted(walker.pressed)
                    (self.folder / 'pressed.json').write_text(json.dumps(self.pressed, ensure_ascii=False, indent=1), encoding='utf-8')
                walker.pressed = set()
                with self.lock:
                    for key, value in walker.results.items():
                        parts = self.parts.setdefault(key, {})  # a function can stand in two scenes: on the desk and on a phone
                        if self.second and parts.get(walk.__name__, {}).get('works'):
                            continue  # walked again for the sake of its neighbours
                        parts[walk.__name__] = {**value, 'area': area, **({'worked at the second walk only': True} if self.second and value['works'] else {})}
                        self.known[key] = functools.reduce(steps.merged, parts.values())
                    self.report.write_text(json.dumps(self.known, ensure_ascii=False, indent=1), encoding='utf-8')
        finally:
            with contextlib.suppress(Exception):
                walker.stop()
        self.log(f'- {area}: {time.time() - began:.0f} s')

    def run(self):
        from playwright.sync_api import sync_playwright
        began = time.time()
        waiting, last, alone = [], [], []
        for area in self.areas:
            scenes = [s for s in steps.SCENES.get(area, []) if not self.args.only or set(s[0]) & set(self.args.only)]
            for part, kind in ((waiting, None), (last, 'last'), (alone, 'alone')):
                chosen = [s for s in scenes if next((word for word in ('last', 'alone') if s[2].get(word)), None) == kind]
                if chosen:
                    part.append((area, chosen))
        waiting.sort(key=lambda item: -LONG.get(item[0], 0))

        def side(waiting=waiting):
            with sync_playwright() as play:
                browser, ticket = play.chromium.connect_over_cdp(self.browser.address, timeout=180000), {}
                while True:
                    with self.lock:
                        if not waiting:
                            return
                        area, scenes = waiting.pop(0)
                    self.walk(area, scenes, browser, ticket)

        try:
            for _ in range(20):
                try:
                    self.server.start()
                    break
                except SystemExit:  # merged and not yet built: the build of the program comes in some minutes
                    if '다시 빌드하세요' not in (self.folder / 'server.log').read_text(encoding='utf-8', errors='replace')[-1500:]:
                        raise
                    self.log('the program is being built, once more in a minute')
                    time.sleep(60)
            else:
                raise SystemExit('the program is not built: python tools/build_calculation.py --all')
            self.log(f'== {self.root}, server ready after {time.time() - began:.0f} s')
            side(alone)  # these change what everybody sees: a vertiport more is a flight more in the timetable of another walker
            walkers = [threading.Thread(target=side) for _ in range(max(1, self.args.side))]
            for walker in walkers:
                walker.start()
                time.sleep(1)
            for walker in walkers:
                walker.join()
            # What did not work is walked once more, alone: on a busy computer a picture can simply come too late.
            for area in self.areas:
                again = [scene for scene in steps.SCENES.get(area, []) if not scene[2].get('last') and any(not self.known.get(key, {}).get('works') for key in scene[0])]
                again = [scene for scene in again if not self.args.only or set(scene[0]) & set(self.args.only)]
                if again and not self.args.once:
                    waiting.append((area, again))
            if waiting:
                self.second = True
                self.log('== once more: ' + ' '.join(f'{area}.{scene[1].__name__}' for area, scenes in waiting for scene in scenes))
                walker = threading.Thread(target=side)
                walker.start()
                walker.join()
            self.second = False
            waiting.extend(last)  # these stop the server under the feet of all others
            if waiting:
                walker = threading.Thread(target=side)
                walker.start()
                walker.join()
            self.done = True
        finally:
            self.server.written()
            with contextlib.suppress(OSError):
                answers.fetch(self.server.base / 'answers', self.folder / 'answers')
            self.server.stop()
            if self.elsewhere:
                shutil.rmtree(self.server.base.parent, ignore_errors=True)
            self.log(f'== {time.time() - began:.0f} s')


def changed_since(root, moment):
    """Files of the program written after `moment`: a program that is merged or built while the tour runs is half old, half new, and its failures say nothing."""
    found = []
    for part in ('platform', 'solutions', 'engine', 'foundation', 'communication', 'models', 'intelligence', 'data/python', 'data/workspace/build/aerodt'):
        for folder, _, names in os.walk(root / part):
            for name in names:
                if name.endswith(('.py', '.js', '.css', '.html', '.pyd', '.dll')):
                    path = Path(folder) / name
                    with contextlib.suppress(OSError):
                        if path.stat().st_mtime > moment:
                            found.append(path.relative_to(root).as_posix())
    return found


def where_it_waits(path, seconds=60):
    """Writes every minute which line each walker is at: a tour that stands still can be understood without a debugger."""
    import gc

    import greenlet
    while True:
        time.sleep(seconds)
        found = []
        for item in gc.get_objects():
            if isinstance(item, greenlet.greenlet) and item.gr_frame:
                lines = [x for x in traceback.extract_stack(item.gr_frame) if 'all_screens' in x.filename]
                if lines:
                    found.append('\n'.join(f'    {Path(x.filename).name}:{x.lineno} {x.line}' for x in lines))
        with contextlib.suppress(OSError):
            path.write_text(time.strftime('%H:%M:%S\n') + '\n\n'.join(found) + '\n', encoding='utf-8')


def walkers_now(seconds=4):
    """Pages that load side by side on a busy computer take minutes instead of seconds, one after the other they do not."""
    if os.name != 'nt':
        return 3
    import ctypes

    def times():
        idle, kernel, user = (ctypes.c_ulonglong() for _ in range(3))
        ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
        return idle.value, kernel.value + user.value
    idle, whole = times()
    time.sleep(seconds)
    after = times()
    busy = 1 - (after[0] - idle) / max(1, after[1] - whole)
    return 4 if busy < .5 else 2 if busy < .75 else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--program', choices=['old', 'new', 'both'], default='new')
    parser.add_argument('--old-root', type=Path, default=Path(os.environ.get('AERODT_REFERENCE') or ROOT / 'data/workspace/native_parity/reference'),
                        help='the program to compare with (tests/native_parity/make_reference.py writes it)')
    parser.add_argument('--new-root', type=Path, default=ROOT)
    parser.add_argument('--area', nargs='*', choices=AREAS, metavar='AREA', help=' '.join(AREAS))
    parser.add_argument('--only', nargs='*', default=[], metavar='ID')
    parser.add_argument('--once', action='store_true', help='do not walk a second time what did not work')
    parser.add_argument('--rest', action='store_true', help='only what is not known to work yet from the runs before')
    parser.add_argument('--again', action='store_true', help='write to <program>_again and compare the two runs of one program')
    parser.add_argument('--twice', action='store_true', help='two walks of the old program side by side, kept as what later tours are compared with')
    parser.add_argument('--name', help='folder for the results below --out; without it the name of the program')
    parser.add_argument('--plant', nargs='*', default=[], metavar='MISTAKE', help='put these mistakes of planted.py into the program (or: all) and see whether the tour notices them')
    parser.add_argument('--compare', action='store_true')
    parser.add_argument('--keep', action='store_true')
    parser.add_argument('--out', type=Path, default=ROOT / 'data/workspace/visualization_checks/all_screens')
    beside = {name: path if path.exists() else None for name, path in (('extra', compare.KEPT_FOLDER / 'extra'), ('orthophoto', compare.KEPT_FOLDER / 'orthophoto.mbtiles'))}
    parser.add_argument('--extra', type=Path, default=beside['extra'],
                        help='files laid over the workspace: saved_gp.json.gz, aam_watch/, airspace/, terrain/; without it the folder extra beside the kept results')
    parser.add_argument('--orthophoto', type=Path, default=beside['orthophoto'], help='aerial photographs; without it orthophoto.mbtiles beside the kept results')
    parser.add_argument('--side', type=int, default=0, help='how many areas of a program are walked at the same time; without it 4 on a quiet computer, 1 on a busy one')
    parser.add_argument('--port', type=int, default=18962)
    parser.add_argument('--browser', default='chrome', choices=['chrome', 'msedge'])
    args = parser.parse_args()
    args.out = args.out.resolve()
    args.side = args.side or walkers_now()
    args.out.mkdir(parents=True, exist_ok=True)
    if args.keep:
        return compare.keep(args.out / 'old')
    areas = args.area or AREAS
    for area in AREAS:
        if (HERE / 'areas' / f'{area}.py').is_file():
            importlib.import_module(f'areas.{area}')
    if args.plant:
        args.plant = list(planted.PLANTS) if args.plant == ['all'] else args.plant
        args.name, args.once = args.name or 'planted', True
        args.only += sorted({planted.PLANTS[name].scene for name in args.plant})
    if args.rest:
        kept = args.out / (args.name or args.program + ('_again' if args.again else '')) / 'results.json'
        known = json.loads(kept.read_text(encoding='utf-8')) if kept.exists() else {}
        args.only += [key for area in areas for scene in steps.SCENES.get(area, []) for key in scene[0] if not known.get(key, {}).get('works')]
        if not args.only:
            print('everything works in the runs before')
            return 0
    if args.only:
        areas = [area for area in areas if any(set(s[0]) & set(args.only) for s in steps.SCENES.get(area, []))]
        if not areas:
            parser.error('no scene shows ' + ' '.join(args.only))
    if args.program == 'new' and not compare.KEPT.exists() and not (args.out / 'old' / 'results.json').exists():
        print(f'nothing to compare with in {compare.KEPT_FOLDER}: this walk only shows what works. --twice walks the old program and keeps it.')
    pair = ('old', 'new')
    if args.again:
        if args.program == 'both':
            parser.error('--again needs --program old or new')
        pair = (args.program, args.program + '_again')
    if args.name:
        pair = ('old', args.name)
    began = time.time()
    if not args.compare:
        browser = Browser(args.browser, args.port + 30)
        try:
            threading.Thread(target=where_it_waits, args=(args.out / 'where_it_waits.txt',), daemon=True).start()
            wanted = [('old', args.old_root), ('old_again', args.old_root)] if args.twice else [
                (pair[1] if args.again or args.name else name, root) for name, root in (('old', args.old_root), ('new', args.new_root)) if args.program in (name, 'both')]
            programs = [Program(name, root, args, areas, args.port + number, browser) for number, (name, root) in enumerate(wanted)]
            both = [threading.Thread(target=program.run) for program in programs]
            for program in both:
                program.start()
            for program in both:
                program.join()
        finally:
            browser.close()
    if args.twice:
        compare.keep(args.out / 'old')
        pair = ('old', 'old_again')
    result = compare.report(args.out, *pair)
    changed = [] if args.compare else [name for root in {program.root for program in programs} for name in changed_since(root, began)]
    if changed:
        print(f'ATTENTION: {len(changed)} files of the program were written while the tour ran ({", ".join(changed[:5])}): walk again what failed with --rest')
    unfinished = [] if args.compare else [f'{program.name}: see {program.folder / "server.log"}' for program in programs if not program.done or not program.parts]
    if args.plant:
        noticed = planted.verdict(json.loads((args.out / 'result.json').read_text(encoding='utf-8')), args.plant)
        for name, line in noticed.items():
            print(f'{"noticed    " if line else "NOT NOTICED"} {name}: {line[:200]}')
        result = int(not all(noticed.values()))
    if unfinished:
        print('THE TOUR DID NOT TAKE PLACE, the figures above are those of earlier runs. ' + '; '.join(unfinished))
        return 2
    return result


if __name__ == '__main__':
    raise SystemExit(main())
