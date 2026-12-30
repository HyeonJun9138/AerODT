"""communication/python/manual_runtime.py: the compiled aircraft of a cockpit.

A case opens a library (also some that are none), puts the aircraft on the ground and does one thing after the other with it:
steps of every length with every stick, goals, decks, wind, every reader, and requests that make no sense. What each of them
answers is compared, down to the last bit of the state after every step.

The record for test_recorded.py is made of short flights and without their numbers: it has to stay true when an aircraft model
is built anew. What it keeps is every refusal, its words, and what kind of answer there is.

Different from the reference on purpose since 26 December 2026: flights by hand that come back from the wing to the rotors
(platform/server/uam_flight_runner/manual_bridge.cpp, docs/adr/20261226_aam_room.md). They no longer fall at the end of the
way back and always come to a stop. compare.py shows some of them, from the way back on; everything before it, and every
flight on the rotors, is the same to the last bit.

And since 30 December 2026 the stick is followed within .18 s and no longer within .45 s (docs/adr/20261230_hand_flight_clock.md):
every flight with roll, pitch or yaw goes another way than the reference from the first such step on.

Since 31 December 2026 hand-flown wing control uses a bounded course-relative demand, model-specific
response and the KP-2A lift motor schedule (docs/adr/20261231_manual_wing_control.md). The wire
format and the legacy manual aircraft are unchanged.
"""
import math
import os

STRICT_NUMBERS = True  # the page and the log get the state and the measurements as they are

BUILT = 'data/workspace/build/aerodt/windows-release/bin'
MODELS = ('v12', 'conventional1600', 'front_tiltrotor_operational', 'joby_tiltrotor', 'amvlab_tiltrotor', 'kp2a_tiltrotor')
WIND_MODELS = ('conventional1600', 'joby_tiltrotor', 'amvlab_tiltrotor')  # with libraries that take another wind in flight
OPTIONAL = ('create_weather_v1', 'guidance', 'operating_speed', 'collective', 'control_surfaces', 'actuator_observation_v1')
NOTHING = (math.nan, math.inf, -math.inf)
FAIR = dict(version=1, temperature_c=15., pressure_hpa=1013.25, wind_north_mps=3., wind_east_mps=-2, rain_mm_h=0, snow_water_mm_h=0.)
READERS = (('collective',), ('control_surfaces',), ('actuator_observation',))
FOR_THE_RECORD = os.environ.get('PARITY_REAL') == 'off'
FIELD = ([[-100, -100], [100, -100], [100, 100], [-100, 100]], 0)


def library(model, bundle='', without=()):
    return dict(model=model, bundle=bundle, without=without)


def flight(where, *steps, yaw=0, weather=None):
    return dict(kind='flight', library=where, yaw=yaw, weather=weather, steps=list(steps))


def step(*stick, **more):
    return ('step', *stick, more) if more else ('step', *stick)


def cases(rng, count):
    yield from files()
    if not FOR_THE_RECORD:  # nothing but numbers
        yield from on_the_wing()
    yield from refused()
    while True:
        yield some_flight(rng)


def files():
    for name in (None, '', 'missing.dll', 'text.dll', 'folder', 'aerodt_uam_pilot_v9.dll', 'kernel32.dll'):
        for way in ('path', 'text', 'environment', 'both'):
            yield dict(kind='file', name=name, way=way)
    for model in MODELS:
        yield dict(kind='file', name=f'vehicle_models/aerodt_uam_manual_{model}.dll', way='text')
    # A build in which one function is missing.
    for name in ('error', 'create', 'step_v2', 'destroy', 'surface', 'deck'):
        yield flight(library('v12', without=(name,)))


def on_the_wing():
    """High enough to tilt the rotors: only there a goal, an operating speed and `wing` make a difference."""
    plain, high, forward = library('conventional1600'), [step(.36, steps=25)]*90, [step(1, 0, 0, True, 25)]*60
    yield flight(plain, *high, *forward*2, *[step(.5, steps=25)]*20, *READERS)  # a step that does not say `wing` is one on the rotors
    for speed in (6, 11.):  # reached within these twelve seconds
        yield flight(plain, ('operating_speed', speed), *high, *forward*2, *READERS)
    for goal in ({'speed': 40}, {'heading': 30, 'speed': 40}, {'down': -80, 'speed': 40}):  # what it does not say is 0
        yield flight(plain, *high, ('guidance', True, goal), *forward, ('guidance', False), *forward[:20], *READERS)
    # A height shows within the last six metres before it, so the goal that names none is flown down to the ground.
    yield flight(plain, *[step(.36, steps=25)]*65, ('guidance', True, {'speed': 40}), *[step(1, 0, 0, True, 25)]*145, *READERS)
    for goal in ((120, -80, 44), (-90., -10.5, 60.)):
        for name in ('command', 'command_in_python'):
            yield flight(plain, *high, *[(name, dict(throttle=1, flight_mode='fixed_wing', guidance=goal), 25)]*60,
                         *[(name, dict(throttle=.8, roll=.1, pitch=-.1, yaw=.2, flight_mode='fixed_wing'), 25)]*20, (name, dict(throttle=.5)), *READERS)


