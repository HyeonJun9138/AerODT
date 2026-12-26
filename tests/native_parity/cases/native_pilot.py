"""communication/python/native_pilot.py: the flight libraries and one flight in them.

A case opens a library (also some that are none), makes a flight and does one thing after the other with it: steps of every
length, holds, another heading or another end of the route, every reader, and requests that make no sense. What each of them
answers is compared, down to the last bit of the state after every step.

The record for test_recorded.py is made without the numbers of a flight: it has to stay true when an aircraft model is built anew.
"""
import math
import os
import weakref

FOR_THE_RECORD = os.environ.get('PARITY_REAL') == 'off'
MODELS = ('v9', 'conventional1600', 'front_tiltrotor', 'front_tiltrotor_operational', 'joby_tiltrotor', 'amvlab_tiltrotor',
          'kp2a_tiltrotor', 'representative1600_h2')
BUILT = 'data/workspace/build/aerodt/windows-release/bin'
NOTHING = (float('nan'), float('inf'), -float('inf'))
NAMES = ('approach_brake_mps2', 'approach_gain', 'reverse_speed_mps', 'reverse_transition_s', 'reverse_margin_m', 'reverse_brake_span',
         'climb_rate_mps', 'descent_rate_mps', 'landing_rate_mps', 'hover_capture_m', 'hover_settle_s', 'descent_settle_s',
         'hold_speed_mps', 'wing_stall_mps', 'wing_recover_mps', 'approach_horizontal_speed_mps', 'wing_altitude_gain')
USUAL = (.7, .35, 8., 20., 100., True, 8., 2.54, 1.2, .6, 1., 1., 8., 23., 26., 10., .7)
FUNCTIONS = ('error', 'create', 'create_tuned', 'create_weather_v1', 'step', 'destroy', 'control_surfaces', 'actuator_observation_v1',
             'waypoint_start_v1', 'traffic', 'set_landing_yaw', 'guidance_status', 'replace_arrival')
# What a library says when one of its functions fails, which the present ones do only after a divergence.
BREAKABLE = ('step', 'step', 'traffic', 'set_landing_yaw', 'replace_arrival')
WORDS = (b'flight diverged beyond guidance envelope', '비행 중단'.encode(), b'', None)
OPTIONAL = ('create_weather_v1', 'control_surfaces', 'actuator_observation_v1', 'waypoint_start_v1')


def told(error):
    """What a caller gets to know. The words of a TypeError are the interpreter's own."""
    return type(error).__name__, '' if isinstance(error, TypeError) else str(error)


def number(rng, low, high):
    value = rng.uniform(low, high)
    return round(value) if rng.random() < .15 else round(value, rng.choice((1, 3))) if rng.random() < .5 else value


def rules(rng):
    """The numbers an operator set: all of them, the first few, or some with gaps."""
    values = {name: value if isinstance(value, bool) or rng.random() < .6 else value * rng.uniform(.8, 1.25) for name, value in zip(NAMES, USUAL)}
    if rng.random() < .2:
        values['reverse_brake_span'] = rng.choice((True, False, 0, 1, 0.))
    if rng.random() < .3:
        values = dict(list(values.items())[:rng.randint(0, 17)])
    for _ in range(rng.choice((0, 0, 0, 1, 3))):
        values.pop(rng.choice(NAMES), None)
    if rng.random() < .2:
        values = dict(rng.sample(list(values.items()), len(values)), max_speed_mps=60., traffic_avoidance=True)
    return values


