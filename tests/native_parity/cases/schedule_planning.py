"""models/schedule_planning.py: the planning values of a request, the phase floors of a leg and what it books."""

STRICT_NUMBERS = True

VALUES = ('fato_headway_s', 'arrival_entry_headway_s', 'turnaround_recovery_s', 'native_air_allowance_s')
PHASES = ('gate_out', 'takeoff', 'climb', 'descent', 'landing', 'gate_in')


def cases(rng, count):
    yield 'defaults',
    yield 'names',
    for raw in (None, {}, [], 'x', 5, True, {'phase_floor_s': None}, {'phase_floor_s': []}, {'phase_floor_s': {}}, {'phase_floor_s': {'cruise': 5}},
                {'phase_floor_s': {'': 5}}, {'phase_floor_s': {'climb': 5, 'cruise': 5, 'descent': 'x'}},
                {'phase_floor_s': {'cl\x00imb': 5}}, {'phase_floor_s': {'\ud800': 5}}, {'phase_floor_s': {5: 5}}, {'phase_floor_s': {'climb': '\ud800'}},
                {'phase_floor_s': {'climb': '5\x00'}}, {'fato_headway_s': '5\x00'}, {'fato_headway_s': '\ud800'}, {'fato_headway_s': {}}, {'\ud800': 5}):
        yield 'validate', raw
    yield 'validate',
    for name in VALUES + PHASES:  # the ends of what a value may be
        for value in (0, -0., -5e-324, 5e-324, 3600, 3600., 3600.0000000000005, 3599.9999999999995):
            yield 'validate', {name: value} if name in VALUES else {'phase_floor_s': {name: value}}
    option = dict(gate_out_s=100, takeoff_s=20, air_s=600, landing_s=30, descent_s=60, from_fato='F1', to_fato='F2', route_path=['a', 'b'])
    yield 'event_specs', 'VP001', 'VP002', option
    yield 'event_specs', 'VP001', 'VP002', dict(option, gate_out_s=.1, takeoff_s=.2, air_s=.3, landing_s=.7, descent_s=.05)
    yield 'event_specs', 'V\x00', '\ud800', dict(option, from_fato='F\x00', route_path=['\ud800', 'b'])
    yield 'apply_phase_floors', option
    yield 'apply_phase_floors', {}
    for broken in ('x', [5], float('nan'), float('inf')):
        for name in ('gate_out_s', 'descent_s', 'cruise_s'):
            yield 'apply_phase_floors', dict(option, **{name: broken})
    while True:
        what = rng.random()
        if what < .35:
            yield 'validate', planning(rng, broken=.15)
        elif what < .6:
            yield 'apply_phase_floors', timing(rng), planning(rng, broken=.02)
        else:
            yield 'event_specs', rng.choice(('VP001', '여의도', '')), rng.choice(('VP002', 'V:3')), leg(rng), planning(rng, broken=.02)


def number(rng, broken):
    if rng.random() < broken:
        return rng.choice((None, 'x', '', ' ', -1, -1e-9, 3600.0000001, 3601, float('nan'), float('inf'), [], {}, '1e999', '٣x', 10**25))
    return rng.choice((0, 0., 3600, 60, '60', ' 60.5 ', '1_0', '٣٦', True, False, rng.uniform(0, 3600), rng.uniform(0, 400), rng.randrange(400)))


def planning(rng, broken=0.):
    if rng.random() < .25:
        return None
    raw = {name: number(rng, broken) for name in rng.sample(VALUES, rng.randrange(5))}
    if rng.random() < .5:
        raw['phase_floor_s'] = {phase: number(rng, broken) for phase in rng.sample(PHASES, rng.randrange(7))}
        if rng.random() < broken:
            raw['phase_floor_s'] = rng.choice(({'cruise': 1, 'climb': 'x'}, {'climb': 'x', 'cruise': 1}, None, 7, [1]))
    if rng.random() < .3:
        raw.update(schema_version=7, calibration_id='mine', phase_mean_s=None, somebody={'else': [1, None]})
    return raw


def seconds(rng):
    return rng.choice((0, 0., None, rng.randrange(400), rng.uniform(0, 900), rng.uniform(0, 100), 13.7, 46.1, rng.choice(('', '12.5', ' 1e2 ', '0', True))))


def timing(rng):
    """The phases as the builders of a leg have them: some, in any order, among other things."""
    names = [f'{phase}_s' for phase in PHASES] + ['cruise_s', 'air_s', 'airborne_reference_s', 'turnaround_s',
                                                  'planning_calibration_id', 'note']
    return {name: rng.choice(('x', None)) if name in ('note', 'planning_calibration_id') else seconds(rng)
            for name in rng.sample(names, rng.randrange(len(names) + 1))}


def leg(rng):
    option = dict(gate_out_s=rng.uniform(0, 400), takeoff_s=rng.choice((13.7, 20, rng.uniform(5, 90))), air_s=rng.uniform(100, 2000),
                  landing_s=rng.choice((22.8, 40)))
    for name in ('descent_s', 'from_fato', 'to_fato', 'route_path'):
        if rng.random() < .85:
            option[name] = {'descent_s': seconds(rng), 'from_fato': rng.choice(('F1', 'F2', '', None)),
                            'to_fato': rng.choice(('F1', 'P 9', None)),
                            'route_path': rng.choice((('VP001:F1', 'N1', 'N2', 'VP002:F1'), ['A', 'B'], ('A',), (), None))}[name]
    if rng.random() < .05:
        option.pop(rng.choice(('gate_out_s', 'takeoff_s', 'air_s', 'landing_s')))
    if rng.random() < .05:
        option[rng.choice(('gate_out_s', 'takeoff_s', 'air_s', 'landing_s'))] = rng.choice((None, 'x', '', ' 12.5 ', True, [], float('nan')))
    return option


def run(case):
    from models import schedule_planning
    what, *given = case
    if what == 'names':
        return [getattr(schedule_planning, name) for name in (
            'SCHEMA_VERSION', 'CALIBRATION_ID', 'PHASE_MEAN_SECONDS', 'PHASE_FLOOR_SECONDS', 'DEFAULTS')]
    if what == 'defaults':
        first, second = schedule_planning.defaults(), schedule_planning.defaults()
        first['phase_floor_s']['climb'] = first['phase_mean_s']['climb'] = first['fato_headway_s'] = 7  # detached from the next one
        return second, schedule_planning.validate() == second
    return getattr(schedule_planning, what)(*given)
