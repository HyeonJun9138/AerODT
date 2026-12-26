"""engine/simulation/route_clearance.py: heights of decks and points of a plan, and flights lifted over the roofs under them.

Buildings, ground and window readers are made from plain values inside `run`, the same ones for both sides. What they are
asked is part of the answer: every different question once, in the order it was first asked (a memo may not change more).
The ground is asked without the height that stands in for an unknown one: which height that is shows in the results.

The changes that mutate.py reports as not noticed have no effect:
- the order of equal numbers in min and max, of names in a tuple, of two empty lists; -0.0 or 5e-324 for 0.0; float() or int() of what
  is that number already; any other name for 'highest';
- the sizes of the memos; no check for a missing elevation (calling None ends in the same fallback); log(1); the speed or else the speed;
  a plain sum of two numbers;
- a landing's seconds added in another order: the middle part is exactly 4 as soon as the first one is not 0;
- an ordinary corridor of 300.5 m (a quarter of it is more than the 75 m a flight keeps off the centreline all the same); the tilt of
  a leg that does not say it (every plan does);
- what stands in for unknown ground where the survey has to be complete, and the ground of a pad without a roof: nobody looks at them;
- the outermost step of the climb and descent grades: both ends of a stretch have its floor already;
- where the marks begin: only their differences count; whole points where only latitude and longitude are read;
- the two spans at a point that was put between two of the plan: they are equal and longer than 0.
"""
import copy
import math

EARTH = 111320.
# How a reader of whole windows can fail. The first four switch it off for good, the others end the calculation.
UNREADABLE = (ImportError, AttributeError, OSError, ValueError)
BROKEN = (RuntimeError, KeyError, ZeroDivisionError)
DATUMS = ('msl', 'agl', 'deck:VP001', 'deck:VP002')
DECKS = {'VP001': 41.3, 'VP002': 87.25, '': 5., 'a:b': 6.5}
# The letter of a stage in the route network and where the rotors point at its two ends, as every plan has them.
STAGES = {'gate_out': ('A', 0., 0.), 'takeoff': ('B', 0., 0.), 'climb': ('C', 0., 90.), 'cruise': ('F', 90., 90.),
          'descent': ('G', 90., 0.), 'landing': ('J', 0., 0.), 'gate_in': ('K', 0., 0.), 'charge': ('-', 0., 0.)}


def cases(rng, count):
    yield from edges()
    yield from real()
    while True:
        yield rng.choice((flight, flight, flight, planned, planned, planned, day, questions, deck, sampled, resolved, landing))(rng)


def real():
    """Whole flights of a day over real ground and between real buildings (scratch script of this lane, when it was run)."""
    for taken in captured():  # noqa: F821
        yield ('real', *taken)


# ---------------------------------------------------------------------------------------------------- made inputs