def flight(rng, short=False):
    """Up, out on the wing with some turns, down again: north, east, down, speed, on the wing, how near counts."""
    top, heading = -number(rng, 40, 160), rng.uniform(-math.pi, math.pi)
    north = east = 0.
    points = [(0, 0, -number(rng, 12, 40), number(rng, 1, 3), 0, number(rng, 2, 9))]
    if short and rng.random() < .1:
        return points
    if not short:
        for leg in range(rng.choice((1, 2, 2, 3, 5))):
            length = rng.uniform(300, 2600)
            north, east = north + length * math.cos(heading), east + length * math.sin(heading)
            points.append((north, east, top - rng.choice((0, 0, 30)), number(rng, 25, 62), 1, rng.choice((60, 100, 150., 8))))
            heading += rng.choice((0, 0, rng.uniform(-2.2, 2.2)))
        north, east = north + 1200 * math.cos(heading), east + 1200 * math.sin(heading)
        points.append((north, east, -number(rng, 25, 40), number(rng, 8, 30), 0, 150))
    points.append((north, east, rng.choice((0, 0, 0., -5)), number(rng, 1, 2), 0, number(rng, 2, 8)))
    if rng.random() < .3:
        points = [list(map(float, point)) for point in points]
    return points


def spoil(rng, points, tuning, yaw, landing):
    """One thing that makes no flight."""
    kind = rng.randrange(8)
    if kind == 0:
        points = []
    elif kind == 1:
        points = points[:-1] + [points[-1][:rng.choice((0, 3, 5))]]
    elif kind == 2:
        points = (points * 4097)[:rng.choice((4096, 4097, 4097, 5000))]
    elif kind == 3:
        row = list(points[rng.randrange(len(points))])
        row[rng.randrange(6)] = rng.choice(NOTHING)
        points = points + [row]
    elif kind == 4:
        yaw = rng.choice(NOTHING)
    elif kind == 5:
        landing = rng.choice(NOTHING)
    elif kind == 6:
        tuning = list(USUAL)
        tuning[rng.randrange(len(tuning))] = rng.choice(NOTHING)
    else:  # numbers the library itself refuses
        tuning = rng.choice(([-1.] * 17, [0.] * 17, [1e9] * 17, [.7] * 18, [.7] * 40, [0]))
    return points, tuning, yaw, landing


def weather(rng, may_be_wrong):
    speed, towards = rng.choice((0., rng.uniform(0, 11.9))), rng.uniform(0, 2 * math.pi)
    sample = dict(version=1, temperature_c=number(rng, -25, 40), pressure_hpa=number(rng, 960, 1040), wind_north_mps=speed * math.cos(towards),
                  wind_east_mps=speed * math.sin(towards), rain_mm_h=rng.choice((0, 0, number(rng, 0, 60))),
                  snow_water_mm_h=rng.choice((0, 0, number(rng, 0, 10))))
    if may_be_wrong and rng.random() < .1:
        sample[rng.choice(list(sample))] = rng.choice((None, 'x', 1e6, float('nan'), True, 2))
    if may_be_wrong and rng.random() < .05:
        sample.pop(rng.choice(list(sample)))
    return sample


