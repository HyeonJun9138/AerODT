"""One AerODT server for the tour: the program of any folder, on a port and with a workspace of its own.

    python host.py --root <program folder> --base FOLDER --port 18960

This is what `python main.py` starts (sign-in page, developer button, private simulation workspaces), except:
- every file it writes is below --base; the program folder is only read;
- no data provider is asked: `sources=()`, and names outside this computer are refused, apart from the public map pictures
  that a page asks for. What was refused is written to <base>/refused_hosts.txt (host names only);
- no key of the user is read. The map does not open without the world terrain of a provider: here a made-up token gets a
  made-up answer, and the browser of the tour serves a flat world (ground.py). The ground of Seoul is the program's own;
  aerial photographs, which need the key of V-World, are painted here (the drone campus does not open without them);
- the research number and the test accounts are made here, for this server alone (<base>/test_values.json).
"""
import argparse
import functools
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import sys
import threading
import time

MAP_HOSTS = ('.vworld.kr',)  # public buildings and pictures a page asks for through the server


def refuse_other_computers(record):
    """Names are looked up in one place for every library, so this is where a request to a provider ends."""
    ask, seen = socket.getaddrinfo, set()

    def getaddrinfo(host, *arguments, **options):
        name = host.decode() if isinstance(host, bytes) else str(host or '')
        if name in ('', '127.0.0.1', '::1', 'localhost', '0.0.0.0') or name.endswith(MAP_HOSTS):
            return ask(host, *arguments, **options)
        if name not in seen:
            seen.add(name)
            with open(record, 'a', encoding='utf-8') as stream:
                stream.write(name + '\n')
        raise socket.gaierror(socket.EAI_NONAME, 'the tour asks no provider')

    socket.getaddrinfo = getaddrinfo


def furnish(root, workspace, extra):
    """What a workspace of the user holds besides records: networks, models, and prepared days, as copies."""
    shutil.copytree(root / 'data/workspace/simulation', workspace / 'simulation', dirs_exist_ok=True)
    for name in ('models',):
        source = root / 'data/workspace' / name
        for path in source.rglob('*') if source.is_dir() else ():
            if path.is_file():
                target = workspace / name / path.relative_to(source)
                if not target.exists():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(path, target)
    if extra and extra.is_dir():
        shutil.copytree(extra, workspace, dirs_exist_ok=True)


PHOTO = re.compile(r'/api/visualization/vworld/tiles/Satellite/(\d+)/(\d+)/(\d+)\.jpeg')


def made_up_photos(program):
    """Aerial photographs of nowhere: lawn and paving that go on from one tile to the next, the same in every run."""
    import io

    import numpy
    from PIL import Image

    @functools.lru_cache(512)
    def photo(z, y, x):
        scale = 2.0 ** (19 - z)
        down, across = numpy.mgrid[0:256, 0:256]
        north, east = (y * 256 + down) * scale, (x * 256 + across) * scale  # points of level 19, about 0.24 m
        paved = (numpy.sin(north / 97) + numpy.sin(east / 131) > .55)
        grain = numpy.sin(north * .9) * numpy.sin(east * .7) * 9 + numpy.sin(north / 23 + east / 31) * 10
        colour = numpy.where(paved[..., None], (142, 140, 134), (96, 116, 72)) + grain[..., None]
        out = io.BytesIO()
        Image.fromarray(numpy.clip(colour, 0, 255).astype('uint8')).save(out, 'JPEG', quality=88)
        return out.getvalue()

    def campus(z, y, x, lat=37.5408, lon=127.0793):  # the map of the city keeps the pictures of the program
        width, north = 2 ** z, math.asinh(math.tan(math.radians(lat))) / math.pi
        reach = 4.2 / 40075 / math.cos(math.radians(lat)) * width + 1
        return z in (15, 18, 19) and abs((lon + 180) / 360 * width - x - .5) < reach and abs((1 - north) / 2 * width - y - .5) < reach

    async def serve(scope, receive, send):
        found = PHOTO.fullmatch(scope.get('path', ''))
        if not found or not campus(*map(int, found.groups())):
            return await program(scope, receive, send)
        body = photo(*map(int, found.groups()))
        await send({'type': 'http.response.start', 'status': 200, 'headers': [(b'content-type', b'image/jpeg'), (b'content-length', str(len(body)).encode())]})
        await send({'type': 'http.response.body', 'body': body})
    serve.notice = getattr(program, 'notice', None)
    return serve


