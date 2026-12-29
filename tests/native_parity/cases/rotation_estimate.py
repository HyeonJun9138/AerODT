"""models/rotation_estimate.py: the time and the energy of one leg before anything is booked; `_block_seconds` of flight_scheduler."""
import json
from pathlib import Path

DEFINITION = Path('models/packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/energy.json')

LEGS = ('gate_out_s', 'takeoff_s', 'climb_s', 'cruise_s', 'descent_s', 'landing_s', 'gate_in_s')
MODELS = (None, None, '', 'quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8', 'nobody')


def cases(rng, count):
    yield 'names',
    short = dict.fromkeys(LEGS, 1.) | dict(air_s=3., airborne_reference_s=3.)
    level = (.8, 0., .8, 0, 0)
    for seats in (2, 4, 6, 7):  # the authored times decide, a tie, the first of equals
        for model in MODELS[1:]:
            yield 'estimate', short, None, seats, model
            yield 'estimate', dict(short, surveyed=True), (.8, 9., .8, 1, 2), seats, model
            yield 'estimate', dict(short, takeoff_s=65, landing_s=100., climb_s=60., descent_s=129.), level, seats, model
            yield 'estimate', dict(short, takeoff_s=65, landing_s=100., cruise_s=125.), (.8, 2., .8, 0, 0), seats, model
            yield 'estimate', dict(short, takeoff_s=65, landing_s=100, surveyed=True), (.9, .001, .85, 0, 1), seats, model
            yield 'estimate', dict(short, air_s=5000, takeoff_s=300, landing_s=300, airborne_reference_s=5000), level, seats, model
    for model in (None, 'quad_tilt1600', 'kp2a_tilt'):  # a pack nobody has fitted
        for inner in (('estimate', short, level, 4, model), ('estimate', short, None, 4, model), ('loaded_cost', dict(energy_kwh=90., fixed_kwh=1.), 4, 4),
                      ('load_factor', 4, 2)):
            yield 'packs', {'2': 110., '4': 130., '6': 200.}, inner
    for missing in ('takeoff_s', 'landing_s', 'climb_s', 'descent_s', 'air_s', 'airborne_reference_s', 'cruise_s'):  # a leg is asked for what its way needs
        for shape in (level, None):
            yield 'estimate', {k: v for k, v in short.items() if k != missing}, shape, 4, None
    for seats, energy, fixed in ((2, 90., .8), (4, 100., 3.), (4, 112.5, 3), (4, 110., 3.), (6, 154., 5.), (6, 140., 5.), (3, 100., 3.)):
        for passengers in range(9):
            for guard in (None, 0., 7.5):
                leg = dict(energy_kwh=energy, fixed_kwh=fixed)
                yield 'loaded_cost', leg if guard is None else dict(leg, contingency_pct=guard), seats, passengers
                yield 'loaded_cost', dict(energy_kwh=energy, **({} if guard is None else dict(contingency_pct=guard))), seats, passengers
    yield 'loaded_cost', {}, 4, 4
    yield 'loaded_cost', dict(fixed_kwh=4.), 4, 4
    yield from (('load_factor', seats, passengers) for seats in (1, 2, 3, 4, 5, 6, 8, 30) for passengers in (0, 1, 2, 3, 4, 6, 8, 30))
    places = dict(a=(37.5, 127.), b=(37.52, 127.01), c=(37.52, 127.01), d=(37.5, 126.99), e=(37.6, 127.), f=(37.509, 127.))
    for path in ((), ('a',), ('a', 'b'), ('a', 'b', 'x'), ('a', 'b', 'd'), ('a', 'b', 'c', 'd'), ('a', 'e', 'a', 'e'), ('a', 'f', 'e', 'f', 'a'), ['d', 'a', 'b', 'e']):
        yield 'geometry', path, places
    yield 'block_seconds', {}
    yield 'block_seconds', dict(gate_out_s=.1, takeoff_s=.2, air_s=.3, landing_s=.4, gate_in_s=1e16)
    while True:
        what = rng.random()
        if what < .45:
            leg = option(rng)
            shape = None if rng.random() < .15 else (rng.uniform(.1, 2), rng.choice((0, 0., rng.uniform(.1, 6), rng.uniform(.1, 60))), rng.uniform(.1, 2),
                                                     rng.choice((0, 0, rng.randrange(6))), rng.choice((0, 0, rng.randrange(6))))
            yield 'estimate', leg, shape, rng.choice((2, 4, 6, 6, 1, 8)), rng.choice(MODELS)
        elif what < .6:
            total = rng.uniform(5, 220)
            leg = dict(energy_kwh=total)
            if rng.random() < .7:
                leg['fixed_kwh'] = rng.choice((total, 0, rng.uniform(0, 8)))
            if rng.random() < .4:
                leg['contingency_pct'] = rng.uniform(0, 20)
            yield 'loaded_cost', leg, rng.choice((2, 4, 6, 3, 12)), rng.randrange(13)
        elif what < .7:
            yield 'block_seconds', {k: v for k, v in option(rng).items() if rng.random() < .9}
        else:
            names = 'abcdefgh'
            spread = rng.choice((.001, .02, .2))
            points = {n: (37.5 + rng.uniform(-spread, spread), 127. + rng.uniform(-spread, spread)) for n in names if rng.random() < .98}
            yield 'geometry', tuple(rng.choice(names) for _ in range(rng.randrange(2, 9))), points


def option(rng):
    leg = {}
    for name in LEGS:
        leg[name] = rng.choice((0, 0., None, rng.randrange(1, 400), rng.uniform(1, 400))) if name in ('gate_out_s', 'gate_in_s') else (
            rng.choice((rng.uniform(1, 400), rng.uniform(1, 60), rng.randrange(1, 400))))
    leg['airborne_reference_s'] = leg['climb_s'] + leg['cruise_s'] + leg['descent_s']
    leg['air_s'] = leg['airborne_reference_s'] + rng.choice((0., 300., rng.uniform(0, 600)))
    if rng.random() < .2:
        del leg['cruise_s']
    if rng.random() < .3:
        leg['surveyed'] = rng.choice((True, True, False))
    if rng.random() < .3:
        leg.update(from_fato='F1', route_path=('a', 'b'), energy_kwh=5.)
    return leg


def run(case):
    from models import flight_scheduler, rotation_estimate, uam_energy
    what, *given = case
    if what == 'packs':
        definition, inner = dict(json.loads(DEFINITION.read_text(encoding='utf-8')), capacity_kwh_by_seats=given[0]), given[1]
        old = hasattr(uam_energy, '_definition')  # before it was C++
        place, name, value = (uam_energy, '_definition', definition) if old else (rotation_estimate, 'energy_table', uam_energy._native.EnergyTable(definition))
        kept = [rotation_estimate._pack, rotation_estimate._mixed_load, rotation_estimate.load_factor] if old else []
        before = getattr(place, name)
        for memo in kept:
            memo.cache_clear()
        setattr(place, name, lambda: value)
        try:
            return run(inner)
        finally:
            setattr(place, name, before)
            for memo in kept:
                memo.cache_clear()
    if what == 'names':
        return rotation_estimate.CALIBRATION_ID
    if what == 'block_seconds':
        return flight_scheduler._block_seconds(*given)
    return getattr(rotation_estimate, what)(*given)
