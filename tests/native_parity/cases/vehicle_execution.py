"""solutions/aam/integrated_operations/mission/vehicle_execution.py: which compiled flight model flies an aircraft.

Every case asks one set of libraries for several aircraft models, in the program's own folder or in one with some models missing or
under a wrong name (copies of the built files), and from several threads at once.

The record for test_recorded.py is kept without the numbers of a flight: it has to stay true when an aircraft model is built anew.
"""
import os

FOR_THE_RECORD = os.environ.get('PARITY_REAL') == 'off'
MODELS = ('quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8')
VARIANTS = ('conventional1600', 'front_tiltrotor_operational', 'joby_tiltrotor', 'kp2a_tiltrotor', 'amvlab_tiltrotor')
BUILT = 'data/workspace/build/aerodt/windows-release/bin/vehicle_models'


def told(error):
    """What a caller gets to know. The words of a TypeError are the interpreter's own."""
    return type(error).__name__, '' if isinstance(error, TypeError) else str(error)


def cases(rng, count):
    for root in (None, 'nothing given'):
        yield dict(root=root, asked=[*MODELS, 'nobody', '', None, *MODELS], files=None, threads=1)
    # The program expects another tick than the 4 ms of the compiled models: none is over yet, one is and tells its own time, or two
    # are, which nobody can tell from one.
    for step_s in (.002, .006, .008):
        yield dict(root=None, asked=MODELS[:2], files=None, threads=1, step_s=step_s)
    while True:
        files = None
        if rng.random() < .75:
            # Which file lies under the name of each model: its own mostly, another aircraft's, a text or none.
            files = {variant: variant if rng.random() < .6 else rng.choice((*VARIANTS, 'text', None)) for variant in VARIANTS}
        yield dict(root=rng.choice(('text', 'path')), files=files, threads=rng.choice((1, 1, 1, 4)),
                   asked=[rng.choice(MODELS) if rng.random() < .93 else rng.choice(('nobody', '', None)) for _ in range(rng.randint(1, 6))])


def described(library, root):
    """Which file a library is, and how it flies: a few seconds of a take-off tell aircraft apart."""
    path = getattr(library, 'path', None) or library.lib._name
    flight = library.create([(0, 0, -20, 2, 0, 3), (400, 100, -60, 30, 1, 60)], 30., 0.)
    try:
        flown = [flight.advance(1.) for _ in range(3)][-1]
        observed = flight.actuator_observation()
        numbers = None if FOR_THE_RECORD else (flown, observed['mass_kg'])
        return os.path.relpath(path, root).replace('\\', '/'), library.abi, observed['package_id'], numbers
    finally:
        flight.close()


def answers(libraries, asked, root, threads):
    from concurrent.futures import ThreadPoolExecutor

    def ask(model):
        try:
            return libraries.for_model(model)
        except Exception as error:  # noqa: BLE001 - an error is an answer too
            return told(error)
    if threads == 1:
        found = [ask(model) for model in asked]
    else:
        with ThreadPoolExecutor(threads) as pool:
            found = list(pool.map(ask, asked))
    result = []
    for at, library in enumerate(found):
        if isinstance(library, tuple):
            text = library[1].replace(str(root), '<root>')
            result.append((library[0], text))
        else:
            # The same library for the same aircraft, whoever asks.
            result.append((described(library, root), [at for at, other in enumerate(found) if other is library][0]))
    return result


FOLDERS = []


def folder_with(files):
    """A program folder with these built files. A library that was loaded can only be deleted when its program has ended: the folders
    stay until a later comparison, as links to one copy of each file."""
    from pathlib import Path
    import shutil
    import tempfile
    import time
    if not FOLDERS:
        beginning = f'aerodt_parity_libraries_{Path.cwd().name}_'
        for old in Path(tempfile.gettempdir()).glob(beginning + '*'):
            if old.stat().st_mtime < time.time() - 1800:  # not those of a comparison that runs beside this one
                shutil.rmtree(old, ignore_errors=True)
        FOLDERS.append(Path(tempfile.mkdtemp(prefix=beginning)).resolve())
    root = FOLDERS[0] / str(len(FOLDERS))
    FOLDERS.append(root)
    for variant, content in files.items():
        target = root / BUILT / f'aerodt_uam_pilot_{variant}.dll'
        target.parent.mkdir(parents=True, exist_ok=True)
        if content == 'text':
            target.write_text('no library')
        elif content:
            copy = FOLDERS[0] / f'{content}.dll'
            if not copy.exists():
                copy.write_bytes((Path.cwd() / BUILT / f'aerodt_uam_pilot_{content}.dll').read_bytes())
            os.link(copy, target)
    return root


def with_step(step_s, call):
    """`call()` while the list of engines gives the air taxis this tick."""
    import copy
    import engine.dynamics
    from engine.dynamics import civil
    kept = engine.dynamics._catalog, civil._catalog
    catalog = copy.deepcopy(kept[0]())
    catalog['vehicles']['aam.tiltrotor']['serving']['step_s'] = step_s
    remembered = [function for function in (civil.aam_model, getattr(civil, 'aam_dynamics', None)) if function]
    try:
        engine.dynamics._catalog = civil._catalog = lambda: catalog
        for function in remembered:
            function.cache_clear()
        return call()
    finally:
        engine.dynamics._catalog, civil._catalog = kept
        for function in remembered:
            function.cache_clear()


def run(case):
    if 'step_s' in case:
        case = dict(case)
        return with_step(case.pop('step_s'), lambda: run(case))
    from pathlib import Path
    from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
    root = Path.cwd() if case['files'] is None else folder_with(case['files'])
    given = {None: None, 'text': str(root), 'path': root}.get(case['root'], case['root'])
    libraries = VehiclePilotLibraries() if given == 'nothing given' else VehiclePilotLibraries(given)
    return [libraries.tunable, hasattr(libraries, 'for_model'), answers(libraries, case['asked'], root, case['threads'])]
