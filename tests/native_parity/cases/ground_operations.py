"""engine/contracts/ground_operations.py: the records between the engine and the ground control of a vertiport.

A number comes back as a float now, whatever kind of number was given (True is 1.0); the Python classes kept what they were
given. Such numbers are given by the kind `odd` alone and compared as floats. An identifier has to be a text, as it is
everywhere in the program: the Python classes took anything that was not empty.
"""
import copy
import dataclasses
import itertools
import math
import pickle

BROKEN_NUMBERS = math.nan, math.inf, -math.inf, None, '7', -1., -1e-300, 0., (1.,), 1j


def cases(rng, count):
    yield from edges()
    kinds = (whole, whole, whole, broken, broken, odd)
    while True:
        yield rng.choice(kinds)(rng)


def point(rng):
    return rng.choice(((0., 0.), (12.5, -7.), (rng.uniform(-150, 150), rng.uniform(-150, 150))))


def path(rng, count=None):
    points = [point(rng) for _ in range(count or rng.choice((1, 2, 2, 3, 9, 160)))]
    if len(points) > 2 and rng.random() < .3:
        points[1] = points[0]  # two nodes on one spot stay two points
    return tuple(points)


def number(rng, high=120.):
    return rng.choice((0., 1., rng.uniform(0., high), rng.uniform(0., high)))


def given_for(rng, kind):
    if kind == 'GroundObservation':
        values = dict(aircraft_id=rng.choice(('UAM0004', 'KADA:R1', '기체 3')), vertiport_id='VP001', point_m=point(rng))
        if rng.random() < .7:
            values['radius_m'] = rng.choice((7., 1.2, rng.uniform(.1, 20.)))
        if rng.random() < .5:
            start = number(rng)
            values.update(sweep_m=path(rng), sweep_start_m=start, sweep_end_m=start+number(rng))
        elif rng.random() < .3:  # nobody looks at the ends of a sweep that is not there
            values.update(sweep_m=(), sweep_start_m=5., sweep_end_m=-3.)
        return values
    if kind == 'GroundRouteProposal':
        nodes = tuple(rng.choice(('G1', 'T1', 'T2', 'T9', 'F2')) for _ in range(rng.choice((2, 3, 6, 14))))
        length = number(rng)
        return dict(vertiport_id='VP001', route_id='ground:VP001:G1:F2:1:0123456789', start_id=nodes[0], goal_id=nodes[-1], node_ids=nodes,
                    path_m=path(rng, len(nodes)), distance_m=length, rank=rng.choice((1, 2, 4)),
                    clear_distance_m=rng.choice((length, length, 0., length*rng.random(), max(0., length-5e-8), length+9e-8)),
                    **({'blocked_by': tuple(rng.choice(('B', 'A', '가', 'UAM10', 'UAM2')) for _ in range(rng.choice((0, 1, 3, 5))))}
                       if rng.random() < .7 else {}))
    if kind == 'GroundRequest':
        return dict(aircraft_id='UAM0004', flight_id='FPL000012', vertiport_id='VP001', route_id='FPL000012:gate_out:0', path_m=path(rng),
                    distance_m=number(rng), speed_mps=number(rng, 5.), max_speed_mps=rng.choice((0., 4.)), radius_m=rng.uniform(.1, 9.),
                    requested_s=rng.choice((0., -5., rng.uniform(0., 90000.))), **({'arrival': True} if rng.random() < .4 else {}))
    values = dict(stop_distance_m=number(rng), speed_limit_mps=rng.choice((0., 4.)))
    if rng.random() < .6:
        values.update(reason=rng.choice(('', '지상 통과 대기: B')), blocked_by=rng.choice(((), ('B',), ('A', 'B'))), route_id='R1')
    return values


KINDS = 'GroundObservation', 'GroundRouteProposal', 'GroundRequest', 'MovementAuthority'