def refused():
    """What the library or this module says no to, and that the flight goes on afterwards as if nothing had been asked."""
    plain, windy = library('conventional1600'), library('conventional1600', 'practice_wind_v1')
    knows_weather, old = library('joby_tiltrotor', 'flight_weather_v1'), library('v12', without=OPTIONAL)
    up = [step(.36, steps=25)]*(2 if FOR_THE_RECORD else 20)
    for wrong in (dict(steps=-1), dict(steps=26), dict(steps=0), dict(steps=25), dict(steps=True), dict(steps=2.), dict(steps=None),
                  dict(throttle=-.1), dict(throttle=1.0001), dict(throttle=-0.), dict(throttle=1), dict(throttle=None), dict(throttle='1'),
                  dict(roll=-1.01), dict(roll=1), dict(pitch=1.01), dict(pitch=-1), dict(yaw=2), dict(yaw=True),
                  dict(wing=.5), dict(wing=2), dict(wing=1), dict(wing=0.), dict(wing=True),
                  *(dict([(name, value)]) for name in ('throttle', 'roll', 'pitch', 'wing', 'yaw') for value in NOTHING)):
        yield flight(plain, *up, step(.36, .1, -.1, False, 3, .2), step(**wrong), *READERS, step(.36))
    for request in (('guidance', True, 0, 0, 0), ('guidance', True), ('guidance', False), ('guidance', True, 90, -30, 50), ('guidance', True, 90., -30., -1),
                    ('guidance', True, 0, 20000, 1), ('guidance', True, 0, 20000.1, 1), ('guidance', False, 0, -20001, 0), ('guidance', 1, 725, -30, 60),
                    ('guidance', 0, 0, 0, 0), ('guidance', True, None, 0, 1), ('guidance', True, 'x', 0, 1),
                    *(('guidance', on, *(value if at == place else 1 for at in range(3))) for on in (True, False) for place in range(3) for value in NOTHING),
                    ('guidance', True, {'heading': 20, 'down': -15, 'speed': 40}),
                    ('operating_speed', 0), ('operating_speed', -1.), ('operating_speed', 60), ('operating_speed', 1e-9), ('operating_speed', None),
                    *(('operating_speed', value) for value in NOTHING),
                    ('surface', 0), ('surface', 5.), ('surface', -20000), ('surface', 20000.01), ('surface', None), *(('surface', value) for value in NOTHING),
                    ('set_wind', (1, 2., 0.)), ('set_wind', (1, 2)), ('set_wind', (1, 2, 3., 4.)), ('set_wind', None), ('set_wind', [0, 0, 0]),
                    ('set_wind', (NOTHING[0], 0, 0)), ('set_wind', (0, NOTHING[1], 0)), ('set_wind', (0, 0, NOTHING[2]))):
        for where in (plain, windy, old):
            if where is not old or not any(value is None or isinstance(value, str) for value in request[1:]):  # it would refuse any value
                yield flight(where, *up, request, step(.36, steps=25), step(.5, 0, .5, True, 25), *READERS)
    ring = [(100*math.cos(at), 100*math.sin(at)) for at in (0, 2, 4)]
    around = [(100*math.cos(at/300), 100*math.sin(at/300)) for at in range(257)]
    for points, down in ((ring, 0), (ring[:2], 0), ([], 0), (around, 1.), (around[:256], 1.), ([(1,), (2, 3), (4, 5)], 0), ([(1, 2, 3)]*3, 0),
                         ([[1, 2, 3], [4], [5, 6]], 0), ([(1e6, 0), (0, 1e6), (0, 0)], 0), ([(1.1e6, 0), (0, 1), (0, 0)], 0),
                         ([(0, 0), (0, -1.1e6), (0, 1)], 0), ([(0, NOTHING[0]), (0, 1), (1, 1)], 0), (ring, NOTHING[1]), (ring, 20001), (ring, -20000),
                         (ring, None), ([(0, None), (0, 1), (1, 1)], 0), ([1, 2, 3], 0), (None, 0), (tuple(map(tuple, FIELD[0])), -1), (FIELD[0], 0)):
        yield flight(plain, ('deck', points, down), *up, *[step(0, steps=25)]*len(up)*2, *READERS)
    yield flight(plain, *[('deck', FIELD[0], number/4) for number in range(130)], *up)
    for where in (plain, windy, old, knows_weather):
        for before in ([], [step(.36, steps=25), *READERS], [step(steps=30)]):
            yield flight(where, *before, ('close',), ('close',), step(), step(steps=0), *READERS, ('guidance', False), ('guidance', True, 0, 0, 1),
                         ('operating_speed', 50), ('surface', 0), ('deck', *FIELD), ('set_wind', (0, 0, 0)), ('command', dict(throttle=0)))
        yield flight(where, *READERS, step(steps=0), *READERS, step(steps=1), *READERS)
        for yaw in (0, 0., 90, -45.5, 359.999, 725., 1e9, True, None, 'x', *NOTHING):
            yield flight(where, step(steps=0), step(steps=1), step(.36, steps=25), yaw=yaw)
        for weather in (FAIR, {}, {**FAIR, 'version': 2}, {**FAIR, 'temperature_c': None}, {**FAIR, 'temperature_c': 'x'}, {**FAIR, 'pressure_hpa': 10},
                        {**FAIR, 'wind_north_mps': NOTHING[0]}, {**FAIR, 'wind_north_mps': 80}, {**FAIR, 'more': 1}, {**FAIR, 'rain_mm_h': 40},
                        {**FAIR, 'snow_water_mm_h': 3}, {**FAIR, 'rain_mm_h': True}, {key: FAIR[key] for key in list(FAIR)[:-1]}, 'x', []):
            yield flight(where, *up, ('set_wind', (1., 0., 0.)), step(.2), *READERS, weather=weather)
    # Commands of a pilot: with a goal, without one, with a library that follows none, and something else in place of a command.
    for where in (plain, old):
        for command in (dict(throttle=.4), dict(throttle=.4, roll=.2, pitch=-.3, yaw=.4), dict(throttle=1, flight_mode='fixed_wing'),
                        dict(throttle=.4, guidance=(120, -80, 44)), dict(throttle=.4, guidance=(-90., 0, 0)), dict(throttle=2), None):
            for name in ('command', 'command_in_python'):
                yield flight(where, *up, (name, command), (name, command, 25), (name, command, 26), step(.36), *READERS)
    # Blown out of what the model covers: from then on it has to be made anew.
    yield flight(windy, *up, ('set_wind', (4000., 0., 0.)), *[step(.36, steps=25)]*60, *READERS, ('surface', 0), step(), ('close',), step())


