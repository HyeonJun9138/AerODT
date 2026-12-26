"""vehicle_twin/flight_worker.py: whole cases of a flight test with their stored records, what is made of a loss of power, and the short result.

A case is a whole flight: --count 60.
"""
import functools
import importlib.util
import json
import math
import os
from pathlib import Path
import tempfile

COMPARE_INPUTS = False
os.environ['JSBSIM_DEBUG'] = '0'
TROUBLES = (None, None, None, 'lost', 'empty', 'tip', 'high', 'runtime')
BREAKS = ('library', 'runtime', 'overflow', 'value')  # what the plant raises on the way (flight_profile.py broken_by)
CLOCK = ('execution', 'wall_s')


@functools.lru_cache(maxsize=1)
def flights_case():
    spec = importlib.util.spec_from_file_location('flight_profile_case', Path(__file__).with_name('flight_profile.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def cases(rng, count):
    other = flights_case()
    for name in other.NAMES:
        for trouble in (None, 'lost', 'tip'):
            yield 'case', other.flown(rng, name, plan={'cruise_altitude_m': 100, 'arrival_altitude_m': 25, 'hover_s': 3}, changes=False), trouble, None
    for name, trouble in zip(other.NAMES*2, BREAKS):
        yield 'case', other.flown(rng, name, changes=False), trouble, None
    while True:
        if rng.random() < .75:
            rows = [[i*.08, rng.choice([0., 1., 2., 3., 3., 4., None])] for i in range(rng.choice([0, 1, 30, 100, 101, 102, 300]))]
            yield ('power', rng.choice([None, 'pad_miss', 'unexpected_ground', 'unexpected_ground', 'unexpected_ground']), rows, rng.choice(['drives_limited', 'time_s']),
                   rng.choice([None, [1, 2]]), rng.uniform(0, 90))
        else:
            name = rng.choice(other.NAMES)
            yield 'case', other.flown(rng, name, wind=other.weather(rng, name), changes=False), rng.choice(TROUBLES), rng.choice([None, 'a note'])


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import flight_worker as module
    if case[0] == 'power':
        _, failure, rows, _, changes, wall = case
        result = dict(failure=failure, failure_name=failure, outcome='failed', columns=['time_s', 'drives_limited'], rows=rows, failed_stage='land',
                      metrics=[dict(id='a', value=3.), dict(id='b', value=None)])
        if changes is not None:
            result['wind_changes'] = changes
        module.relabel_power_limit(result)
        return result, module.case_summary(result, wall)
    with flights_case().breaking_plant() as broken:
        return fly(module, broken, *case[1:])


def fly(module, broken, case, trouble, note):
    from models.vdt_kp2 import PACKAGE
    from solutions.aam.aircraft_analysis.vehicle_twin import flight_profile, flights
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind
    other = flights_case()
    flights.VdtProfileFlight = flight_profile.VdtProfileFlight
    site = other.site_of(case['place'])
    model = next(item for item in other.catalog()['models'] if item['id'] == case['name'])
    plan, wind, told = other.checked(case['name'], case['plan']), check_wind(case['wind']) if case['wind'] else check_wind(), []

    class Shop(module.Workshop):
        def flight(self, job, plan):
            self.made = flights.make_flight(site, model, PACKAGE, wind=wind, plan=plan, controller=case['controller'], powertrain=case['powertrain'], receipt=None)
            return self.made

    shop = Shop()

    def say(**message):
        """The later ones come by the clock of the wall; the first comes after the first step, and there the trouble begins."""
        if told:
            return
        told.append(message)
        runtime = shop.made.runtime
        if trouble == 'lost':  # the numbers of the plant are no numbers any more
            runtime.fdm['ic/u-fps'] = math.nan
            runtime.fdm.run_ic()
        elif trouble in BREAKS:
            broken.update(error=other.broken_by(trouble), after=3000)
        elif trouble == 'empty':
            runtime.battery.soc = .012
        elif trouble in ('tip', 'high'):
            other.flights_case().place(runtime, north_m=4., east_m=-3., height_m=30. if trouble == 'tip' else 400., roll_deg=130. if trouble == 'tip' else 0.,
                                       home=(site['origin']['latitude'], site['origin']['longitude']))

    module.say = say
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder)/'case.json'
        job = dict(job='7', plan=plan, wind=wind, index=7, label='시험', model=case['name'], out=str(path), changes={'a': 1}, repeat=2)
        if note:
            job['note'] = note
        try:
            short = shop.case(job)
        except (OverflowError, ValueError) as error:
            return type(error).__name__, str(error), path.exists(), told
        stored = json.loads(path.read_text(encoding='utf-8'))
    for record in (short, stored):
        for key in CLOCK:
            record.pop(key, None)
    return other.flights_case().valued((short, told, stored.pop('rows'), stored))
