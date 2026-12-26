"""Keeps this PC's AeroDT web server (port 8766) up. Windows runs it when the owner signs in and every ten minutes.

2026-12-18, the owner: the PC had been restarted and nothing brought the server back ("서버가 꺼졌는데, 매 10분마다
서버 확인하고, 수정중이면 수정중이다 등을 보내줄 수 있는 자동화된 프로그램, 컴터 키면 바로 켜지게").

One look, then it ends:

  the server answers                     nothing is done.
  nothing of ours runs on the port       the update page is put up (the standby the launcher itself uses,
                                         simulation_host/maintenance.py: "서버 업데이트 중입니다") and the server is
                                         started exactly as `python main.py --reuse --no-browser` starts it.
  a server is starting                   it is left to finish, behind the update page.
  a server runs but stays silent         after two looks in a row at the same process it is restarted the way
                                         `python main.py` restarts one (only this folder's own server is ever stopped).
  somebody is working on the server      `--pause` says so: until it is taken back or runs out, a server that is
                                         down is left down and visitors are shown the update page.

  python server_watch.py                 one look (what the scheduled task runs)
  python server_watch.py --on            the owner's switch: any hold is taken back and the server is started now.
                                         Pressed while the server is on, it restarts it when the files are no longer
                                         the build it started with (an update to take up), and otherwise only says
                                         so (Enter in its window restarts anyway)
  python server_watch.py --off           the owner's switch: the server is asked to end as a restart asks it, and is
                                         left off, behind the update page, until --on (no look brings it back)
  python server_watch.py --status        what the last look found
  python server_watch.py --pause 60 --reason "..."   hold starts for 60 minutes (at most a day)
  python server_watch.py --resume        take the hold back and look at once
  python server_watch.py --port 18990    the same on a spare port, to try the program without touching 8766
                                         (no update page there: only 8766 hands its port over to one)

It never stops a server that answers, never touches another port, and never ends a process it cannot identify as this
folder's launcher. Registered with install_server_watch.ps1; its record is data/workspace/logs/server_watch.log.
"""
import argparse
from contextlib import contextmanager
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener

import psutil

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "platform")]
PORT = UPDATE_PAGE_PORT = 8766
LAUNCHER = 'server.web_dashboard.launcher'
STANDBY = 'server.simulation_host.maintenance'
PYTHON = ROOT / 'data/workspace/environment/web_venv/Scripts/python.exe'
SETTINGS = ROOT / 'data/workspace/settings'
LOGS = ROOT / 'data/workspace/logs'
STATE = SETTINGS / 'server_watch.json'
PAUSE = SETTINGS / 'server_watch_pause.json'
LOCK = SETTINGS / 'server_watch.lock'
LOG = LOGS / 'server_watch.log'
SERVER_LOG = LOGS / f'server_{PORT}.log'
# A start younger than this is left to finish (the dashboard takes half a minute to a minute to come up).
STARTING_S = 300
# Looks in a row at the same silent process before it is restarted: one slow moment is not a hung server.
SILENT_LOOKS = 2
# How long a new start is watched before this look ends.
WAIT_READY_S = 150
PAUSE_LIMIT_MIN = 24 * 60
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
NEW_GROUP = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
# Task Scheduler runs a task inside a job; a server that must outlive this look leaves it where that is allowed.
BREAKAWAY = 0x01000000


def note(text):
    LOGS.mkdir(parents=True, exist_ok=True)
    try:
        if LOG.is_file() and LOG.stat().st_size > 512 * 1024:
            kept = LOG.read_bytes()[-200 * 1024:]
            LOG.write_bytes(kept[kept.find(b'\n') + 1:])
    except OSError:
        pass
    line = f'{datetime.now():%Y-%m-%d %H:%M:%S} {text}'
    with LOG.open('a', encoding='utf-8') as stream:
        stream.write(line + '\n')
    return line


def read_json(path):
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_json(path, value):
    SETTINGS.mkdir(parents=True, exist_ok=True)
    scratch = path.with_suffix(path.suffix + '.tmp')
    scratch.write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding='utf-8')
    os.replace(scratch, path)


def answer(address='127.0.0.1', timeout=5):
    """'ready', 'update' (the standby's page), 'silent' (nothing answers) or 'other' (not ours)."""
    opener, port = build_opener(ProxyHandler({})), PORT
    try:
        with opener.open(f'http://{address}:{port}/healthz', timeout=timeout) as response:
            body = json.loads(response.read(4096))
        return 'ready' if isinstance(body, dict) and body.get('live') is True else 'other'
    except HTTPError as error:
        return 'update' if error.code == 503 and error.headers.get('X-AeroDT-Maintenance') == '1' else 'other'
    except (OSError, ValueError):
        return 'silent'


