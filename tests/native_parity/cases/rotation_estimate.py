"""models/rotation_estimate.py: the time and the energy of one leg before anything is booked; `_block_seconds` of flight_scheduler."""
import json
from pathlib import Path

DEFINITION = Path('models/packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/energy.json')

LEGS = ('gate_out_s', 'takeoff_s', 'climb_s', 'cruise_s', 'descent_s', 'landing_s', 'gate_in_s')
MODELS = (None, None, '', 'quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8', 'nobody')
# latitude and longitude of the deck, takeoff and landing height: every site with a measured terminal
SITES = ((37.5248, 126.9204, 30, 30), (37.5122, 127.0718, 30, 30), (37.5619, 126.8908, 70, 70), (37.53, 126.96, 30, 30), (37.5194, 126.8808, 30, 30),
         (37.6281, 127.0269, 30, 30), (37.4836, 126.94, 30, 30), (37.4753, 126.9834, 30, 30), (37.5396, 127.0422, 30, 30), (37.6192, 126.9037, 30, 30),
         (37.5474, 127.1193, 30, 30), (37.5583, 126.9701, 50, 50), (37.4898, 127.0225, 70, 70), (37.4901, 126.8735, 30, 30), (37.5643, 126.7909, 30, 30),
         (37.6006, 127.0807, 30, 30), (37.4969, 127.0997, 30, 30), (37.4789, 126.4654, 30, 30), (35.539, 129.3564, 80, 80), (35.5556, 129.1316, 80, 80),
         (35.6066, 129.0793, 80, 80), (35.563, 129.3095, 50, 50), (35.5708, 129.3626, 80, 80), (35.5034, 129.4305, 100, 100), (35.4945, 129.302, 30, 30),
         (35.5299, 129.3076, 80, 80), (35.6365, 129.4323, 30, 30), (35.4183, 129.2842, 30, 30))


def cases(rng, count):
    yield 'names',
    short = dict.fromkeys(LEGS, 1.) | dict(air_s=3., airborne_reference_s=3.)
    level = (1., 1., 0., 0., 0.)
    for site in SITES:  # short phases: what is measured decides
        for origin, destination in ((site, None), (None, site)):
            yield 'estimate', short, level, layout(origin), layout(destination), 4, None
    yield 'estimate', short, level, layout(SITES[0]), layout((37.52485001, 126.9204, 30, 30)), 4, None
    yield 'estimate', short, level, layout((37.5247501, 126.9204, 30., 30.)), layout((37.5248, 126.9204, 30, 31)), 4, None
    yield 'estimate', short, level, {}, {'frame': {}}, 4, None
    yield 'estimate', short, level, {'frame': {'latitude': 37.5248}}, layout((37.5248, 126.9204, None, 30)), 4, None
    for seats in (2, 4, 6, 7):  # the authored times decide, a tie, the first of equals
        for model in MODELS[1:]:
            yield 'estimate', short, None, {}, {}, seats, model
            yield 'estimate', dict(short, surveyed=True), (2., 3., 9., 4., 1.5), {}, {}, seats, model
            yield 'estimate', dict(short, takeoff_s=80, landing_s=120., climb_s=71., descent_s=195.), level, {}, {}, seats, model
            yield 'estimate', dict(short, air_s=5000, takeoff_s=300, landing_s=300, airborne_reference_s=5000), level, {}, {}, seats, model
    for model in (None, 'quad_tilt1600', 'kp2a_tilt'):  # a pack nobody has fitted
        for inner in (('estimate', short, level, {}, {}, 4, model), ('estimate', short, None, {}, {}, 4, model), ('loaded_cost', dict(energy_kwh=90., fixed_kwh=1.), 4, 4),
                      ('load_factor', 4, 2)):
            yield 'packs', {'2': 110., '4': 130., '6': 200.}, inner
    for missing in ('takeoff_s', 'landing_s', 'climb_s', 'descent_s', 'air_s', 'airborne_reference_s', 'cruise_s'):  # a leg is asked for what its way needs
        for shape in (level, None):
            yield 'estimate', {k: v for k, v in short.items() if k != missing}, shape, {}, {}, 4, None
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
            shape = None if rng.random() < .15 else (rng.uniform(.1, 5), rng.uniform(.1, 5), rng.choice((0, 0., rng.uniform(.1, 60), rng.uniform(.1, 60))),
                                                     rng.uniform(0, 12), rng.choice((0., rng.uniform(0, 6))))
            yield ('estimate', leg, shape, layout(rng.choice((*SITES, None)), rng), layout(rng.choice((*SITES, None)), rng),
                   rng.choice((2, 4, 6, 6, 1, 8)), rng.choice(MODELS))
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


def layout(site, rng=None):
    if site is None:
        return {}
    latitude, longitude, takeoff, landing = site
    if rng and rng.random() < .3:
        latitude, longitude = latitude + rng.uniform(-6e-5, 6e-5), longitude + rng.uniform(-6e-5, 6e-5)
    heights = dict(takeoff_height_m=takeoff, landing_height_m=landing)
    return dict(frame=dict(latitude=latitude, longitude=longitude), **{k: v for k, v in heights.items() if v is not None})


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