def operations(rng, points, seconds, whole):
    """Steps until `seconds` have been flown, other requests between them, some after the end of the flight."""
    steps, flown, hold = [], 0., None
    usual = rng.choice((.2, .2, .2, .1, .02, .5, 1., 2.)) if not whole else rng.choice((1., 2.))
    while flown < seconds:
        draw = rng.random()
        if whole or draw < .72:
            step = usual if whole or rng.random() < .85 else rng.choice((0, 0., .004, .001, .0061, .25, 1, 2, 1.99999, rng.uniform(0, 1)))
            if not whole and rng.random() < .05:
                hold = None if hold else (rng.uniform(-300, 300), rng.uniform(-300, 300), -rng.uniform(20, 200))
            steps.append(('advance', step, hold))
            flown += max(step, .02)
        elif draw < .75:
            # A closed flight says so; it is not asked with something that is no number at the same time.
            wrong = (-1, -1e-9, 2.0001, 3, *NOTHING) if ('close',) in steps else (-1, -1e-9, 2.0001, 3, *NOTHING, None, '1')
            steps.append(('advance', rng.choice(wrong), None))
        elif draw < .77:
            steps.append(('advance', .02, rng.choice(((1., 2.), (1., 2., 3., 4.), (1., NOTHING[0], 3.), (), [0, 0, -30], (NOTHING[1], 0, 0)))))
        elif draw < .83:
            steps.append(('traffic', *rng.choice(((), (0, 1), (35., 1.), (0., .75), (80, .8), (12.5, .9), (-1, 1), (80.1, 1), (0, .7), (0, 1.1),
                                                   (NOTHING[0], 1.), (0., NOTHING[0])))))
        elif draw < .87:
            steps.append(('set_landing_yaw', rng.choice((0, 90., -45.5, 359.99, 720, *NOTHING, rng.uniform(-180, 180)))))
        elif draw < .92:
            steps.append(('waypoint_start_s', rng.choice((0, 0, 1, 1, 2, len(points) - 1, len(points), 4000, -1, 2**31 - 1, 2**31, 2**70, 1.5, 1., True, None))))
        elif draw < .97:
            first = rng.randint(1, len(points))
            if rng.random() < .7:  # another pad beside the first: the way down stays upright
                first, beside = max(1, len(points) - 2), (rng.uniform(-80, 80), rng.uniform(-80, 80), 0., 0., 0., 0.)
                later = [tuple(map(sum, zip(point, beside))) for point in points[first:]]
                steps.append(('replace_arrival', rng.choice((0, 0, 0, 1)), first, later, rng.uniform(-180, 180)))
                continue
            later = [tuple(value + (rng.uniform(-80, 80) if at < 2 else 0.) for at, value in enumerate(point)) for point in points[first:]]
            later = rng.choice((later, later, later, later + [points[-1]], later[:1], [], [(1, 2, 3)] * 3, [(NOTHING[0],) * 6] * 2))
            steps.append(('replace_arrival', rng.choice((0, 0, 1, 1, 2, -1, 99)), rng.choice((first, first, first + 1, 0, -1)), later,
                          rng.choice((0., 90., rng.uniform(-180, 180), NOTHING[0]))))
        elif draw < .975:
            steps.append(('close',))
        else:
            steps.append((rng.choice(('control_surfaces', 'actuator_observation', 'guidance_status')),))
    return steps


def cases(rng, count):
    yield dict(kind='table')
    for name in ('missing.dll', 'text.dll', 'folder', 'aerodt_uam_manual_v12.dll', '', None):
        yield dict(kind='file', name=name)
        yield dict(kind='environment', name=name)
    for model in MODELS:
        for bundle in ('', 'vehicle_models'):
            yield dict(kind='file', name=f'{bundle}/aerodt_uam_pilot_{model}.dll'.lstrip('/'))
    # Which library a tool gets that names none. Without it the old program flew another aircraft; tests/web_live/test_manual_library_search.py.
    yield dict(kind='standard', files=['windows-release/bin/vehicle_models/aerodt_uam_pilot_conventional1600.dll'])
    for tuning in (None, {}, {'approach_gain': 1}, {'approach_brake_mps2': None}, {'approach_brake_mps2': '1.5'}, {'approach_brake_mps2': 'x'},
                   {'approach_brake_mps2': True, 'approach_gain': False, 'reverse_speed_mps': 3}):
        yield dict(kind='tuning', rules=tuning)
    while True:
        if rng.random() < .15:
            yield dict(kind='tuning', rules=rules(rng))
            continue
        # One in thirty flies to the end, the others a few seconds of the start.
        whole = rng.random() < .033 and not FOR_THE_RECORD
        points = flight(rng, short=not whole and rng.random() < .3)
        yaw, landing = number(rng, -180, 360), number(rng, -180, 360)
        tuning = rng.choice((None, rules(rng), rules(rng)))
        tuning = None if tuning is None else [float(tuning[name]) if not isinstance(tuning[name], bool) or rng.random() < .5 else tuning[name]
                                              for name in NAMES if name in tuning]
        if rng.random() < .05:
            tuning = tuple(tuning or ())
        spoiled = rng.random() < .08
        if spoiled:
            points, tuning, yaw, landing = spoil(rng, points, tuning, yaw, landing)
            whole = False
        # The library as it was some years ago: another number, and functions that nobody had written yet.
        older = None if whole or rng.random() < .75 else (rng.choice((1, 2, 3, 4, 5, 6, 7, 7, 0, 8)), [name for name in OPTIONAL if rng.random() < .3],
                                                          rng.choice((None, None, (rng.choice(BREAKABLE), rng.choice(WORDS)))))
        yield dict(kind='flight', model=rng.choice(MODELS[:2] if whole else MODELS), bundle=rng.choice(('vehicle_models', 'vehicle_models', '')), older=older,
                   points=points, yaw=yaw, landing=landing, tuning=tuning, weather=weather(rng, may_be_wrong=not spoiled and not older) if rng.random() < .3 else None,
                   steps=operations(rng, points, rng.uniform(400, 700) if whole else rng.choice((1., 3., 8., 25.)), whole) if points else [])


