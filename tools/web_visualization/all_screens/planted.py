"""Mistakes put into a running program on purpose: does the tour notice them?

    python tools/web_visualization/all_screens/tour.py --plant all --name planted      walks only the scenes that show the mistakes
    python ... tour.py --plant 'the day does not pause' --name planted

The exit code is 0 when each of them was noticed. No file of the program is changed: a calculation is wrapped when its module has been
loaded, a page file is changed on its way to the browser. The mistakes of a run are all in the server at the same time, so no two may sit
in one function; each names the scene that shows it, and what a report about it must contain.
"""
import re

UAM = 'solutions/aam/integrated_operations/ui/'
CONSOLE = 'console.js'  # of the Physical UAM server, a process of its own


class Page:
    """A page file reaches the browser with other words in it."""

    def __init__(self, scene, shows, path, old, new):
        self.scene, self.shows, self.path, self.old, self.new = scene, shows, path, old, new


class Calculation:
    """A mistake of tests/native_parity/answers_planted.py, or one of the same kind."""

    def __init__(self, scene, shows, name, *own):
        self.scene, self.shows, self.name, self.own = scene, shows, name, own


def last(value):
    from tests.native_parity import answers_planted
    return answers_planted.last_number(value)


HANGAR = 'solutions.aam.aircraft_analysis.hangar'
PLANTS = {
    # a result other by one part in a million
    'planned flight, one number': Calculation('single.plan', r'^(single|fleet)', 'planned flight, one number'),
    'plan of a timetable, one number': Calculation('fleet.review', r'^fleet', 'plan of a timetable, one number'),
    'deck analysis, one number': Calculation('vertisim.analyze', r'^vertisim|operations', 'deck analysis, one number'),
    'radio coverage, one number': Calculation('commsim.analyze', r'^commsim', 'radio coverage, one number'),
    'rules of the traffic manager, one number': Calculation('psusim.analyze', r'^psusim|rules', 'rules of the traffic manager, one number'),
    'orbit design, one number': Calculation('sat.orbit_design', r'^(sat|orbit)', 'orbit design, one number'),
    'a trial of an aircraft, one number': Calculation('lab.trial', r'^(lab|tun)', '', HANGAR, 'Hangar.compute', last),
    'report of a flown day, one number': Calculation('results.overview', r'^results', 'flown day, report, one number'),
    # two rows changed over
    'traffic analysis, two rows': Calculation('trafficsim.analyze', r'^(trafficsim|traffic)', 'traffic analysis, two rows'),
    'timetable of a deck, two rows': Calculation('roles.vertiport', r'^roles', 'timetable of a deck, two rows'),
    'satellite missions, two rows': Calculation('sat.missions', r'^sat|missions', 'satellite missions, two rows'),
    # a field left out, a bit of a file
    'a card of a learned model left out': Calculation('landing.scene', r'^landing', 'a card of a learned model left out'),
    'one bit of a page of heights': Calculation('map.terrain', r'^map|layers', 'one bit of a page of heights'),
    # a page that raises an error
    'the page of the signals raises an error': Page('drone.signals', r'^drone\.signals', 'solutions/aam/flight_simulation/ui/vdt_instruments.js',
                                                    '  signals(){\n', "  signals(){throw Error('planted');\n"),
    'the options of a page fail': Calculation('commsim.map', r'^commsim', 'the options of a page fail'),
    # a button, a key that does nothing
    'the day does not pause': Calculation('day.play', r'^day', 'the day does not pause'),
    'a work space that is not given back': Calculation('account.workspace_return', r'^account', 'a work space that is not given back'),
    'light and dark do not change': Page('home.theme', r'^home\.theme', 'platform/web/app.js', "onclick=()=>{toggleTheme();paintThemeToggle();}", 'onclick=()=>{}'),
    'a point of a design is not taken back': Page('adesign.undo', r'^adesign\.undo', 'solutions/aam/aircraft_design/ui/designer.js',
                                                  'if(target&&!target.disabled)', "if(target&&!target.disabled&&target.dataset.do!=='undo')"),
    'E does not turn the aircraft': Page('manual.fly', r'^manual', UAM + 'cockpit/manual_flight_input.js', "'KeyQ','KeyE',", "'KeyQ',"),
    'V does not record': Page('drone.record', r'^drone\.record', 'solutions/aam/flight_simulation/ui/drone_studio.js', 'consume(); this.toggleRecording();', 'consume();'),
    'the panels of the studio stay': Page('cinema.hide', r'^cinema\.hide', 'solutions/cinema/studio/ui/model_gallery_studio.js',
                                          'this.panels.root.hidden=this.panels.group.hidden=hidden;', 'this.panels.group.hidden=hidden;'),
    'a link of the map that stays': Calculation('design.routes', r'^design', 'a link of the map that stays'),
    'pause of the console': Page('physical.run', r'^physical', CONSOLE, "b.onclick=()=>control(b.dataset.action);", 'b.onclick=()=>{};'),
}


def plant(chosen):
    """Puts the mistakes into this process; those of page files are returned, for `other_pages`."""
    import sys

    if not chosen:
        return []
    from tests.native_parity import answers_planted
    from tests.native_parity.server_answers_planted import After
    work, pages = {}, []
    for name in chosen:
        mistake = PLANTS[name]
        if isinstance(mistake, Page):
            pages.append(mistake)
            continue
        source = answers_planted.PLANTS[mistake.name] if not mistake.own else answers_planted.Plant('', *mistake.own)
        for module, put in source.work().items():
            if module in sys.modules:
                put(sys.modules[module])
            else:
                earlier = work.get(module)
                work[module] = put if earlier is None else lambda loaded, a=earlier, b=put: (a(loaded), b(loaded))
    sys.meta_path.insert(0, After(work))
    return pages


def other_pages(program, pages):
    if not pages:
        return program

    async def serve(scope, receive, send):
        wanted = [page for page in pages if scope['type'] == 'http' and page.path in scope['path']]
        if not wanted:
            return await program(scope, receive, send)
        head, body = {}, []

        async def say(message):
            if message['type'] == 'http.response.start':
                head.update(message)
                return
            body.append(message.get('body', b''))
            if message.get('more_body'):
                return
            text = b''.join(body)
            for page in wanted:
                if page.old.encode() not in text:
                    print(f'planted: {page.old!r} does not stand in {scope["path"]}', flush=True)
                text = text.replace(page.old.encode(), page.new.encode(), 1)
            keep = [(key, value) for key, value in head['headers'] if key.lower() not in (b'content-length', b'etag', b'last-modified', b'cache-control')]
            await send({**head, 'headers': [*keep, (b'content-length', str(len(text)).encode()), (b'cache-control', b'no-store')]})
            await send({'type': 'http.response.body', 'body': text})
        # The whole file, not packed and not 'unchanged since'.
        plain = [(key, value) for key, value in scope['headers'] if key.lower() not in (b'accept-encoding', b'if-none-match', b'if-modified-since', b'range')]
        await program({**scope, 'headers': plain}, receive, say)
    serve.notice = getattr(program, 'notice', None)
    return serve


def verdict(result, wanted):
    """{name of a mistake: the line of the report that shows it, or ''}."""
    found = {}
    for name in wanted:
        mistake, lines = PLANTS[name], []
        for row in result['functions']:
            lines += [f'{row["id"]}: {line}' for key, value in row.items() if key == 'differs' or key.endswith('_failed') for line in value
                      if not key.startswith('old')]
        lines += [f'{scene}: {line}' for scene, items in result['answers'].items() for line in items]
        found[name] = next((line for line in lines if re.search(mistake.shows, line)), '')
    return found