def made_up_terrain():
    """The program's own endpoint code with an answer of ours in the place of the provider's."""
    import httpx
    from communication.external import cesium_terrain
    from ground import ADDRESS
    answer = {'type': 'TERRAIN', 'url': ADDRESS, 'accessToken': 'flat', 'attributions': []}
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=answer))
    program = cesium_terrain.TerrainEndpoint
    cesium_terrain.TerrainEndpoint = lambda token: program(token, transport=transport)
    os.environ['AERODT_CESIUM_ION_TOKEN'] = 'made-up-for-the-tour'


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--base', type=Path, required=True)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--extra', type=Path, help='files laid over the workspace (saved orbits, a prepared day)')
    parser.add_argument('--maintenance', action='store_true', help='only the notice page shown while the server is off for work')
    parser.add_argument('--orthophoto', type=Path, help='an orthophoto package (.mbtiles)')
    parser.add_argument('--plant', help='mistakes of planted.py, a JSON list of their names')
    args = parser.parse_args()
    if not 18960 <= args.port <= 18999:
        parser.error('the tour uses ports 18960 to 18999')
    root, base = args.root.resolve(), args.base.resolve()
    if base == root or root in base.parents:
        parser.error('--base must not lie in the program folder')
    base.mkdir(parents=True, exist_ok=True)
    sys.dont_write_bytecode = True
    sys.path[:0] = [str(root), str(root / 'platform')]  # the folder of this file stays on the path behind them
    os.environ.update(AERODT_CELESTRAK='off', PYTHONDONTWRITEBYTECODE='1',
                      PYTHONPATH=os.pathsep.join((str(root / 'platform'), str(root))))
    for name in ('AERODT_MAIL_FILE', 'AERODT_VWORLD_API_KEY', 'AERODT_RESEARCH_PIN_FILE', 'AERODT_OPENSKY_CLIENT_ID', 'AERODT_OPENSKY_CLIENT_SECRET'):
        os.environ.pop(name, None)
    os.chdir(root)
    refuse_other_computers(base / 'refused_hosts.txt')

    if args.maintenance:
        from server.simulation_host.maintenance import serve
        return serve(base / 'maintenance', args.port, threading.Event())

    import planted
    pages = planted.plant(json.loads(args.plant)) if args.plant else []
    import uvicorn
    import answers
    from communication.web.domains.drone.camera_websocket import CameraWebSocketProtocol
    from data.settings.members import Members
    from server.simulation_host.desktop import Desktop
    from server.simulation_host.portal import Portal
    from server.simulation_host.provision import new_credentials
    from server.simulation_host import release
    from server.simulation_host.research_pin import configure
    from server.web_dashboard.application import create_app
    from server.web_dashboard.timer_resolution import raise_timer_resolution

    made_up_terrain()
    workspace = base / 'workspace'
    furnish(root, workspace, args.extra)
    values = {'pin': f'{secrets.randbelow(10000):04}',
              'master': {'email': 'master@example.test', 'password': secrets.token_hex(12) + 'a1!'},
              'member': {'email': 'member@example.test', 'password': secrets.token_hex(12) + 'a1!'}}
    configure(workspace / 'settings/research_pin.json', values['pin'])
    members = Members(workspace / 'settings/identity/accounts.sqlite3', None)
    members.enroll(values['master']['email'], 'Master', new_credentials(values['master']['password']), master=True, first_master=True)
    members.enroll(values['member']['email'], '시험 회원', new_credentials(values['member']['password']))
    (base / 'test_values.json').write_text(json.dumps(values), encoding='utf-8')

    saved = workspace / 'saved_gp.json.gz'
    application = create_app({
        'host': '127.0.0.1', 'port': args.port, 'workspace_directory': str(workspace), 'cache_directory': str(workspace / 'live_ingestion'),
        'collection_guard': str(workspace / 'collection/guard.json'), 'saved_satellites': str(saved) if saved.is_file() else '',
        'terrain_enabled': True, 'buildings_enabled': False, 'vworld_enabled': False, 'vworld_prefetch_radius_m': 0,
        'vworld_domain': f'http://127.0.0.1:{args.port}', 'airspace_enabled': False, 'place_names_enabled': False,
        **({'orthophoto_package': str(args.orthophoto.resolve())} if args.orthophoto else {}),
        'physical_uam_url': '', 'celestrak_enabled': False, 'opensky_enabled': False,
        'simulation_workspace_limit': 16, 'simulation_workspace_idle_seconds': 90}, sources=())
    origin = f'http://127.0.0.1:{args.port}'
    portal = Portal({}, origin, storage=workspace / 'settings/identity', performance_directory=workspace / 'logs',
                    development=True, local=Desktop(application, origin), mail=None)
    portal.access.cookie += f'_{args.port}'
    portal.access.change += f'_{args.port}'
    # The list behind the version button, from the notes of the program. (The launcher counts them in a file of the program folder.)
    portal.notice.history = [{'version': portal.notice.version, 'date': '2026-12-25', **note}
                             for note in release.public_notes((root / release.NOTES).read_bytes())[::-1][:20]]
    raise_timer_resolution()
    recorder = answers.Recorder(planted.other_pages(made_up_photos(portal), pages), base / 'answers')
    server = release.NoticeServer(uvicorn.Config(recorder, proxy_headers=False, host='127.0.0.1', port=args.port, workers=1, access_log=False,
                                         log_level='warning', ws=CameraWebSocketProtocol, timeout_graceful_shutdown=4))

    def restart_when_asked():
        # What the restart of the desktop launcher does: pages are told, then the server leaves.
        while not (base / 'restart').exists():
            time.sleep(.2)
        (base / 'restart').unlink()
        server.request_restart()

    threading.Thread(target=restart_when_asked, daemon=True).start()
    server.run()
    while not recorder.waiting.empty():
        time.sleep(.2)
    time.sleep(.5)
    recorder.write()


if __name__ == '__main__':
    main()