def edges():
    frame = dict(latitude=37.5, longitude=127., heading_deg=30.)
    square = [[-20., -10.], [20., -10.], [20., 10.], [-20., 10.]]
    hills = ('hills', 40., 60., 2.)
    for reference in ('highest', 'lowest', 'mean', 'manual', None, 'other'):
        layout = dict(frame=frame, ground_reference=reference, platform=dict(corners_m=square, height_m=12.5),
                      fatos=[dict(center_m=[3., 4.])], gates=[dict(center_m=(-8, 2.5)), dict(center_m=[60., 0])])
        yield 'deck', layout, hills
        yield 'deck', dict(layout, frame=dict(frame, altitude_m=33.25)), hills
        yield 'deck', dict(layout, frame=dict(frame, altitude_m=None), platform=None), ('hills', 40., 60., .5)
        yield 'deck', dict(ground_reference=reference), hills  # no frame: only a height set by hand can do without
    for corners in (None, [], square[:3], [*square, [0., 0.]], [tuple(corner) for corner in square]):
        yield 'deck', dict(frame=frame, platform=dict(corners_m=corners, height_m=0)), hills
    # A deck with points on the border between two places of 1e-7 degrees: the last bit of their metres decides which one is asked.
    border = [[-15.4, -30.], [18.2, 27.4], [20., 10.], [-12.052202000000001, -12.471987999999998]]
    yield 'deck', dict(frame=dict(latitude=0., longitude=0.), platform=dict(corners_m=border, height_m=3.7)), hills
    yield 'deck', dict(frame=frame), ('flat', None)
    yield 'deck', dict(frame=frame, gates=[{}]), hills
    yield 'deck', dict(frame=dict(latitude=37.5)), hills
    yield 'deck', dict(frame=dict(longitude=127.)), hills

    for answer in (12, 12.5, 0, -0., True, '12.5', 'high', None, math.nan, math.inf, -math.inf, (31.5, 1.), (31.5, 0.), (31.5, 0),
                   [31.5, .25], (31.5, None), (31.5, ''), (31.5, math.nan), (31.5, -1), (31.5, True), (math.nan, 1.), (math.inf, 1.),
                   (None, 1.), ('31.5', 1.), ('x', 1.), (31.5,), (), [], (31.5, 1., 7.), {'height': 3}, 'source missing',
                   *(('raises', kind) for kind in ('OSError', 'ValueError', 'KeyError', 'RuntimeError', 'ZeroDivisionError', 'KeyboardInterrupt'))):
        for fallback in (0., None, 81):
            yield 'sample', answer, 37.5, 127.25, fallback

    for datum in (*DATUMS, 'deck:', 'deck:a:b', 'deck:VP009', 'deck', 'MSL', '', None, 3):
        for altitude in (120, 0, -4.5, 30.48):
            yield 'resolve', altitude, datum, 37.5, 127., 64.275, hills
            yield 'resolve', altitude, datum, 37.5, 127., 64.275, ('flat', None)

    for rate in (.05, .1, .18, .1800001, 1.2, 2., 2, 0., 0, -1.):
        yield 'landing', [(height, rate) for height in (0., .4, .72, .7200001, 4.8, 4.8000001, 30.48, 120, -2.)]

    # A query close to a pole, on the equator, west and south of the zeros, and one that touches posts exactly.
    for lat, lon, radius in ((89.9999, 10., 4.), (0., 0., 15), (0., 0., 111320/3600), (-33.5, -70.25, 170.), (37.5, 127., 0.),
                             (37.5, 127., 0), (-.0001, .0001, 60.5)):
        for ground in (hills, ('hills', 40., 60., .7), ('flat', None), ('flat', 30)):
            for window in (None, 'reads', 'OSError'):
                for fallback in (0., 95.5, math.inf):
                    yield 'questions', survey(ground, [], None, None, window), 150, [('peak', lat, lon, radius, fallback)]
    # Windows whose edge lies so close to a post that the last bit of the radians, of the smallest cosine or a metre more in a
    # degree would move it by one.
    yield 'questions', survey(hills, [], None, None, None), 150, [('peak', *place, 0.) for place in (
        (33.5632, 0., 180.3673281402003), (34.2996, 0., 25.54491669195821), (33.1742, 0., 25.882233761165683), (90., 0., .6184444444444446),
        (0., 0., 30.922361111111112))]
    # Along the equator: 50 m and 150 m exactly and the next number above 150, for the samples of a stretch; 1500 m and the
    # next number above it, for the stretches of a leg.
    for lon in (.0004496608029593653, .0013489824088780957, .001348982408878096):
        yield 'questions', survey(('flat', 30.), [(0., lon/2, 40.)], None, True, None), 150, [('floor', (0., 0.), (0., lon), 12.)]
    for lon in (.013489824088780957, .01348982408878096):
        yield 'flight', survey(('flat', 30.), [(0., .007, 90.)], None, True, 'reads'), 150, [
            ('cruise', 'exact', [(0., 0., 100.), (0., lon, 100.)], 9., 40.)], 30., {}
    # How far beside the path roofs count, where the last bit of the room for the airframe shows.
    yield 'questions', survey(('flat', 30.), [], None, None, None), 43.00000000000001, []
    # Coverage that is required, and each way it can be missing.
    pad = (37.5, 127.)
    for require in (True, False, None):
        for roofs, gap in (([], None), ([], 127.0001), ([(37.5, 127., 35.)], None), ([(37.5, 127., 9.)], None), ([(37.5, 127., .4)], None),
                       ([(37.5, 127., -3.)], None)):
            for ground in (('flat', 30.), ('flat', None), ('flat', 0)):
                for window in (None, 'reads', *(kind.__name__ for kind in (*UNREADABLE, *BROKEN))):
                    yield 'questions', survey(ground, roofs, gap, require, window), 150, [
                        ('pad', *pad, 45., 28., 'FATO 1'), ('pad', *pad, 39., 28., '이륙'), ('floor', pad, (37.5008, 127.0004), 12.),
                        ('floor', pad, (37.5008, 127.0004), 12.), ('floor', pad, (37.5008, 127.0004), 31), ('floor', pad, pad, 12.)]
    # Ground and roof together under 2 m: there the order in which the two margins are added shows in the last bit.
    low = [(37.5+k*.005, 127.0001, .11+k*.0371) for k in range(40)]
    yield 'questions', survey(('flat', .3), low, None, None, 'reads'), 150, [('floor', (lat, 127.), (lat, 127.0002), 12.) for lat, *_ in low]
    here, up = (37.5, 127., 30.), (37.5, 127., 70.)
    flown = [('takeoff', 'off', [here, up], 10., 4.), ('climb', 'up', [up, (37.503, 127., 100.)], 9., 40.),
             ('landing', 'down', [(37.503, 127., 100.), (37.503, 127., 20.)], 60., 0.)]
    slanted = [('takeoff', 'off', [here, (37.5002, 127.0001, 70.)], 10., 4.), ('climb', 'up', [(37.5002, 127.0001, 70.), (37.503, 127., 100.)], 9., 40.),
               ('landing', 'down', [(37.503, 127., 100.), (37.5029, 127.0001, 20.)], 60., 0.)]
    tower = [(37.502, 127.0005, 160.)]
    for phases in ([], [('cruise', 'x', [here], 0.)], [('cruise', 'x', [], 0.)], [('takeoff', 'x', [], 0.)], flown[:1], flown[1:2], flown[1:],
                   flown, flown[::-1], [('takeoff', 'one', [here], 3., 2.), *flown[1:]],
                   [('takeoff', 'three', [here, (37.5, 127., 50.), up], 3., 2.), *flown[1:]],
                   [('climb', 'still', [here, here, up, up], 3., 2.)], [('cruise', 'still', [up, up], 3., 2.), *flown[1:]],
                   [flown[0], ('climb', 'far', [up, (37.5135, 127., 100.), (37.5139, 127., 100.)], 9., 40.)], slanted):
        for roofs in ([], tower, [(37.5, 127., 25.)]):  # the last one higher than the deck, lower than the hover over it
            yield 'flight', survey(('flat', 30.), roofs, None, True, 'reads'), 150, phases, 30., {'takeoff': 10., 'landing': 10.}
    yield 'flight', survey(('flat', 30.), tower, None, True, 'reads'), 150, flown, 30., {'landing': 10.}
    yield 'flight', survey(('flat', 30.), tower, None, True, 'reads'), 10, [
        ('cruise', 'touching', [(37.5, 127., 235.), (37.503, 127., 235.)], 9., 40.)], 30., {}
    # Roofs that ask for the height 0: how far a flight below it is lifted is the number itself.
    even = survey(('flat', -50.), [(0., .0015, 5.)], None, None, 'reads')
    for below in (.0005, .001, .0010000000000000002, .0011, .125, .375, .5, 2.675):
        yield 'flight', even, 150, [('takeoff', 'off', [(0., 0., -60.), (0., 0., -below)], 10., 4.),
                                    ('climb', 'up', [(0., 0., -below), (0., .003, -below)], 9., 40.),
                                    ('landing', 'down', [(0., .003, -below), (0., .003, -60.)], 60., 0.)], 30., {'takeoff': 10., 'landing': 10.}
    # A leg of three times 500 m, lifted over its first third by twice the smallest bend that is kept, and the next numbers.
    third = .013489824088780957
    for below in (1.9999999999999995e-6, 2e-6, 2.0000000000000003e-6, 2.0000000000000008e-6):
        yield 'flight', survey(('flat', -50.), [(0., .0009, 5.), (0., .027, 5.)], None, None, 'reads'), 150, [
            ('cruise', 'bend', [(0., 0., -below), (0., third, -below), (0., .027, -.5)], 9., 40.)], 30., {}
    for supplied in (None, {}, dict(links=[]), dict(links=[dict(segment='F', width_m=None), dict(segment='C', width_m=20)]),
                     dict(links=[dict(segment='F', width_m=120), dict(width_m=10)]), dict(links=[dict(segment='F', width_m=60.)])):
        yield 'planned', plan_of([leg('cruise', [[127., 37.5, 300., 'msl'], [127.01, 37.5, 300, 'agl']], 40.)]), supplied, 60., None, 'VP001', 'VP002'
    yield 'planned', plan_of([leg('charge', [[127., 37.5, 0., 'deck:VP001']], 0.)]), None, 60., None, 'VP001', 'VP002'
    for ends in (('VP001', 'VP002'), ('VP008', 'VP009')):  # the last two are not known
        yield 'planned', plan_of([]), None, 60., survey(('flat', 30.), [], None, True, 'reads'), *ends
    for missing in ('legs', 'departure', 'arrival'):
        plan = plan_of([])
        del plan[missing]
        yield 'planned', plan, None, 60., survey(('flat', 30.), [], None, True, 'reads'), 'VP001', 'VP002'
        yield 'planned', plan, None, 60., None, 'VP001', 'VP002'  # its ends count only for the roofs
    for missing in ('stage', 'path', 'speed_mps', 'duration_s', 'name'):
        plan = plan_of([leg('climb', [[127., 37.5, 300., 'msl']], 40.)])
        del plan['legs'][0][missing]
        yield 'planned', plan, None, 60., None, 'VP001', 'VP002'
    yield from numbers_that_are_none()
    for failure in (None, *UNREADABLE, *BROKEN, TypeError, IndexError):
        yield 'behind', failure and failure.__name__, True
    # A terrain without a function for many places (no such one is in the program) was never asked for a window. Now it is, place by place, and only the
    # errors that a window survives still end the same: without one the answer is the terrain's own ground and no longer that of the day.
    for failure in UNREADABLE:
        yield 'behind', failure.__name__, False