def some_flight(rng):
    """A flight by hand: up, about, perhaps on the wing, perhaps with a goal, down again; now and then something else."""
    kind = rng.random()
    if kind < .2:
        where = library(rng.choice(MODELS[1:]), 'flight_weather_v1')
    elif kind < .45:
        where = library(rng.choice(WIND_MODELS), 'practice_wind_v1')
    else:
        where = library(rng.choice(MODELS))
    if rng.random() < .1:
        where['without'] = tuple(name for name in OPTIONAL if rng.random() < .5)
    weather = None
    if rng.random() < (.6 if kind < .2 else .02):
        speed, towards = rng.uniform(0, 11.9), rng.uniform(0, 2*math.pi)
        weather = {**FAIR, 'temperature_c': rng.uniform(-20, 38), 'pressure_hpa': rng.uniform(970, 1035), 'wind_north_mps': speed*math.cos(towards),
                   'wind_east_mps': speed*math.sin(towards), 'rain_mm_h': rng.choice((0, rng.uniform(0, 60))),
                   'snow_water_mm_h': rng.choice((0, rng.uniform(0, 10)))}

    def stick(size):
        return rng.choice((0, 0, 0., rng.uniform(-size, size)))

    steps = []
    if rng.random() < .5:
        steps.append(('operating_speed', rng.uniform(35, 95)))
    if rng.random() < .6:
        steps.append(('surface', rng.choice((0, rng.uniform(0, 40)))))
        for _ in range(rng.choice((0, 1, 3))):
            north, east, size = rng.uniform(-60, 60), rng.uniform(-60, 60), rng.uniform(5, 80)
            steps.append(('deck', [(north-size, east-size), (north+size, east-size), (north+size, east+size), (north-size, east+size)], rng.uniform(-6, 0)))
    legs = [(rng.choice((0, 4, 12)), lambda: step(rng.choice((0, .05, .1)), stick(1), stick(1), False, rng.choice((1, 12, 25)), stick(1))),
            (rng.choice((0, 15, 40)), lambda: step(rng.choice((.36, .2, .5)), stick(.3), stick(.3), False, 25, stick(.3)))]
    if rng.random() < .15:
        # On the wing, sometimes with a goal and another one, as the autopilot of a cockpit gives them step by step.
        legs.append((rng.choice((30, 200)), lambda: step(1, stick(.1), stick(.1), True, 25, stick(.1))))
        if rng.random() < .6:
            heading, down, speed = rng.uniform(-360, 720), rng.uniform(-300, -20), rng.uniform(26, 80)
            legs.append((rng.choice((20, 80)), lambda: ('command', dict(throttle=1, flight_mode='fixed_wing', guidance=(heading+rng.uniform(-3, 3), down, speed)),
                                                         rng.choice((12, 25)))))
            legs.append((1, lambda: ('guidance', False)))
        legs.append((40, lambda: step(rng.uniform(.1, .5), stick(.2), stick(.2), rng.random() < .3, 25)))
    legs += [(rng.choice((0, 15, 40)), lambda: step(rng.uniform(0, 1), stick(1), stick(1), rng.random() < .2, rng.choice((1, 12, 25)), yaw=stick(1))),
             (rng.choice((0, 20, 20, 150)), lambda: step(rng.choice((0, .07)), steps=25))]
    for length, make in legs:
        for _ in range(length):
            steps.append(make())
            if rng.random() < .12:
                steps.append(rng.choice((*READERS, *READERS, *READERS, step(steps=0), ('set_wind', tuple(rng.gauss(0, 5) for _ in range(3))),
                                         ('guidance', True, rng.uniform(0, 360), rng.uniform(-200, 0), rng.uniform(1, 80)), ('guidance', False),
                                         ('operating_speed', rng.uniform(1, 95)), ('surface', rng.uniform(-3, 30)),
                                         ('command', dict(throttle=rng.random(), roll=stick(1), pitch=stick(1), yaw=stick(1)), rng.choice((0, 1, 12))))))
    return flight(where, *steps, yaw=rng.choice((0, rng.uniform(-180, 360))), weather=weather)