def settled_answer(tries=3, gap=3):
    """A single missed answer is asked again before it is believed."""
    found = 'silent'
    for attempt in range(tries):
        found = answer()
        if found == 'ready':
            break
        if attempt + 1 < tries:
            time.sleep(gap)
    return found


def ours(module):
    """This folder's own processes of one module: the exact interpreter call and the checkout, as server_restart.py asks."""
    found = []
    for process in psutil.process_iter():
        try:
            command = process.cmdline()
            # A desktop may run with unbuffered output.
            start = 2 if command[1:2] == ['-u'] else 1
            if (Path(process.exe()).name.lower() in ('python.exe', 'pythonw.exe')
                    and command[start:start+2] == ['-m', module]
                    and Path(process.cwd()).resolve() == ROOT.resolve()):
                found.append((process, command[start+2:]))
        except (psutil.Error, OSError):
            continue
    return found


def port_of(arguments):
    for index, value in enumerate(arguments):
        if value == '--port' and index + 1 < len(arguments):
            return arguments[index + 1]
        if value.startswith('--port='):
            return value.split('=', 1)[1]
    # A launcher given no port serves 8766, whichever port this look is about.
    return str(UPDATE_PAGE_PORT)


def servers():
    return [process for process, arguments in ours(LAUNCHER) if port_of(arguments) == str(PORT)]


def standing_by():
    return [process for process, arguments in ours(STANDBY) if arguments[:1] == [str(PORT)]]


def leave_the_background():
    """What is started from here runs like any program somebody opens. The scheduler puts a look into the background
    class, behind every other program at the processor, the disk and in memory, and whatever a look starts inherits all
    three: a server brought back by a look would stay slow for as long as it runs."""
    if os.name != 'nt':
        return
    import ctypes
    me = psutil.Process()
    me.nice(psutil.NORMAL_PRIORITY_CLASS)
    me.ionice(psutil.IOPRIO_NORMAL)
    ctypes.windll.kernel32.SetProcessInformation(ctypes.c_void_p(-1), 0, ctypes.byref(ctypes.c_ulong(5)), 4)  # memory: normal


def spawn(arguments, output):
    leave_the_background()
    environment = dict(os.environ, PYTHONIOENCODING='utf-8:backslashreplace')
    environment["PYTHONPATH"] = os.pathsep.join(filter(None, (str(ROOT / "platform"), environment.get("PYTHONPATH"))))
    options = dict(cwd=ROOT, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT, env=environment)
    try:
        return subprocess.Popen([str(PYTHON), *arguments], creationflags=NO_WINDOW | NEW_GROUP | BREAKAWAY, **options), True
    except OSError:
        return subprocess.Popen([str(PYTHON), *arguments], creationflags=NO_WINDOW | NEW_GROUP, **options), False


def update_page():
    """The page visitors see while the server is not there. One standby serves it for as long as it is needed."""
    # Only the dashboard on 8766 takes its port back from a standby (network_access.py MAINTENANCE_PORT); on any
    # other port a standby would simply keep the server out.
    if PORT != UPDATE_PAGE_PORT or standing_by():
        return False
    spawn(['-m', STANDBY, str(PORT)], subprocess.DEVNULL)
    return True


def start_server(restart):
    LOGS.mkdir(parents=True, exist_ok=True)
    try:
        if SERVER_LOG.is_file() and SERVER_LOG.stat().st_size > 8 * 1024 * 1024:
            os.replace(SERVER_LOG, SERVER_LOG.with_suffix('.log.1'))
    except OSError:
        pass
    # A server being restarted goes on answering through its ten-second notice to the open pages: "ready" counts
    # only once the processes that were there have gone.
    before = {process.pid for process in servers()} if restart else set()
    with SERVER_LOG.open('ab') as output:
        output.write(f'\n==== {datetime.now():%Y-%m-%d %H:%M:%S} server_watch: {"restart" if restart else "start"}\n'.encode())
        output.flush()
        where = [] if PORT == UPDATE_PAGE_PORT else ['--port', str(PORT)]
        process, free = spawn(['-m', LAUNCHER, '--local-login', '--restart' if restart else '--reuse', '--no-browser', *where], output)
    deadline = time.monotonic() + WAIT_READY_S
    while time.monotonic() < deadline:
        time.sleep(3)
        if answer() == 'ready' and not before & {process.pid for process in servers()}:
            return process, free, 'ready'
        if process.poll() is not None and not servers():
            return process, free, f'ended with code {process.returncode}'
    return process, free, 'still starting'