def whole(rng):
    kind = rng.choice(KINDS)
    given = given_for(rng, kind)
    other = given_for(rng, kind)
    if rng.random() < .3 and 'path_m' in given:
        given['path_m'] = [list(item) for item in given['path_m']]
    if rng.random() < .3 and 'point_m' in given:
        given['point_m'] = list(given['point_m'])
    changes = {name: other[name] for name in rng.sample(sorted(other), rng.randrange(0, len(other)))}
    return 'whole', kind, given, changes, rng.randrange(0, len(given)+1)


def broken(rng):
    """One thing wrong in one field, now and then in two."""
    kind = rng.choice(KINDS[:3])
    given = given_for(rng, kind)
    for name in rng.sample(sorted(given), rng.choice((1, 1, 1, 2))):
        if name in ('path_m', 'sweep_m'):
            points = list(given[name] or ((1., 2.),))
            place = rng.randrange(len(points))
            points[place] = rng.choice(((math.nan, 0.), (0., math.inf), (1., 2., 3.), (1.,), (), '12', 'x', (None, 1.), 7, None, (1., '2')))
            given[name] = rng.choice((tuple(points), points, (), [], points[:-1], None, 5))
        elif name == 'point_m':
            given[name] = rng.choice(((math.nan, 0.), (0., -math.inf), (1., 2., 3.), (), '12', 7, None, ('1', 2.), [1., 2.]))
        elif name == 'node_ids':
            given[name] = rng.choice(((), given[name][:1], given[name][1:], given[name][:-1], given[name]+('X',), list(given[name]), 'G1', None, 5))
        elif name == 'rank':
            given[name] = rng.choice((0, -1, True, False, .9, 1.7, '2', 'x', None))
        elif name == 'blocked_by':
            given[name] = rng.choice((('A', 5, 'A'), 'BA', ['B', 'A'], None, 3, ('', 'A')))
        elif name in ('arrival',):
            given[name] = rng.choice((0, 1, False))
        elif name.endswith('_id'):
            given[name] = rng.choice(('', None, 'F2', 'G1'))
        else:
            given[name] = rng.choice(BROKEN_NUMBERS)
    return 'broken', kind, given


def odd(rng):
    kind = rng.choice(KINDS)
    given = given_for(rng, kind)
    for name in sorted(given):
        if name.endswith(('_m', '_mps', '_s')) and isinstance(given[name], float) and rng.random() < .6:
            given[name] = rng.choice((1, 3, True, ('numpy', 2.5)))
    if 'clear_distance_m' in given:
        given.update(clear_distance_m=2, distance_m=3)
    return 'odd', kind, given


def edges():
    observation = dict(aircraft_id='A', vertiport_id='V', point_m=(1., 2.))
    request = dict(aircraft_id='A', flight_id='F', vertiport_id='V', route_id='R', path_m=((0., 0.), (9., 0.)), distance_m=0., speed_mps=0.,
                   max_speed_mps=4., radius_m=7., requested_s=0.)
    proposal = dict(vertiport_id='V', route_id='R', start_id='G', goal_id='F', node_ids=('G', 'F'), path_m=((0., 0.), (9., 0.)), distance_m=9.,
                    rank=1, clear_distance_m=9.)
    for kind, values in (('GroundObservation', dict(observation, sweep_m=((0., 0.), (9., 0.)), sweep_start_m=1., sweep_end_m=1.)),
                         ('GroundRequest', request), ('GroundRouteProposal', proposal)):
        yield 'whole', kind, values, {}, len(values)
        for name in values:
            for value in (*BROKEN_NUMBERS, '', (), True):
                yield 'broken', kind, {**values, name: value}
        for first, second in itertools.combinations(values, 2):  # which of two faults is told
            yield 'broken', kind, {**values, first: None, second: None}
            yield 'broken', kind, {**values, first: math.nan, second: math.nan}
    for low, high in ((0., 0.), (2., 1.), (1., math.nextafter(1., 0.)), (-1., 0.), (0., -1.)):
        yield 'broken', 'GroundObservation', dict(observation, sweep_m=((0., 0.), (9., 0.)), sweep_start_m=low, sweep_end_m=high)
    for clear in (9., 9.+1e-7, 9.+1.1e-7, 9.-1e-7, 9.-1.1e-7, 0.):
        yield 'broken', 'GroundRouteProposal', dict(proposal, clear_distance_m=clear)
    for little in (1e-7, math.nextafter(1e-7, 1.), math.nextafter(1e-7, 0.)):  # the tolerance itself, without rounding
        yield 'broken', 'GroundRouteProposal', dict(proposal, distance_m=0., clear_distance_m=little)
        yield 'broken', 'GroundRouteProposal', dict(proposal, distance_m=little, clear_distance_m=0.)
    yield 'broken', 'GroundRouteProposal', dict(proposal, goal_id='G', node_ids=('G',), path_m=((0., 0.),))
    # A node more than points and the other way round, nodes as a list and as numbers.
    for nodes in (('G', 'M', 'F'), ['G', 'F']):
        yield 'broken', 'GroundRouteProposal', dict(proposal, node_ids=nodes)
    yield 'broken', 'GroundRouteProposal', dict(proposal, path_m=((0., 0.), (4., 0.), (9., 0.)))
    yield 'broken', 'GroundRouteProposal', dict(proposal, start_id='1', node_ids=(1, 'F'))
    # The same path as another object, and as lists.
    yield 'paths', (((0., 0.), (9., 0.)), [(0., 0.), (9., 0.)], ([0., 0.], [9., 0.]), [[0., 0.], [9., 0.]])