def numbers_that_are_none():
    """NaN and infinity in every place where a calculation of the day goes on with them or says what is wrong."""
    flat, roof = ('flat', 30.), [(37.5, 127.0005, 35.)]
    here, up = (37.5, 127., 30.), (37.5, 127., 70.)
    flown = [('takeoff', 'off', [here, up], 10., 4.), ('climb', 'up', [up, (37.503, 127., 100.)], 9., 40.),
             ('cruise', 'on', [(37.503, 127., 100.), (37.505, 127.002, 100.)], 9., 40.),
             ('landing', 'down', [(37.505, 127.002, 100.), (37.505, 127.002, 20.)], 60., 2.)]
    for value in (math.nan, math.inf, -math.inf):
        for window in (None, 'reads'):
            asked = [('peak', 37.5, value, 15., 0.), ('peak', 37.5, 127., value, 0.), ('peak', 37.5, 127., 15., value),
                     ('pad', 37.5, value, 45., 28., 'FATO'), ('pad', 37.5, 127., value, 28., 'FATO'), ('pad', 37.5, 127., 45., value, 'FATO'),
                     ('floor', (37.5, 127.), (37.5, 127.001), value)]
            if value != value:  # the cosine of an infinite latitude is an error of its own
                asked.append(('peak', value, 127., 15., 0.))
            for ground in (flat, ('flat', None), ('flat', value)):
                for require in (None, True):
                    yield 'questions', survey(ground, roof, None, require, window), 150, asked
            yield 'questions', survey(flat, [(37.5, 127.0005, value)], None, None, window), 150, asked
            yield 'questions', survey(flat, roof, None, None, window), value, [('floor', (37.5, 127.), (37.5, 127.001), 12.)]
        for roofs in ([], [(37.502, 127.0005, 160.)]):
            for number in range(len(flown)):
                for end in range(2):
                    phases = [(stage, label, [list(point) for point in points], *more) for stage, label, points, *more in flown]
                    phases[number][2][end][2] = value
                    phases = [(stage, label, [tuple(point) for point in points], *more) for stage, label, points, *more in phases]
                    yield 'flight', survey(flat, roofs, None, None, 'reads'), 150, phases, 30., {'takeoff': 10., 'landing': 10.}
            for timed in ([(*phase[:3], value, phase[4]) for phase in flown], [(*phase[:4], value) for phase in flown]):
                yield 'flight', survey(flat, roofs, None, None, 'reads'), 150, timed, 30., {'takeoff': 10., 'landing': 10.}
            yield 'flight', survey(('flat', None), roofs, None, None, 'reads'), 150, flown, value, {'takeoff': value, 'landing': 10.}
        for reference in ('highest', 'lowest', 'mean', 'manual'):
            yield 'deck', dict(frame=dict(latitude=37.5, longitude=127., altitude_m=value), ground_reference=reference), ('flat', 30.)
            yield 'deck', dict(frame=dict(latitude=37.5, longitude=127.), ground_reference=reference, platform=dict(height_m=value)), ('flat', 30.)
            yield 'deck', dict(frame=dict(latitude=37.5, longitude=127.), ground_reference=reference), ('flat', value)
        yield 'landing', [(value, 1.2), (30., value), (value, value)]
        yield 'resolve', value, 'msl', 37.5, 127., 64.275, flat
        yield 'resolve', 30., 'agl', 37.5, 127., value, ('flat', None)
        yield 'planned', plan_of([dict(leg('cruise', [[127., 37.5, value, 'msl'], [127.01, 37.5, 300., 'agl']], value), duration_s=value)]), dict(
            links=[dict(segment='F', width_m=value), dict(segment='F', width_m=200.)]), 60., None, 'VP001', 'VP002'
        yield 'planned', plan_of([leg('cruise', [[127., 37.5, 300., 'msl'], [127.01, 37.5, 300., 'agl']], 40.)]), dict(
            links=[dict(segment='F', width_m=200.), dict(segment='F', width_m=value)]), 60., None, 'VP001', 'VP002'