def told(error):
    """What a caller gets to know. The words about a value of the wrong kind are the interpreter's own, except where the runtime asks for a
    command, and those about a file no system can load the system's."""
    import ctypes
    if isinstance(error, (TypeError, ctypes.ArgumentError)) and str(error) != 'PilotVehicleCommand required':
        return 'TypeError'
    return type(error).__name__, str(error).replace(os.getcwd(), '<root>'), getattr(error, 'winerror', None)


WIND = 'set_wind_v1'


def offers_wind(data):
    """Whether this library lets the wind change in flight. The delivered ones do so only in the folder of the practice."""
    return f'\0aerodt_manual_{WIND}\0'.encode() in data


def file_of(where):
    """The file of a library. An older build is a copy in which the functions it does not have carry other names."""
    import hashlib
    from pathlib import Path
    import tempfile
    folder = Path.cwd()/BUILT/'vehicle_models'
    # The old program has the libraries for wind and weather in folders of their own.
    path = (folder/where['bundle'] if (folder/where['bundle']).is_dir() else folder)/f"aerodt_uam_manual_{where['model']}.dll"
    without, data = tuple(where['without']), path.read_bytes()
    if where['bundle'] != 'practice_wind_v1' and offers_wind(data) and WIND not in without:
        without += (WIND,)  # a library of a later build: it flies the same way, and the cases are those of the delivered one
    if not without:
        return path
    for name in without:
        text = f'aerodt_manual_{name}'.encode()
        assert data.count(b'\0'+text+b'\0') == 1
        data = data.replace(b'\0'+text+b'\0', b'\0'+text[:-1]+bytes([text[-1]+1])+b'\0')  # the names stay in order
    # A loaded library cannot be removed, so the copies stay and are used again.
    copy = Path(tempfile.gettempdir())/'aerodt_older_libraries'/(hashlib.sha256(data).hexdigest()[:16]+'.dll')
    if not copy.is_file():
        copy.parent.mkdir(exist_ok=True)
        part = copy.with_suffix(f'.{os.getpid()}')
        part.write_bytes(data)
        try:
            os.replace(part, copy)
        except PermissionError:  # another process has made it meanwhile and flies with it
            part.unlink()
    return copy