def network_settings(root):
    from data.simulation.storage_layout import host_workspace
    return read_json(host_workspace(root) / "settings/network_access.json")


def switching_storage(root, port):
    """Only a live OS lock counts. A crashed process cannot suppress future checks."""
    if not (root / "data/workspace/settings" / f"web_{port}_cutover.lock").is_file():
        return False
    from server.simulation_host.maintenance import _claim
    with _claim(root, port, "cutover") as acquired:
        return not acquired


def network_note():
    """The address other devices use, when one is configured: a server answering only on this PC is worth a line."""
    settings = network_settings(ROOT)
    address = settings.get('address')
    if settings.get('enabled') is not True or settings.get('port') != PORT or not isinstance(address, str):
        return ''
    return '' if answer(address, timeout=4) == 'ready' else ', 네트워크 주소는 응답 없음(이 PC에서만 열린 서버)'


def held(now):
    """What keeps a server that is down from being started: the owner's off switch, or a hold that has not run out."""
    hold = read_json(PAUSE)
    if hold.get('off') is True:
        return hold
    until = hold.get('until')
    if not isinstance(until, (int, float)):
        return None
    if until <= now:
        try:
            PAUSE.unlink()
        except OSError:
            pass
        note('수정 중 표시가 기한이 지나 풀림')
        return None
    return hold


def hold_text(hold):
    if hold.get('off') is True:
        return '꺼 둠(켜기를 할 때까지)'
    return f'수정 중({hold.get("reason") or "사유 없음"}, {datetime.fromtimestamp(hold["until"]):%H:%M}까지)'


def look(silent_looks=SILENT_LOOKS):
    now = time.time()
    before = read_json(STATE)
    found = settled_answer()
    state = {'at': now, 'time': f'{datetime.now():%Y-%m-%d %H:%M:%S}', 'answer': found, 'silent_looks': 0, 'pid': None}
    running = servers()
    if found == 'ready':
        state['status'] = 'ready'
        state['pid'] = running[0].pid if running else None
        extra = network_note()
        if before.get('status') != 'ready' or extra:
            note('서버 정상' + extra)
    else:
        hold = held(now)
        if hold:
            shown = update_page()
            state['status'] = 'off' if hold.get('off') is True else 'paused'
            # Said once, not every ten minutes for as long as it lasts.
            if before.get('status') != state['status'] or shown:
                note(hold_text(hold) + ': 서버를 띄우지 않음' + (', 업데이트 안내 화면 띄움' if shown else ''))
        elif switching_storage(ROOT, PORT):
            update_page()
            state['status'] = 'migrating'
            note('운영 자료 이전 중으로 서버 시작을 기다립니다.')
        elif running:
            newest = max(running, key=lambda process: process.create_time())
            age = now - newest.create_time()
            state['pid'] = newest.pid
            if age < STARTING_S:
                update_page()
                state['status'] = 'starting'
                note(f'서버 시작 중(PID {newest.pid}, {int(age)}초 전 시작): 기다림')
            else:
                looks = before.get('silent_looks', 0) + 1 if before.get('pid') == newest.pid else 1
                state['silent_looks'] = looks
                if looks < silent_looks:
                    update_page()
                    state['status'] = 'silent'
                    note(f'서버가 응답하지 않음(PID {newest.pid}, {found}): 다음 점검에서도 같으면 다시 시작')
                else:
                    process, free, result = start_server(restart=True)
                    state.update(status='restarted', pid=process.pid, silent_looks=0, result=result)
                    note(f'응답 없는 서버를 다시 시작(이전 PID {newest.pid}, 새 PID {process.pid}): {result}')
        elif found == 'other':
            state['status'] = 'taken'
            note(f'포트 {PORT}를 다른 프로그램이 쓰고 있음: 건드리지 않음')
        else:
            shown = update_page()
            process, free, result = start_server(restart=False)
            state.update(status='started', pid=process.pid, result=result)
            note(f'서버가 꺼져 있어 시작(PID {process.pid}{"" if free else ", 작업 묶음 안"}): {result}'
                 + (', 업데이트 안내 화면 띄움' if shown else ''))
    write_json(STATE, state)
    return state


