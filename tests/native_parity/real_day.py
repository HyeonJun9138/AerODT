"""A real operating day, flown offline without a server: 107 aircraft on the operator's own network.

    python tests/native_parity/real_day.py --from-s 600 --seconds 20 --call MODULE:NAME ... --keep 2000

flies the day with the program in --root (the Python reference by default) and keeps the arguments of every
call to the named functions between those seconds, as inputs for a comparison:

    captured/<last part of MODULE>.pickle.gz = [(NAME, args, kwargs), ...]

NAME is a function (`closest`) or a method (`TrafficAwareness.commands`; args[0] is then the object). Objects are
kept as ('kept', 'module:Class', attributes): `rebuild(args)` in the cases file makes them again.
The day itself (AERODT_REAL_DAY, a folder with day107.csv, vertiports.json, routes.json) is not in the repository.
"""
import argparse
import functools
import gzip
import importlib
import os
from pathlib import Path
import pickle
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from flight_models import root_of_models  # noqa: E402
from places import DATA, REFERENCE  # noqa: E402
import plain  # noqa: E402

DAY = Path(os.environ.get('AERODT_REAL_DAY') or DATA / 'day')


def use(root):
    """Import the program from `root` from now on."""
    root = Path(root).resolve()
    sys.path[:] = [str(root), str(root/'platform'), *(path for path in sys.path if path and Path(path).resolve() not in (HERE, root))]
    os.environ['AERODT_CELESTRAK'] = 'off'
    os.chdir(root)
    return root


def engine_of(root, *, physical=True, schedule=DAY/'day107.csv'):
    """The day's engine as the session composes it. physical=False flies the kinematic mode (no flight models)."""
    from tools.simulation_speed_benchmark import load_operating_context, load_models
    from engine.simulation.scenario_engine import ScenarioEngine
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
    from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
    context = load_operating_context(schedule, DAY/'vertiports.json', DAY/'routes.json')
    pilots = None
    if physical:
        from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
        from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
        from server.web_dashboard.resource_budget import resource_budgets
        library = VehiclePilotLibraries(root=root_of_models())
        load_models(library, context['schedule']['flights'])
        pilots = ScenarioPilots.for_operating_day(library, resource_budgets({}))
    return ScenarioEngine(context['schedule'], vertiports=context['ports'], network=context['network'], pilots=pilots,
                          ground_control=VertiportGroundControl(), vertiport_operators=VertiportOperators(context['ports']))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--root', default=REFERENCE)
    parser.add_argument('--from-s', type=float, default=600.)
    parser.add_argument('--seconds', type=float, default=20.)
    parser.add_argument('--call', nargs='+', required=True, metavar='MODULE:NAME')
    parser.add_argument('--keep', type=int, default=2000, help='at most this many calls of each function, spread evenly')
    parser.add_argument('--kinematic', action='store_true')
    parser.add_argument('--output', type=Path)
    arguments = parser.parse_args()
    root = use(arguments.root)
    kept, seen, recording = {}, {}, [False]

    def watch(module_name, name):
        module = importlib.import_module(module_name)
        owner, _, method = name.rpartition('.')
        holder = getattr(module, owner) if owner else module
        original = getattr(holder, method)
        label = f'{module_name}:{name}'
        kept[label], seen[label], step = [], 0, [1]

        @functools.wraps(original)
        def noted(*args, **kwargs):
            if recording[0]:
                if seen[label] % step[0] == 0:
                    kept[label].append((name, plain.kept(args), plain.kept(kwargs)))
                    if len(kept[label]) >= 2*arguments.keep:
                        kept[label][:] = kept[label][::2]
                        step[0] *= 2
                seen[label] += 1
            return original(*args, **kwargs)

        setattr(holder, method, staticmethod(noted) if isinstance(holder, type) and isinstance(holder.__dict__.get(method), staticmethod) else noted)
        if not owner:
            for other in list(sys.modules.values()):  # `from module import name` elsewhere
                for alias, value in list(getattr(other, '__dict__', {}).items()):
                    if value is original:
                        setattr(other, alias, noted)

    engine = engine_of(root, physical=not arguments.kinematic)
    for call in arguments.call:
        watch(*call.split(':'))
    began, opens = time.perf_counter(), engine.time_s
    try:
        while engine.time_s < opens+arguments.from_s-1e-6:
            engine.advance_playback(min(engine.time_s+5., opens+arguments.from_s))
        recording[0] = True
        engine.advance_playback(engine.time_s+arguments.seconds)
        recording[0] = False
    finally:
        engine.close()
    rows = {}
    for label, calls in kept.items():
        rows.setdefault(label.split(':')[0].rsplit('.', 1)[-1], []).extend(calls[:arguments.keep])
        print(f'{label}: {seen[label]} calls, {min(len(calls), arguments.keep)} kept')
    for name, calls in rows.items():
        path = arguments.output or HERE/'captured'/f'{name}.pickle.gz'
        path.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(path, 'wb') as stream:
            pickle.dump(calls, stream)
        print(path, f'{path.stat().st_size//1024} KB')
    print(f'{time.perf_counter()-began:.0f} s')


if __name__ == '__main__':
    main()