def survey(ground, roofs, gap, require, window):
    """The ground, the roofs on it, the longitude west of which no roof is known, whether that matters, the window reader."""
    return dict(ground=ground, roofs=roofs, gap=gap, require=require, window=window)


def ground_of(rng):
    if rng.random() < .15:
        return 'flat', rng.choice((None, 30, rng.uniform(0, 200)))
    return 'hills', rng.uniform(0, 80), rng.choice((0., 5., rng.uniform(0, 150))), rng.choice((2., 2., 2., .999, .9))


def surveyed(rng, path):
    """Roofs close to this path, seldom a gap in the survey."""
    roofs = []
    for _ in range(rng.choice((0, 0, 1, 2, 4, 9))):
        lat, lon = rng.choice(path)[:2]
        roofs.append((lat+rng.gauss(0, 130)/EARTH, lon+rng.gauss(0, 130)/88300., rng.choice((rng.uniform(3, 60), rng.uniform(20, 250), 40))))
    gap = None if rng.random() < .8 else rng.choice(path)[1]+rng.gauss(0, .001)
    ground = ground_of(rng)
    window = rng.choice((None, 'reads', 'reads', 'reads', 'reads', *(kind.__name__ for kind in UNREADABLE), rng.choice(BROKEN).__name__))
    return survey(ground, roofs, gap, rng.choice((None, False, True)), window)


