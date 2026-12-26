"""models/planning_energy.py: what a flight takes from its pack, and how long a charge up to a threshold lasts."""
import json
from pathlib import Path

STRICT_NUMBERS = True

DEFINITION = Path('models/packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/energy.json')


def cases(rng, count):
    yield 'names',
    for seats in (0, 1, 2, 3, 4, 5, 6, 7, 30):
        for seconds in (-5., 0, 0., 300, 612.5):
            yield 'estimate_kwh', seats, seconds, None
    # a pack nobody has fitted, and one so small that the line crosses zero
    for capacity in (55., 109.99999999999999, 130., 151., 400.):
        yield 'estimate_kwh', 4, 700., {'2': 110., '4': capacity, '6': 200.}
    for soc, required in ((50., 50.), (50., 49.9), (50., 95.), (50., 95.0000001), (50., 95.00000009), (50., 95.0000002), (50, 96), (95., 95.0000001),
                          (100., 100.), (0., 80.), (0., 80.0000001), (79.9999, 80.), (80., 94.9999999), (0., 95.), (94.99999, 95.), (20., 1e-9)):
        yield 'charge_wait_s', 4, soc, required, {}
    yield 'charge_wait_s', 4, 20., 80., dict(charger_kw=0.)  # never
    yield 'charge_wait_s', 4, 20., 80., dict(charger_kw=5.)  # not within six hours
    for charger in (4.5, 4.6, 5., 5.5, 6., 7.):  # about six hours
        for required in (30., 80., 95.):
            yield 'charge_wait_s', 2, 10., required, dict(charger_kw=charger)
    while True:
        seats = rng.choice((1, 2, 4, 6, 8))
        if rng.random() < .3:
            yield 'estimate_kwh', seats, rng.choice((rng.uniform(0, 4000), rng.randrange(4000))), None
            continue
        changes = {}
        if rng.random() < .4:
            changes.update(charger_kw=rng.choice((3., 5., 150, rng.uniform(4, 900))), max_charge_c=rng.choice((1.5, 6., rng.uniform(.02, 8))))
        if rng.random() < .2:
            changes.update(charge_target_pct=rng.choice((100, 80., rng.uniform(40, 100))), taper_start_pct=rng.uniform(30, 99))
        yield 'charge_wait_s', seats, rng.uniform(0, 100), rng.choice((rng.uniform(0, 96), rng.uniform(80, 95), 95)), changes


def run(case):
    from models import planning_energy, uam_energy
    what, *given = case
    if what == 'names':
        return planning_energy.CALIBRATION_ID
    if what == 'charge_wait_s':
        seats, soc, required, changes = given
        return planning_energy.charge_wait_s(dict(uam_energy.energy_profile(seats), **changes), soc, required)
    seats, seconds, packs = given
    if packs is None:
        return planning_energy.estimate_kwh(seats, seconds)
    definition = dict(json.loads(DEFINITION.read_text(encoding='utf-8')), capacity_kwh_by_seats=packs)
    old = hasattr(uam_energy, '_definition')  # before it was C++
    place, name, value = (uam_energy, '_definition', definition) if old else (planning_energy, 'energy_table', uam_energy._native.EnergyTable(definition))
    before = getattr(place, name)
    setattr(place, name, lambda: value)
    try:
        return planning_energy.estimate_kwh(seats, seconds)
    finally:
        setattr(place, name, before)