@contextmanager
def one_look(wait=0):
    """One look at a time. The scheduled look gives way at once; the owner's switch waits for a look in progress."""
    SETTINGS.mkdir(parents=True, exist_ok=True)
    with LOCK.open('a+b') as lock:
        import msvcrt
        deadline = time.monotonic() + wait
        while True:
            try:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    yield False
                    return
                time.sleep(1)
        yield True


def say(*lines):
    """For the window an icon opens. Under pythonw there is nowhere to say it and nothing is said."""
    if sys.stdout is not None:
        print(*lines, sep='\n', flush=True)


def addresses():
    lines = [f'이 PC      http://127.0.0.1:{PORT}/']
    settings = network_settings(ROOT)
    if settings.get('enabled') is True and settings.get('port') == PORT and isinstance(settings.get('address'), str):
        lines.append(f'다른 기기  http://{settings["address"]}:{PORT}/')
    return lines


def update_waiting():
    """Whether the files are no longer the build the running server started with (release.py, the product's own
    version rule), and that server's version. (None, '') when it cannot be told."""
    try:
        sys.path.insert(0, str(ROOT))
        from server.simulation_host.release import build_changed
        found = build_changed(ROOT, PORT)
        return (found['changed'], found['version']) if found else (None, '')
    except Exception:
        return None, ''


def started_version():
    """The version the newest start printed (the launcher says it once it has counted the build)."""
    try:
        with SERVER_LOG.open('rb') as stream:
            stream.seek(max(0, SERVER_LOG.stat().st_size - 16384))
            lines = stream.read().decode('utf-8', 'replace').splitlines()
        return next((line.strip() for line in reversed(lines) if line.startswith('AeroDT v')), '')
    except OSError:
        return ''


def enter_pressed(seconds):
    """Whether Enter is pressed in the icon's window within this long."""
    try:
        import msvcrt
    except ImportError:
        return False
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if msvcrt.kbhit() and msvcrt.getwch() in ('\r', '\n'):
            return True
        time.sleep(.05)
    return False


def restart_for_update(why):
    say('접속 중인 화면에 알린 뒤 다시 시작, 1분쯤 걸림')
    with one_look(wait=200) as mine:
        if not mine:
            say('다른 점검이 진행 중, 잠시 뒤 다시 켜기')
            return 1
        process, free, result = start_server(restart=True)
        write_json(STATE, {'at': time.time(), 'time': f'{datetime.now():%Y-%m-%d %H:%M:%S}', 'answer': answer(),
                           'silent_looks': 0, 'pid': process.pid, 'status': 'restarted', 'result': result})
        version = started_version()
        note(f'{why}: 서버 다시 시작(PID {process.pid}): {result}' + (f', {version}' if result == 'ready' and version else ''))
    if result == 'ready':
        say('서버 다시 켜짐' + (f', {version}' if version else ''), *addresses())
        return 0
    say(f'아직 켜지지 않음: {result}', f'기록  {LOG}', f'서버 출력  {SERVER_LOG}')
    return 1


def turn_on(window=False):
    say('AeroDT 서버 켜기', '')
    try:
        PAUSE.unlink()
        note('꺼 둠, 수정 중 표시를 거둠')
    except OSError:
        pass
    if answer() == 'ready':
        # Pressed again while it is on: that is how the owner takes an update up.
        changed, version = update_waiting()
        if changed:
            say(f'업데이트 있음(켜져 있는 서버 v{version})')
            return restart_for_update('업데이트 반영')
        with one_look() as mine:
            if mine:
                look()
        say('이미 켜져 있음' + (f'(v{version}), 반영할 업데이트 없음' if changed is False else ''), *addresses())
        if window:
            say('', '그래도 다시 시작하려면 Enter')
            if enter_pressed(8):
                return restart_for_update('사용자 요청')
        return 0
    say('서버 시작 중, 1분쯤 걸림')
    with one_look(wait=200) as mine:
        if not mine:
            say('다른 점검이 진행 중, 잠시 뒤 다시 켜기')
            return 1
        # Asked for by hand: a server that is there but silent is restarted now, not at the second look.
        state = look(silent_looks=1)
    if answer() == 'ready':
        say('서버 켜짐', *addresses())
        return 0
    say(f'아직 켜지지 않음: {state.get("status")} {state.get("result", "")}', f'기록  {LOG}', f'서버 출력  {SERVER_LOG}')
    return 1