LIBRARIES = weakref.WeakKeyDictionary()  # of each module that is looked at


KEPT = []  # functions made here, for as long as a library may call them


def broken(name, words):
    """Two functions of a library: one that fails, and the one that says why."""
    import ctypes as C
    inputs = dict(step=(C.c_double, C.c_void_p, C.c_void_p), traffic=(C.c_double, C.c_double), set_landing_yaw=(C.c_double,),
                  replace_arrival=(C.c_int, C.c_int, C.c_void_p, C.c_int, C.c_double))[name]
    text = None if words is None else C.create_string_buffer(words)
    functions = {f'aerodt_pilot_{name}': C.CFUNCTYPE(C.c_int, C.c_void_p, *inputs)(lambda *given: -1),
                 'aerodt_pilot_error': C.CFUNCTYPE(C.c_void_p)(lambda: text and C.addressof(text))}
    KEPT.append((text, functions))
    return functions


def opened_as(native_pilot, path, abi, lacks, breaks):
    """The library in this file as an older one, or as one of which a function fails."""
    import ctypes
    lacks = {f'aerodt_pilot_{name}' for name in lacks}
    made = broken(*breaks) if breaks else {}
    if hasattr(native_pilot.NativePilotLibrary, 'from_functions'):
        compiled = ctypes.CDLL(str(path))
        found = {name: made.get(f'aerodt_pilot_{name}') or getattr(compiled, f'aerodt_pilot_{name}', None) for name in FUNCTIONS if f'aerodt_pilot_{name}' not in lacks}
        return native_pilot.NativePilotLibrary.from_functions(abi, {name: ctypes.cast(function, ctypes.c_void_p).value for name, function in found.items() if function})

    class Older(ctypes.CDLL):
        def __getattr__(self, name):
            if name == 'aerodt_pilot_abi':
                self.aerodt_pilot_abi = lambda: abi
                return self.aerodt_pilot_abi
            if name in lacks:
                raise AttributeError(name)
            return made.get(name) or super().__getattr__(name)

    kept, ctypes.CDLL = ctypes.CDLL, Older
    try:
        return native_pilot.NativePilotLibrary(path)
    finally:
        ctypes.CDLL = kept


def standard(native_pilot, files):
    """The library a program folder with these files gives to a tool that names none. It is not loaded."""
    import ctypes
    from pathlib import Path
    import tempfile

    class Found(Exception):
        pass

    def found(path):
        raise Found(path)

    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder).resolve()
        for name in files:
            path = root / 'data/workspace/build/aerodt' / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'')
        kept, ctypes.CDLL = ctypes.CDLL, found
        file, native_pilot.__file__ = native_pilot.__file__, str(root / 'communication/python/native_pilot.py')
        try:
            if hasattr(native_pilot, '_native'):
                return native_pilot._native.standard_library(root).relative_to(root).as_posix()
            native_pilot.NativePilotLibrary()
        except Found as answer:
            return Path(str(answer)).relative_to(root).as_posix()
        except RuntimeError as error:
            return told(error)
        finally:
            ctypes.CDLL, native_pilot.__file__ = kept, file