def polyline(rng, start, legs, metres, climb=0.):
    points, bearing = [start], rng.uniform(0, 2*math.pi)
    for _ in range(legs):
        lat, lon, height = points[-1]
        step = 0. if rng.random() < .03 else rng.choice((rng.uniform(1, metres), 50., 500., 100.))
        bearing += rng.gauss(0, .4)
        points.append((lat+step*math.cos(bearing)/EARTH, lon+step*math.sin(bearing)/(EARTH*math.cos(math.radians(lat))),
                       height if rng.random() < .3 else height+climb*step+rng.gauss(0, 3)))
    return points


def phases_of(rng, metres=1500.):
    """The stages of a flight in their order; now and then one is missing or has another shape."""
    lat, lon, deck = rng.choice(((37.5, 127., 45.), (37.55, 126.98, 80), (35.53, 129.35, 22.5), (-33.4, -70.6, 560.), (.0004, -.0003, 10.)))
    start = (lat+rng.gauss(0, .02), lon+rng.gauss(0, .02), deck)
    hover = (start[0]+rng.choice((0., 0., 0., .0001)), start[1], deck+rng.choice((15.24, 25, 60.)))
    phases = [('gate_out', 'G1', [(start[0]-.0003, start[1], deck), start], 30., 3.),
              ('takeoff', 'F1 이륙', [start, hover], rng.uniform(4, 20), rng.choice((2.5, 1.2, 0., .05)))]
    for stage, climb in (('climb', .08), ('cruise', 0.), ('descent', -.06)):
        points = polyline(rng, phases[-1][2][-1], rng.choice((1, 1, 2, 3, 5)), metres, climb)
        if stage == 'cruise' and rng.random() < .2:  # drawn apart from the climb: no common point
            points[0] = (points[0][0], points[0][1]+.0001, points[0][2])
        phases.append((stage, f'구간 {stage}', points, rng.uniform(10, 200), rng.choice((20, 40., 55.5))))
    above = phases[-1][2][-1]
    end = (*above[:2], above[2]-rng.choice((15.24, 40.)))
    phases += [('landing', 'F2 착륙', [above, end], rng.uniform(10, 60), rng.choice((1.2, 2., 0.))),
               ('gate_in', 'G2', [end, (end[0]+.0002, end[1], end[2])], 25., 3.)]
    if rng.random() < .2:
        del phases[rng.randrange(len(phases))]
    if rng.random() < .1:
        at = rng.randrange(len(phases))
        stage, label, points, *others = phases[at]
        phases[at] = (stage, label, rng.choice((points[:1], [*points, points[-1]], points[::-1])), *others)
    if rng.random() < .3:
        phases = [(*phase, detail_of(rng)) for phase in phases]
    return phases


def detail_of(rng):
    return rng.choice(({}, dict(segment='F', right_offset_m=75., right_room_m=55.), dict(tilt=(0., 90.), taxi_nodes=['G1', 'F1']),
                       dict(building_clearance=dict(samples=3, covered_samples=2, terrain_fallback_samples=1, clearance_m=30., maximum_raise_m=1.5))))


def flight(rng):
    phases = phases_of(rng, rng.choice((300., 1500., 1500., 4000.)))
    path = [point for phase in phases for point in phase[2]] or [(37.5, 127., 0.)]
    pads = {'takeoff': rng.uniform(0, 60), 'landing': rng.choice((rng.uniform(0, 60), 30))}
    return 'flight', surveyed(rng, path), rng.choice((150, 150., 30., 80.)), phases, rng.uniform(0, 60), pads


