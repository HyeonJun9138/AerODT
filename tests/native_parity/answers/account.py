"""The entrance of the desktop launcher: joining, signing in, forgotten and changed passwords, the master, work spaces, the monitor.

All names and passwords here are made for this story, in a workspace of its own."""
import json
import re

WEIGHT = 5
AT = '/api/v1/host'
PORT = 18960
HERE = f'http://127.0.0.1:{PORT}'
LOAD = {word: ('any', 'the load of the computer') for word in ('cpu', 'ram', 'ram_total', 'disk_total', 'disk_free', 'process_bytes', 'history', 'cpu_percent', 'accounts_bytes', 'performance_bytes', 'uptime', 'process')}
SAMPLE = {'version': 1, 'page': '167af89471ca00fd', 'scene': 'vdt', 'standalone': True, 'width': 844, 'height': 390, 'dpr': 3, 'fps': 21.5, 'frame_p95': 83, 'gaps': 4, 'packet_p95': 120, 'rtt': 54.1,
          'frames': 98, 'duration': 4558, 'active': True}
ADDRESSES = [('GET', path) for path in ('/healthz', '/favicon.ico', '/account/login', '/account/join', '/account/forgot', '/account/password', '/account', '/account/monitor', '/account/monitor.js', '/account/monitor.css',
                                        '/account/administration.js', '/account/administration.css', '/view/frame_probe.js', f'{AT}/session', f'{AT}/flight-log', f'{AT}/flight-log/status', f'{AT}/performance',
                                        f'{AT}/admin/overview', f'{AT}/admin/members', f'{AT}/admin/providers')]
ADDRESSES += [('POST', path) for path in ('/account/login', '/account/developer', '/account/join', '/account/forgot', '/account/password', '/account/logout', f'{AT}/performance', f'{AT}/admin/check',
                                          f'{AT}/admin/delete', f'{AT}/admin/password', f'{AT}/admin/providers')]
ADDRESSES += [('WS', '/ws/display')]


def app(root, workspace):
    from server.simulation_host.desktop import local_portal
    from server.web_dashboard import credentials
    from server.web_dashboard.application import create_app
    credentials.LOCAL_CREDENTIAL_DIRECTORY = workspace / 'credentials'
    inner = create_app({'workspace_directory': str(workspace / 'dashboard'), 'cache_directory': str(workspace / 'dashboard/live_ingestion'), 'desktop_workspace': True, 'vworld_prefetch_radius_m': 0,
                        'research_pin_file': str(workspace / 'dashboard/settings/research_pin.json'), 'celestrak_enabled': False, 'opensky_enabled': False}, sources=())
    return local_portal(inner, workspace, PORT)


class Browser:
    """Keeps its cookies, as a browser does."""

    def __init__(self, s, name):
        self.s, self.name, self.cookies = s, name, {}

    async def ask(self, method, path, label='', headers=None, **named):
        given = {'cookie': '; '.join(f'{key}={value}' for key, value in self.cookies.items()) or None, **(headers or {})}
        answer = await self.s.ask(method, path, headers=given, label=f'{self.name} {label}'.strip(), **named)
        for key, value in answer.headers:
            if key == 'set-cookie':
                name, _, rest = value.partition('=')
                kept = rest.partition(';')[0]
                if 'max-age=0' in value.lower() or not kept.strip('"'):
                    self.cookies.pop(name, None)
                else:
                    self.cookies[name] = kept
        return answer

    async def get(self, path, **named):
        return await self.ask('GET', path, **named)

    async def post(self, path, form=None, **named):
        return await self.ask('POST', path, form=form, **named)