def run(case):
    from engine.contracts import ground_operations as module
    kind, name, *rest = case
    if kind == 'paths':
        made = [module.GroundRequest('A', 'F', 'V', 'R', path, 0., 0., 4., 7., 0.) for path in name]
        return [(item.path_m, item == made[0], hash(item) == hash(made[0])) for item in made]
    record = getattr(module, name)
    given = {key: __import__('numpy').float64(value[1]) if type(value) is tuple and value[:1] == ('numpy',) else value
             for key, value in rest[0].items()}

    def shown(item):
        return [(field.name, getattr(item, field.name)) for field in dataclasses.fields(item)] + [getattr(item, 'clear', None)]

    if kind == 'odd':
        return [(key, float(value) if isinstance(value, (int, float)) else value) for key, value in shown(record(**given))[:-1]]
    if kind == 'broken':
        return shown(record(**given))
    changes, places = rest[1:]
    made = record(**given)
    same = record(*[given[key] for key in list(given)[:places]], **{key: given[key] for key in list(given)[places:]}) \
        if list(given) == [field.name for field in dataclasses.fields(record)][:len(given)] else record(**given)

    class Own(record):
        """A stand-in that a test derives from the record."""
        def __init__(self, *values, **named):
            super().__init__(*values, **named)

    def error(action):
        try:
            return action()
        except Exception as problem:
            return type(problem).__name__, str(problem), isinstance(problem, AttributeError)

    first = dataclasses.fields(record)[0].name
    own = Own(**given)
    moved = error(lambda: shown(dataclasses.replace(made, **changes)))
    return (shown(made), repr(made), made == same, made != same, hash(made) == hash(same), hash(made) == hash(tuple(value for _, value in shown(made)[:-1])),
            made == own, own == made, shown(own) == shown(made), len({made, same}), made == tuple(value for _, value in shown(made)[:-1]), made is None,
            moved, dataclasses.asdict(made), dataclasses.astuple(made), dataclasses.is_dataclass(record),
            [(field.name, field.default is dataclasses.MISSING or field.default) for field in dataclasses.fields(record)],
            error(lambda: setattr(made, first, 'x')), error(lambda: delattr(made, first)), error(lambda: setattr(made, 'other', 1)),
            error(lambda: setattr(own, first, 'x')),
            pickle.loads(pickle.dumps(made)) == made, copy.copy(made) == made, copy.deepcopy(made) == made,
            shown(copy.deepcopy(made)) == shown(made), record.__name__, record.__module__, record.__qualname__, record.__match_args__,
            [error(lambda: made < same)[0]])