def day(rng):
    """Several flights through one survey, as a day plans them: the same stretches again, the other way round, higher, with other ground."""
    first = phases_of(rng, rng.choice((300., 1500.)))
    path = [point for phase in first for point in phase[2]] or [(37.5, 127., 0.)]
    ground, flights = rng.uniform(0, 60), []
    for _ in range(rng.randrange(2, 6)):
        phases, lift = first, rng.uniform(-40, 80)
        if rng.random() < .3:
            phases = [(stage, label, points[::-1], *more) for (stage, label, *_), (_, _, points, *more) in zip(first, first[::-1])]
        if rng.random() < .4:
            phases = [(stage, label, [(lat, lon, height+lift) for lat, lon, height in points], *more) for stage, label, points, *more in phases]
        if rng.random() < .2:
            phases = phases_of(rng, 1500.)
        flights.append((phases, rng.choice((ground, ground, rng.uniform(0, 60))), dict(takeoff=rng.uniform(0, 60), landing=ground)))
    return 'day', surveyed(rng, path), rng.choice((150, 150., 30., 80.)), flights


def questions(rng):
    """Several questions to one survey, some of them again: what is remembered must not show."""
    path = polyline(rng, (37.5+rng.gauss(0, .1), 127.+rng.gauss(0, .1), rng.uniform(20, 90)), 5, 600.)
    asked = []
    for _ in range(rng.randrange(2, 12)):
        lat, lon, height = rng.choice(path)
        fallback = rng.choice((0., 12.5, 31, math.inf))
        asked.append(rng.choice((
            ('peak', lat, lon, rng.choice((15., 60., 170., rng.uniform(1, 250))), fallback),
            ('pad', lat, lon, height, fallback, 'FATO'),
            ('floor', (lat, lon), rng.choice(path)[:2], fallback),
            ('floor', (lat, lon), (lat+.0003, lon), fallback),
            asked[-1] if asked else ('floor', (lat, lon), (lat, lon), fallback))))
    return 'questions', surveyed(rng, path), rng.choice((150., 10.)), asked


def leg(stage, path, speed, **more):
    segment, start, end = STAGES[stage]
    return dict(stage=stage, segment=segment, name=f'{stage} 구간', path=path, speed_mps=speed, duration_s=31.4, tilt_start_deg=start,
                tilt_end_deg=end, **more)


def plan_of(legs):
    return dict(legs=legs, departure=dict(deck_height_m=12.5), arrival=dict(deck_height_m=30))


def planned(rng):
    legs = []
    phases = phases_of(rng, 1200.)
    for stage, _, points, duration, speed, *_ in phases:
        datum = 'deck:VP001' if stage in ('gate_out', 'takeoff') else 'deck:VP002' if stage in ('landing', 'gate_in') else None
        path = [[round(lon, 7), round(lat, 7), rng.choice((0., 15.24, 25)) if datum else round(height, 2), datum or rng.choice(DATUMS)]
                for lat, lon, height in points]
        more = {}
        if stage in ('gate_out', 'gate_in'):
            more['taxi_nodes'] = ['G1', 'N2', 'F1']
            if len(points) == 2 and rng.random() < .7:
                length = 33.4
                more['ground_motion'] = dict(times_s=[0., duration], distances_m=[0., length], speeds_mps=[0., 3.], headings_deg=[10., 12.])
        elif stage in ('climb', 'cruise', 'descent'):
            more['waypoints'] = [f'wp:{index}' for index in range(len(points))]
        legs.append(dict(leg(stage, path, speed, **more), duration_s=round(duration, 1)))
        if rng.random() < .1:
            legs.append(leg('charge', [path[-1], path[-1]] if path else [], 0.))
    links = [dict(segment=rng.choice('CFFFG'), width_m=rng.choice((None, 0, 120, 300., 80.5, 40, 1000.))) for _ in range(rng.randrange(0, 6))]
    supplied = rng.choice((None, {}, dict(links=links), dict(links=links)))
    path = [point for phase in phases for point in phase[2]] or [(37.5, 127., 0.)]
    clearance = None if rng.random() < .2 else surveyed(rng, path)
    return 'planned', plan_of(legs), supplied, rng.uniform(20, 120), clearance, rng.choice(('VP001', 'VP002')), 'VP002'


def deck(rng):
    width, depth, turn = rng.uniform(5, 60), rng.uniform(5, 60), rng.uniform(0, 6.3)
    corners = [[x*math.cos(turn)-y*math.sin(turn), x*math.sin(turn)+y*math.cos(turn)]
               for x, y in ((-width, -depth), (width, -depth), (width, depth), (-width, depth))]
    spot = lambda: dict(center_m=[rng.uniform(-width, width), rng.uniform(-depth, depth)])  # noqa: E731
    lat, lon = rng.choice(((37.5, 127.), (37.5, 127.), (0., 0.)))
    layout = dict(frame=dict(latitude=lat+rng.gauss(0, .2)*(lat != 0), longitude=lon+rng.gauss(0, .2)*(lon != 0), heading_deg=rng.uniform(0, 360),
                             altitude_m=rng.choice((None, 0, rng.uniform(0, 300)))),
                  platform=dict(corners_m=rng.choice((corners, corners, corners, corners[:3], [])), height_m=rng.choice((None, 0., 12, rng.uniform(0, 200)))))
    reference = rng.choice(('highest', 'lowest', 'mean', 'manual', None))
    if reference:
        layout['ground_reference'] = reference
    for name in ('fatos', 'gates'):
        if rng.random() < .9:
            layout[name] = [spot() for _ in range(rng.randrange(0, 5))]
    return 'deck', layout, ground_of(rng)