def turn_off():
    say('AeroDT 서버 끄기', '')
    with one_look(wait=200) as mine:
        if not mine:
            say('다른 점검이 진행 중, 잠시 뒤 다시 끄기')
            return 1
        write_json(PAUSE, {'off': True, 'since': time.time(), 'reason': '사용자가 끔'})
        state = {'at': time.time(), 'time': f'{datetime.now():%Y-%m-%d %H:%M:%S}', 'answer': 'silent', 'silent_looks': 0,
                 'pid': None, 'status': 'off'}
        if not servers() and answer() != 'ready':
            shown = update_page()
            note('꺼 둠: 서버는 이미 꺼져 있음' + (', 업데이트 안내 화면 띄움' if shown else ''))
            write_json(STATE, state)
            say('이미 꺼져 있음', '켜기를 할 때까지 꺼 둠')
            return 0
        say('접속 중인 화면에 알린 뒤 종료, 30초쯤 걸림')
        try:
            # The project's own way of ending a server before a restart: asked through its own event first, and only
            # a process identified as this folder's launcher is ever ended.
            sys.path.insert(0, str(ROOT))
            from server.web_dashboard.server_restart import restart_existing
            count = restart_existing(ROOT, PORT, '127.0.0.1')
        except Exception as error:
            try:
                PAUSE.unlink()
            except OSError:
                pass
            note(f'끄지 못함: {type(error).__name__}: {error}')
            say(f'끄지 못함: {error}')
            return 1
        shown = update_page()
        note(f'서버 끔(프로세스 {count}개), 켜기를 할 때까지 꺼 둠' + (', 업데이트 안내 화면 띄움' if shown else ''))
        write_json(STATE, state)
    say('서버 꺼짐', '켜기를 할 때까지 꺼 둠' + (', 방문자 화면은 서버 업데이트 중 안내' if PORT == UPDATE_PAGE_PORT else ''))
    return 0


def main():
    global PORT, STATE, PAUSE, LOCK, SERVER_LOG
    parser = argparse.ArgumentParser(description='AeroDT 서버 점검: 꺼져 있으면 업데이트 안내 화면을 띄우고 서버를 시작')
    parser.add_argument('--on', action='store_true', help='서버 켜기: 꺼 둠이나 수정 중 표시를 거두고 바로 시작')
    parser.add_argument('--off', action='store_true', help='서버 끄기: 켜기를 할 때까지 꺼 둠(방문자에게는 업데이트 안내 화면)')
    parser.add_argument('--status', action='store_true', help='마지막 점검 결과')
    parser.add_argument('--pause', type=int, metavar='분', nargs='?', const=60, help='수정 중: 이 시간 동안 서버를 띄우지 않음(기본 60분)')
    parser.add_argument('--reason', default='', help='수정 중인 까닭(기록에 남음)')
    parser.add_argument('--resume', action='store_true', help='수정 중 표시를 거두고 바로 점검(--on과 같음)')
    parser.add_argument('--window', action='store_true', help='바탕화면 아이콘용: 끝난 뒤 창을 잠깐 남김')
    parser.add_argument('--port', type=int, default=PORT, help='시험용: 다른 포트에서 같은 점검(기본 8766)')
    args = parser.parse_args()
    if args.port != PORT:
        PORT = args.port
        STATE, PAUSE, LOCK = (SETTINGS / f'server_watch_{PORT}{tail}' for tail in ('.json', '_pause.json', '.lock'))
        SERVER_LOG = LOGS / f'server_{PORT}.log'
    if args.status:
        state, hold = read_json(STATE), held(time.time())
        print(json.dumps({'last': state, 'held': hold and hold_text(hold), 'now': answer()}, ensure_ascii=False, indent=1))
        return 0
    if args.pause is not None:
        minutes = max(1, min(PAUSE_LIMIT_MIN, args.pause))
        write_json(PAUSE, {'until': time.time() + minutes * 60, 'reason': args.reason.strip()[:200]})
        print(note(f'수정 중 표시({minutes}분, {args.reason.strip() or "사유 없음"})'))
        return 0
    try:
        if args.off:
            return turn_off()
        if args.on or args.resume:
            return turn_on(window=args.window)
        with one_look() as mine:
            if mine:
                look()
        return 0
    except Exception as error:  # The next look must not be lost to this one's surprise.
        note(f'점검 중 오류: {type(error).__name__}: {error}')
        say(f'오류: {error}')
        return 1
    finally:
        if args.window:
            say('', '이 창은 6초 뒤 닫힘')
            time.sleep(6)


if __name__ == '__main__':
    raise SystemExit(main())
