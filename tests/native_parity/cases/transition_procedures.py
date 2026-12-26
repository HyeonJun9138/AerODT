"""solutions/aam/aircraft_analysis/vehicle_twin/transition_procedures.py: the height landmarks of a conversion.

A plan is checked before it comes here (flight_profile.check_plan): its two procedures are always texts.
"""
NAN, INF = float('nan'), float('inf')
PROCEDURES = ('T1', 'T2', 'T3', 'T4', 'T5')


def cases(rng, count):
    yield 'words',
    for procedure in (*PROCEDURES, 'custom', 'mirror', 'T6', '', 't1'):
        yield 'levels', procedure, 50, 300, 30
    for departure in (*PROCEDURES, 'custom', 'T6'):
        yield 'plan', {'departure_procedure': departure}
        for arrival in (*PROCEDURES, 'custom', 'mirror'):
            yield 'plan', {'arrival_procedure': arrival}
            yield 'plan', {'departure_procedure': departure, 'arrival_procedure': arrival, 'cruise_altitude_m': 300}
    yield 'plan', {}
    yield 'plan', {'transition_altitude_m': 100}
    while True:
        if rng.random() < .5:
            low, cruise = height(rng), height(rng) + rng.choice((0, 100, 250.))
            yield 'levels', rng.choice((*PROCEDURES, *PROCEDURES, 'custom', 'T9')), low, cruise, rng.choice(
                (0, 0., 10, 30, 5000, (cruise - low) / 2, rng.uniform(0, 200), NAN))
        else:
            start = height(rng)
            yield 'tilt', start, rng.choice((start, height(rng))), [
                rng.choice((0, 1, 0., -0., .5, 1., -.2, 1.7, NAN, INF, -INF, rng.random(), rng.random(), rng.random())) for _ in range(8)]


def height(rng):
    return rng.choice((20, 30, 50, 150, 300, 700, 0, rng.uniform(15, 700), rng.uniform(15, 700), rng.randrange(20, 700)))


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import transition_procedures as procedures
    kind, *arguments = case
    if kind == 'words':
        return procedures.PROCEDURES, procedures.PRESETS
    if kind == 'plan':
        return procedures.procedure_ids(*arguments)
    if kind == 'levels':
        levels = procedures.procedure_levels(*arguments)
        return levels, None if levels is None else (levels.hover, levels.rotor_end, levels.wing_entry, levels._fields)
    start, end, progress = arguments
    return [procedures.tilt_height(start, end, share) for share in progress]