async def story(s):
    nobody = Browser(s, 'nobody')
    for path in ('/healthz', '/favicon.ico', '/account/login', '/account/join', '/account/forgot', '/account/password', '/account', '/', '/api/health', '/account/monitor', '/account/monitor.js', '/account/administration.js',
                 '/view/frame_probe.js', f'{AT}/session', f'{AT}/performance', f'{AT}/flight-log', f'{AT}/admin/overview', '/api/v1/runtime', '/api/v1/solutions', '/account/none'):
        await nobody.get(path)
    await nobody.get('/account/login', headers={'host': 'elsewhere:80'}, label='by another name')
    await nobody.post('/account/login', {'username': 'x', 'password': 'y'}, headers={'origin': 'http://elsewhere'}, label='from elsewhere')
    mail, password, other = 'pilot@example.test', 'story-pass-1!', 'story-pass-2!'
    member = Browser(s, 'member')
    form = {'name': 'Story Pilot', 'email': mail, 'password': password, 'confirm': password}
    for change in ({'email': 'no address'}, {'password': 'short', 'confirm': 'short'}, {'confirm': other}, {'name': ''}, {}, {}):
        await member.post('/account/join', {**form, **change}, label='joins')
    await member.post('/account/join', body=b'x' * 4097, headers={'content-type': 'application/x-www-form-urlencoded'}, label='too long')
    for username, word in ((mail, 'wrong'), ('nobody@example.test', password), ('', ''), (mail, password)):
        await member.post('/account/login', {'username': username, 'password': word}, label='signs in')
    for path in ('/account', '/account/login', f'{AT}/session', '/api/health', '/', '/openapi.json', '/api/v1/solutions', '/account/monitor', '/account/administration.js', f'{AT}/admin/members', f'{AT}/flight-log/status', f'{AT}/flight-log',
                 '/view/frame_probe.js', '/api/v1/runtime'):
        await member.get(path, loose={**LOAD, 'usage': LOAD['cpu']})
    room = {'x-aerodt-workspace': 't0'}
    visit = await member.post('/api/v1/runtime/workspace', headers=room, label='a work space')
    s.note('headers of a work space', sorted(name for name, _ in visit.headers))
    await member.get('/api/health', headers=room, label='its work space')
    await member.get(f'{AT}/session', label='with a work space')
    await member.ask('DELETE', '/api/v1/runtime/workspace', headers=room, label='by its number')
    slots = (await member.get(f'{AT}/session', keep=False)).json['slots']
    await member.ask('DELETE', '/api/v1/runtime/workspace', headers={'x-aerodt-workspace': slots[0]['handle'] if slots else 'none'}, label='given back')
    await member.get(f'{AT}/session', label='given back')
    await member.post('/api/v1/runtime/workspace', headers={'x-aerodt-workspace': '../x'}, label='a wrong name')
    for sample in (SAMPLE, {**SAMPLE, 'fps': True}, {**SAMPLE, 'page': 'not a tab'}, {'version': 1}):
        await member.post(f'{AT}/performance', json=sample, label='reports')
        await s.wait(3)
    display = await s.socket('/ws/display', 'member', headers={'cookie': '; '.join(f'{key}={value}' for key, value in member.cookies.items())})
    await display.close()
    await member.post('/account/logout')
    await member.get(f'{AT}/session', label='signed out')
    # a forgotten password: the developer's mail box shows the word that opens once
    page = await member.post('/account/forgot', {'email': mail})
    await member.post('/account/forgot', {'email': 'nobody@example.test'})
    found = re.search(r'<output>([^<]+)</output>', page.text)
    s.note('a word that opens once', bool(found))
    if found:
        await member.post('/account/login', {'username': mail, 'password': found.group(1)}, label='with the word')
        await member.get('/account/password', label='with the word')
        await member.post('/account/password', {'password': 'short', 'confirm': 'short'})
        await member.post('/account/password', {'password': other, 'confirm': other})
        await member.post('/account/login', {'username': mail, 'password': password}, label='the old password')
        await member.post('/account/login', {'username': mail, 'password': other}, label='the new password')
    # the developer of this computer
    developer = Browser(s, 'developer')
    await developer.post('/account/developer')
    await developer.post('/account/developer', client='10.0.0.7', label='from another computer')
    for path in ('/account', f'{AT}/session', '/account/monitor', '/account/monitor.js', '/account/monitor.css', '/api/health', f'{AT}/admin/overview', '/api/v1/runtime'):
        await developer.get(path, loose={**LOAD, 'usage': LOAD['cpu']})
    seen = (await developer.get(f'{AT}/performance', loose=LOAD)).json
    for visit in seen.get('connections', [])[:2]:
        await developer.get(f'{AT}/performance?id={visit["id"]}', loose=LOAD)
    await developer.get(f'{AT}/performance?id=none', loose=LOAD)
    # the master
    from server.simulation_host.provision import new_credentials
    chief, word = 'chief@example.test', 'story-chief-1!'
    s.note('a master', bool(s.app.access.members.enroll(chief, 'Chief', new_credentials(word), master=True)))
    master, admin = Browser(s, 'master'), {'x-aerodt-admin': '1'}
    await master.post('/account/login', {'username': chief, 'password': word}, label='signs in')
    for path in ('/account/monitor', '/account/administration.js', '/account/administration.css', f'{AT}/session', f'{AT}/admin/overview', f'{AT}/admin/none', f'{AT}/admin/members?x=1'):
        await master.get(path, loose=LOAD)
    rows = {row['email']: row for row in (await master.get(f'{AT}/admin/members')).json['accounts']}
    await master.post(f'{AT}/admin/members', {'current': word}, headers=admin)
    await master.post(f'{AT}/admin/check')
    await master.post(f'{AT}/admin/check', headers=admin)
    providers = (await master.get(f'{AT}/admin/providers')).json['providers']
    versioned = {**admin, 'x-aerodt-revision': providers['vworld']['revision']}
    for change, headers in (({'provider': 'none'}, versioned), ({'current': 'wrong'}, versioned), ({'value': 'two words'}, versioned), ({}, admin), ({}, versioned), ({}, versioned)):
        await master.post(f'{AT}/admin/providers', {'provider': 'vworld', 'current': word, 'value': 'made-for-this-story', **change}, headers=headers)
    await master.get(f'{AT}/admin/providers', label='changed')
    await s.wait(61)
    gone = {'current': word, 'email': mail, 'revision': rows[mail]['revision']}
    for change, headers in (({}, None), ({'current': 'wrong'}, admin), ({'revision': 'old'}, admin), ({'email': chief}, admin), ({}, admin), ({}, admin)):
        await master.post(f'{AT}/admin/delete', {**gone, **change}, headers=headers)
    await master.get(f'{AT}/admin/members', label='one gone')
    await member.get(f'{AT}/session', label='whose account is gone')
    await s.wait(61)
    for change in ({'password': 'short', 'confirm': 'short'}, {'confirm': 'other'}, {}):
        await master.post(f'{AT}/admin/password', {'current': word, 'password': 'story-chief-2!', 'confirm': 'story-chief-2!', **change}, headers=admin)
    await master.get(f'{AT}/admin/members', label='with the old visit')
    for count in range(8):
        await nobody.post('/account/login', {'username': chief, 'password': 'wrong'}, label='again and again')
    await s.wait(9 * 3600)
    await developer.get(f'{AT}/session', label='long after')