def kept(answer):
    return answer if answer is None or not FOR_THE_RECORD else (type(answer).__name__, len(answer) if isinstance(answer, (list, tuple)) else None)


def opened(make):
    try:
        runtime = make()
    except Exception as error:  # noqa: BLE001 - an error is an answer too
        return told(error)
    try:
        path = runtime.path if hasattr(runtime, 'path') else runtime.lib._name
        return os.path.relpath(path).replace('\\', '/'), kept(runtime.step(steps=1)), bool(runtime.guidance_writer), runtime.live_wind == offers_wind(open(path, 'rb').read())
    finally:
        runtime.close()


def open_file(case):
    from pathlib import Path
    from communication.python.manual_runtime import ManualRuntime
    built, name, way = Path.cwd()/BUILT, case['name'], case['way']
    path = {'text.dll': Path.cwd()/'models/flight_plan.py', 'folder': built, 'kernel32.dll': name}.get(name, name and built/name)
    usual = built/'vehicle_models/aerodt_uam_manual_v12.dll'
    before = os.environ.pop('AERODT_UAM_MANUAL_LIBRARY', None)
    try:
        if way in ('environment', 'both'):
            os.environ['AERODT_UAM_MANUAL_LIBRARY'] = str(path or '')
        if way == 'environment':
            return opened(ManualRuntime), opened(lambda: ManualRuntime(30., flight_weather=None))
        if way == 'both':
            return opened(lambda: ManualRuntime(0, usual))
        relative = os.path.relpath(path) if isinstance(path, Path) else path
        return opened(lambda: ManualRuntime(path=path if way == 'path' else path and str(path))), opened(lambda: ManualRuntime(0, relative))
    finally:
        os.environ.pop('AERODT_UAM_MANUAL_LIBRARY', None)
        if before is not None:
            os.environ['AERODT_UAM_MANUAL_LIBRARY'] = before


def command_of(values):
    from engine.contracts.pilot_vehicle import PilotGuidanceGoal, PilotVehicleCommand
    if values is None:
        return {'throttle': .4}
    goal = values.get('guidance')
    return PilotVehicleCommand(**{**dict(command_id='run:pilot-command:1', pilot_id='P1', vehicle_id='A1', source='manual', sequence=1, issued_at_s=0.,
                                         expires_at_s=1., roll=0, pitch=0, yaw=0, flight_mode='multirotor'), **values,
                                  'guidance': goal and PilotGuidanceGoal(*goal)})


def answer(runtime, name, given):
    named = given.pop() if given and isinstance(given[-1], dict) and not name.startswith('command') else {}
    if name.startswith('command'):
        command = command_of(given[0])
        # A cockpit in C++ hands the whole command over at once; the answers are those of the two calls Python makes of it.
        if name == 'command' and given[0] is not None:
            return getattr(runtime, 'fly', runtime.apply_pilot_command)(command, *given[1:])
        return runtime.apply_pilot_command(command, *given[1:])
    return getattr(runtime, name)(*given, **named)


def run(case):
    from communication.python.manual_runtime import ManualRuntime
    if case['kind'] == 'file':
        return open_file(case)
    path, more = file_of(case['library']), {} if case['weather'] is None else {'flight_weather': case['weather']}
    # A library keeps the words of its last refusal, and a runtime that is closed answers with them. So every case begins with the
    # same refusal: what it answers must not depend on the cases before it, or mutate.py takes every change for noticed.
    try:
        ManualRuntime(math.nan, path).close()
    except Exception:  # noqa: BLE001
        pass
    try:
        runtime = ManualRuntime(case['yaw'], path, **more)
    except Exception as error:  # noqa: BLE001
        return told(error)
    answers = [bool(runtime.guidance_writer), runtime.live_wind]
    try:
        for name, *given in case['steps']:
            try:
                answers.append(kept(answer(runtime, name, given)))
            except Exception as error:  # noqa: BLE001
                answers.append(told(error))
    finally:
        runtime.close()
    return answers