def flags(library):
    path = str(getattr(library, 'path', None) or library.lib._name)
    knows_weather = library.weather_capable if hasattr(library, 'weather_capable') else library.create_weather_v1 is not None
    return (os.path.relpath(path, os.getcwd()).replace('\\', '/'), library.abi, library.tunable, library.traffic_capable,
            library.terminal_guidance_capable, library.arrival_reassignment_capable, knows_weather)


def opened(make):
    try:
        return flags(make())
    except Exception as error:  # noqa: BLE001 - an error is an answer too
        name, text = told(error)
        return name, text.replace(os.getcwd(), '<root>')


def kept(answer):
    return answer if answer is None or not FOR_THE_RECORD else (type(answer).__name__, len(answer) if isinstance(answer, (tuple, dict)) else None)


def fly(library, case):
    answers = []
    try:
        extra = {} if case['weather'] is None else {'flight_weather': case['weather']}
        native = library.create(case['points'], case['yaw'], case['landing'], case['tuning'], **extra)
    except Exception as error:  # noqa: BLE001
        return told(error)
    try:
        for name, *given in case['steps']:
            try:
                answers.append(kept(getattr(native, name)(*given)))
            except Exception as error:  # noqa: BLE001
                answers.append(told(error))
            if name == 'advance':
                answers.append((kept(native.control_surfaces()), kept(native.guidance_status()) if native.handle else None))
                if len(answers) % 5 == 0:
                    answers.append(kept(native.actuator_observation()))
        answers.append((type(native.handle).__name__, native.library is library))
        for name, *given in (('close',), ('close',), ('control_surfaces',), ('actuator_observation',), ('guidance_status',), ('advance', .2),
                             ('traffic', 0, 1), ('set_landing_yaw', 0.), ('waypoint_start_s', 0), ('replace_arrival', 0, 1, [(0,) * 6] * 2, 0.)):
            try:
                answers.append(getattr(native, name)(*given))
            except Exception as error:  # noqa: BLE001
                answers.append(told(error))
        answers.append(native.handle)
    finally:
        native.close()
    return answers


def run(case):
    from pathlib import Path
    from communication.python import native_pilot
    if case['kind'] == 'table':
        return native_pilot.TUNING_ORDER
    if case['kind'] == 'tuning':
        return native_pilot.tuning_array(case['rules'])
    if case['kind'] == 'standard':
        return standard(native_pilot, case['files'])
    if case['kind'] == 'flight':
        path = Path.cwd() / BUILT / case['bundle'] / f"aerodt_uam_pilot_{case['model']}.dll"
        libraries, key = LIBRARIES.setdefault(native_pilot, {}), (path, repr(case['older']))
        if key not in libraries:
            try:
                libraries[key] = opened_as(native_pilot, path, *case['older']) if case['older'] else native_pilot.NativePilotLibrary(path)
            except RuntimeError as error:  # a number nobody knows
                return told(error)
        return flags(libraries[key])[1:] if case['older'] else None, fly(libraries[key], case)
    built = Path.cwd() / BUILT
    name = case['name']
    path = name and {'missing.dll': built / name, 'text.dll': Path.cwd() / 'models/flight_plan.py', 'folder': built}.get(name, built / name)
    if case['kind'] == 'file':
        return opened(lambda: native_pilot.NativePilotLibrary(path)), opened(lambda: native_pilot.NativePilotLibrary(str(path) if path else path))
    before = os.environ.get('AERODT_UAM_PILOT_LIBRARY')
    try:
        os.environ['AERODT_UAM_PILOT_LIBRARY'] = str(path or '')
        return opened(native_pilot.NativePilotLibrary), opened(lambda: native_pilot.NativePilotLibrary(built / 'aerodt_uam_pilot_v9.dll'))
    finally:
        os.environ.pop('AERODT_UAM_PILOT_LIBRARY')
        if before is not None:
            os.environ['AERODT_UAM_PILOT_LIBRARY'] = before
