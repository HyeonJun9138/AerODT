"""Whole single flights of the runner programs, kept as inputs of three comparisons.

    python tests/native_parity/record_flights.py fly NAME AIRCRAFT RATE yes|no START-END     one flight; `yes` flies it in weather
    python tests/native_parity/record_flights.py everything WORKERS                          every flight of the list, several at a time
    python tests/native_parity/record_flights.py collect                                     the kept flights as inputs in captured/

Start it in the folder of the program from before the move (places.py): its Python module is the one that calls the runner program.
A NAME that ends with `low` begins with a battery of 61.5 % and charges to 80 %.
"""
from concurrent.futures import ThreadPoolExecutor
import copy
import gzip
import json
from pathlib import Path
import pickle
import subprocess
import sys
import time
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
ROOT = Path.cwd()
sys.path[:0] = [str(ROOT), str(ROOT / 'platform'), str(HERE)]
from places import DATA  # noqa: E402

KEPT = DATA / 'flights'
WEATHER = {'version': 1, 'temperature_c': 31.5, 'pressure_hpa': 1002.25, 'wind_north_mps': -4.0, 'wind_east_mps': 3.5,
           'rain_mm_h': 6, 'snow_water_mm_h': 0}
FLIGHTS = """airtaxi projectairsim_airtaxi 5 no VP1-VP2
airtaxi_wind projectairsim_airtaxi 5 yes VP1-VP2
airtaxi_low projectairsim_airtaxi 1 no VP1-VP2
joby joby_s4 5 no VP1-VP2
joby_fast joby_s4 20 yes VP1-VP2
amvlab amvlab_evtol 5 no VP1-VP2
amvlab_wind amvlab_evtol 2 yes VP1-VP2
x57 x_57 5 no VP1-VP2
nasa nasa_lift_cruise 5 no VP1-VP2
kp2a kp2a 5 no VP1-VP2
kp2a_wind kp2a 2 yes VP1-VP2""".splitlines()


def fly(name, asset, rate, weather, route):
    from engine.simulation import native_flight_engine as native
    from models import flight_plan as fp
    from tests.web_live.test_flight_plan import NETWORK, VERTIPORTS
    start, end = route.split('-')
    asked = {'from_vertiport': start, 'to_vertiport': end, 'passengers': 2, 'visual_asset_id': asset}
    if weather == 'yes':
        asked['flight_weather'] = WEATHER
    if name.endswith('low'):
        asked.update(battery_start_pct=61.5, charge_target_pct=80)
    plan = fp.build_plan(fp.validate_request(asked, fp.plan_options(VERTIPORTS, NETWORK)), VERTIPORTS, NETWORK)
    kept = {}

    def recorded(command, **named):
        began = time.perf_counter()
        finished = subprocess.run(command, **named)
        kept.update(command=command, named=named, stdout=finished.stdout, stderr=finished.stderr[-2000:], code=finished.returncode,
                    seconds=time.perf_counter()-began)
        return finished

    native.subprocess = SimpleNamespace(run=recorded, TimeoutExpired=subprocess.TimeoutExpired)
    answer = None
    try:
        answer = native.run(copy.deepcopy(plan), float(rate), root=ROOT)
    except ValueError as problem:
        kept['problem'] = str(problem)
    kept.update(plan=plan, rate=float(rate), states=len(answer['states']) if answer else None)
    KEPT.mkdir(parents=True, exist_ok=True)
    with gzip.open(KEPT / f'{name}.pickle.gz', 'wb') as stream:
        pickle.dump(kept, stream)
    print(name, 'code', kept.get('code'), 'problem', kept.get('problem'), 'states', kept['states'])


def collect():
    walks, observations, flights = [], [], []
    for path in sorted(KEPT.glob('*.pickle.gz')):
        with gzip.open(path) as stream:
            kept = pickle.load(stream)
        plan = kept['plan']
        walks.append(('run', (plan, kept['rate']), {'text': True}))
        for seconds in (0., 33.3, 61.7, 120., 1e6):
            walks.append(('state_at', (plan, seconds, 12.5), {'text': True}))
        walks += [('along_leg', (leg, fraction), {}) for leg in plan['legs'] for fraction in (0., .37, 1.)]
        lines = [line for line in kept['stdout'].splitlines() if line.startswith('actuators ')]
        observations += [json.loads(line.split(' ', 1)[1]) for line in lines[::max(1, len(lines)//12)]]
        flights.append(('replay', {'name': path.name.split('.')[0], 'plan': plan, 'rate': kept['rate'], 'stdout': kept['stdout']}, {'text': True}))
    folder = HERE / 'captured'
    folder.mkdir(exist_ok=True)
    for name, cases in (('flight_simulation', walks), ('external_actuator_observation', observations), ('native_flight_engine', flights)):
        with gzip.open(folder / f'{name}.pickle.gz', 'wb') as stream:
            pickle.dump(cases, stream)
        print(name, len(cases), 'inputs')


def everything(workers):
    def one(line):
        done = subprocess.run([sys.executable, __file__, 'fly', *line.split()], capture_output=True, text=True, encoding='utf-8', errors='replace')
        print(done.stdout.strip() or line + '\n' + done.stderr[-1500:], flush=True)
    with ThreadPoolExecutor(int(workers)) as pool:
        list(pool.map(one, FLIGHTS))


if __name__ == '__main__':
    if sys.argv[1:2] == ['fly'] and len(sys.argv) == 7:
        fly(*sys.argv[2:])
    elif sys.argv[1:2] == ['everything'] and len(sys.argv) == 3:
        everything(sys.argv[2])
    elif sys.argv[1:] == ['collect']:
        collect()
    else:
        sys.exit(__doc__)
