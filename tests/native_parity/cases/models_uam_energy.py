"""models/uam_energy.py: the pack of each cabin size and the charging curve."""
import json
import math
from pathlib import Path

DEFINITION = Path('models/packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/energy.json')


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 900 --call models.uam_energy:charge_step ... lands in uam_energy.pickle.gz
    yield from ((name, arguments, named) for name, arguments, named in captured('uam_energy') if name == 'charge_step')
    yield from (('energy_profile', (seats,), {}) for seats in (-1, 0, 1, 2, 2.0, 2.5, 3, 4, 5, 6, 7, 99, True))
    yield 'energy_profile', (), {}
    yield 'energy_profile', (), {'seats': 6}
    yield 'energy_profile', ('2',), {}
    pack = json.loads(DEFINITION.read_text(encoding='utf-8'))
    pack['capacity_kwh'] = 150.
    yield 'charge_step', ({}, 40., 60.), {}
    yield 'charge_step', ({}, 40., 60., 90.), {}
    yield 'charge_step', ({key: value for key, value in pack.items() if key != 'taper_start_pct'}, 40., 60.), {}
    for soc, seconds, target in ((40, 0, None), (40, -1., None), (95., 60., None), (96, 60., None), (100, 100, 95), (0, 1e5, 95), (80., 60., 80.),
                                 (79.99999999999, 60., 80.), (80., 60., 100.), (20., 60., -5), (20., 60., 250), (20, 1e9, 100), (94.9999999, 60, 95),
                                 (.1, 60., .5), (40., -.5, None), (40., math.nan, None), (90., math.nan, None), (40., 60., math.nan)):
        yield 'charge_step', (pack, soc, seconds, target), {}
    for change in (dict(auxiliary_kw=0.), dict(auxiliary_kw=60.), dict(auxiliary_kw=55.2), dict(charger_kw=0.), dict(taper_end_fraction=0.),
                   dict(taper_start_pct=100.), dict(taper_start_pct=0), dict(max_charge_c=.01), dict(taper_end_fraction=1.), dict(charge_efficiency=1),
                   dict(capacity_kwh=0., auxiliary_kw=-1.)):
        yield from (('charge_step', (dict(pack, **change), soc, 90., target), {}) for soc in (10., 85.) for target in (None, 100))
    while True:
        edited = dict(pack, capacity_kwh=rng.choice((110., 150., 200., rng.uniform(20, 400))))
        if rng.random() < .4:
            edited.update(charger_kw=rng.choice((150, 600., rng.uniform(5, 900))), max_charge_c=rng.choice((1.5, 6., rng.uniform(.05, 8))))
        if rng.random() < .2:
            edited.update(taper_start_pct=rng.uniform(0, 100), taper_end_fraction=rng.uniform(0, .9), auxiliary_kw=rng.uniform(0, 20))
        soc = rng.choice((rng.uniform(0, 100), rng.uniform(70, 96), rng.randrange(0, 101)))
        seconds = rng.choice((.2, .2, 1, 60., rng.uniform(0, 4000), rng.uniform(0, 4000)))
        named = {} if rng.random() < .5 else {'target': rng.choice((None, 95, 100, 80., rng.uniform(0, 110)))}
        yield 'charge_step', (edited, soc, seconds), named


def run(case):
    from models import uam_energy
    name, arguments, named = case
    if name == 'energy_profile':
        try:
            first, second = (uam_energy.energy_profile(*arguments, **named) for _ in range(2))
        except TypeError:
            return 'TypeError'
        first['power_kw']['hold'] = -1.  # each caller gets its own
        return second
    return uam_energy.charge_step(*arguments, **named)