def sampled(rng):
    height = rng.uniform(-20, 800)
    answer = rng.choice((height, (height, rng.choice((0., 1., rng.random()))), [height, rng.random()]))
    return 'sample', answer, rng.uniform(-90, 90), rng.uniform(-180, 180), rng.choice((None, rng.uniform(0, 90)))


def resolved(rng):
    return ('resolve', rng.choice((rng.uniform(0, 900), rng.randrange(900))), rng.choice((*DATUMS, 'deck:a:b')), 37.5+rng.gauss(0, .1),
            127.+rng.gauss(0, .1), rng.uniform(0, 100), ground_of(rng))


def landing(rng):
    return 'landing', [(rng.choice((rng.uniform(0, 8), rng.uniform(0, 150))), rng.choice((rng.uniform(.1, 2.5), rng.uniform(.1, .2)))) for _ in range(20)]


# ------------------------------------------------------------------------------------------------------- the world

class World:
    """What a survey asks for, and a note of every question."""

    def __init__(self, given):
        self.given, self.asked = given, {}
        if given['require'] is not None:
            self.require_coverage = given['require']

    def note(self, *question):
        self.asked.setdefault(question)

    def height(self, lat, lon):
        kind, base, *more = self.given['ground']
        if kind == 'flat':
            return base
        size, known = more
        value = lat*2617.3+lon*1933.7
        value -= math.floor(value)
        return base+size*value if value <= known else None

    def ground(self, lat, lon, fallback):
        self.note('ground', lat, lon)
        height = self.height(lat, lon)
        return fallback if height is None else height

    def top_agl(self, lat, lon, radius):
        self.note('roof', lat, lon, radius)
        if self.given['gap'] is not None and lon < self.given['gap']:
            return None
        return max((height for north, east, height in self.given['roofs'] if math.hypot((north-lat)*EARTH, (east-lon)*88300.) <= radius),
                   default=0.)

    def window(self, south, north, west, east, scale):
        self.note('window', south, north, west, east, scale)
        if self.given['window'] != 'reads' and (south+west) % 3 == 0:
            raise {kind.__name__: kind for kind in (*UNREADABLE, *BROKEN)}[self.given['window']]('window')
        heights = [self.height(row/scale, col/scale) for row in range(south, north+1) for col in range(west, east+1)]
        known = [height for height in heights if height is not None]
        return float(max(known, default=-math.inf)), len(known) < len(heights)


class Kept:
    """The answers a real survey gave, by question."""

    def __init__(self, answers, require):
        self.answers, self.require_coverage, self.asked = answers, require, {}

    def reply(self, *question):
        self.asked.setdefault(question)
        return self.answers[question]

    def top_agl(self, *question):
        return self.reply('roof', *question)

    def window(self, *question):
        return self.reply('window', *question)

    def ground(self, lat, lon, fallback):
        height = self.reply('ground', lat, lon)
        return fallback if height is None else height


def clearance_over(world, capture_m, window):
    from engine.simulation.route_clearance import RouteClearance
    return RouteClearance(world, world.ground, capture_m, **({} if window is None else dict(terrain_window=window)))


# --------------------------------------------------------------------------------------------------------- running

def run(case):
    from engine.simulation import route_clearance as module
    kind, *given = case
    return globals()['run_'+kind](module, *given)


def run_deck(module, layout, ground):
    world = World(survey(ground, [], None, None, None))
    return attempt(module.deck_height, layout, world.ground), list(world.asked)


def run_sample(module, answer, lat, lon, fallback):
    asked = []

    def elevation(*place):
        asked.append(place)
        if isinstance(answer, tuple) and answer[:1] == ('raises',):
            raise {kind.__name__: kind for kind in (OSError, ValueError, KeyError, RuntimeError, ZeroDivisionError, KeyboardInterrupt)}[answer[1]]('x')
        return answer

    try:
        return module.sample_height(None if answer == 'source missing' else elevation, lat, lon, fallback), asked
    except KeyboardInterrupt:
        return 'stopped', asked


def run_resolve(module, altitude, datum, lat, lon, decks, ground):
    world = World(survey(ground, [], None, None, None))
    return attempt(module.resolve_height, altitude, datum, lat, lon, decks, DECKS.__getitem__, world.ground), list(world.asked)


def run_landing(module, landings):
    return [attempt(module.vertical_landing_s, *given) for given in landings]


def run_questions(module, given, capture_m, questions):
    world = World(given)
    clearance = clearance_over(world, capture_m, world.window if given['window'] else None)
    asked = dict(peak=clearance.ground_peak, floor=clearance.segment_floor, pad=clearance.check_pad)
    return (clearance.side_m, clearance.require_coverage, [attempt(asked[name], *arguments) for name, *arguments in questions], list(world.asked))


def run_flight(module, given, capture_m, phases, fallback, pads, world=None):
    world = world or World(given)
    clearance = clearance_over(world, capture_m, world.window if given is None or given['window'] else None)
    return (*protected(clearance, phases, fallback, pads), list(world.asked))


def run_day(module, given, capture_m, flights):
    world = World(given)
    clearance = clearance_over(world, capture_m, world.window if given['window'] else None)
    return [protected(clearance, *flown) for flown in flights], list(world.asked)


def protected(clearance, phases, fallback, pads):
    from engine.simulation.mission_phases import Phase
    flown = [Phase(*copy.deepcopy(phase)) for phase in phases]  # with details of their own: a phase no longer keeps the caller's
    before = list(flown)
    answer = attempt(clearance.protect, flown, fallback, pads)
    return ('raised' if isinstance(answer, tuple) else answer is flown, answer if isinstance(answer, tuple) else None,
            [any(phase is old for old in before) for phase in flown], [shape(phase) for phase in flown], [shape(phase) for phase in before])


def run_behind(module, failure, many):
    """The ground is read through the day's own elevation, and behind that lies a terrain written in Python."""
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
    clearance = clearance_over(World(survey(('flat', 12.5), [], None, None, None)), 150, OperationsElevation(Terrain(failure, many)).terrain_window)
    return [attempt(clearance.ground_peak, 37.5, 127., 15., 7.) for _ in range(2)]


class Terrain:
    """40 m everywhere, or an error of this kind. One that cannot read many places at once has no function for it."""

    def __init__(self, failure, many):
        self.failure = failure
        if many:
            self.sample_many = self.read_many

    def sample(self, longitude, latitude):
        if self.failure:
            raise {kind.__name__: kind for kind in (*UNREADABLE, *BROKEN, TypeError, IndexError)}[self.failure]('terrain')
        return 40., 1.

    def read_many(self, longitudes, latitudes):
        import numpy
        height, coverage = self.sample(None, None)
        return numpy.full(len(longitudes), height), numpy.full(len(longitudes), coverage)


def run_planned(module, plan, supplied, decks, given, origin, destination):
    world = World(given or survey(('hills', 20., 90., 2.), [], None, None, None))
    clearance = clearance_over(world, 150, world.window if given['window'] else None) if given else None
    resolve = lambda altitude, datum, lat, lon, mean: module.resolve_height(  # noqa: E731
        altitude, datum, lat, lon, mean, DECKS.__getitem__, world.ground)
    answer = attempt(module.projected_phases, plan, supplied, decks, resolve, clearance, DECKS.__getitem__, origin, destination)
    return answer if isinstance(answer, tuple) else [shape(phase) for phase in answer], list(world.asked)


def run_real(module, kind, arguments, answers, require):
    """A call of a flown day. Its survey answers as the real one did, and only what the real one was asked."""
    world = Kept(answers, require)
    if kind == 'protect':
        return run_flight(module, None, *arguments, world=world)
    if kind == 'deck':
        return attempt(module.deck_height, *arguments, world.ground)
    plan, supplied, decks, origin, destination, heights, capture_m = arguments
    clearance = clearance_over(world, capture_m, world.window)
    resolve = lambda altitude, datum, lat, lon, mean: module.resolve_height(  # noqa: E731
        altitude, datum, lat, lon, mean, heights.__getitem__, world.ground)
    answer = attempt(module.projected_phases, plan, supplied, decks, resolve, clearance, heights.__getitem__, origin, destination)
    return answer if isinstance(answer, tuple) else [shape(phase) for phase in answer]


def attempt(question, *arguments):
    try:
        return question(*arguments)
    except Exception as error:
        return 'raised', type(error).__name__, str(error)


def shape(phase):
    """A phase as plain values. None means nothing in its detail, and an empty taxi clock counts as none."""
    detail = {name: phase.detail[name] for name in sorted(phase.detail.keys()) if phase.detail[name] is not None}
    if not detail.get('ground_motion', True):
        del detail['ground_motion']
    if 'building_clearance' in detail:
        detail['building_clearance'] = dict(detail['building_clearance'])
    return (phase.stage, phase.label, [tuple(point) for point in phase.points], list(phase.marks), phase.distance_m, phase.duration_s,
            phase.speed_mps, detail)
