"""models/terminal_paths.py: whether two configured terminal paths come too close."""
import math
from types import SimpleNamespace

KINDS = ('departure', 'arrival')


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 900 --call models.terminal_paths:conflict ...:clear_of ...:segment_distance
    yield from captured()
    level = [(37., 127., 100.), (37.001, 127., 100.)]
    yield 'segments', (route(('descent', level), ('landing', level[:1]), ('gate_in', level), ('landing', [])), 'arrival'), {}
    yield 'conflict', (route(('descent', level)), 'arrival', route(), 'arrival', 120., 45.), {}
    yield 'conflict', (route(('descent', level)), 'departure', route(('descent', level)), 'arrival', 120., 45.), {}
    yield 'conflict', (route(('descent', level)), 'arrival', route(('descent', level)), 'arrival', 0., 0.), {}
    yield 'clear_of', (route(), 'departure', (37., 127., 100.), 120, 45), {}
    yield 'clear_of', (route(('climb', level)), 'departure', (37., 127., 145.), 120, 45), {}
    yield 'clear_of', (route(('climb', level)), 'departure', (37., 127., 145.0000001), 120, 45), {}
    # 0.25 m apart in both directions: exactly between two shown digits. Then 1e-9 m, the tolerance itself.
    beside, here = 2.2457779374775424e-06, [(0., 0., 100.), (0., .001, 100.)]
    yield 'conflict', (route(('climb', here)), 'departure', route(('climb', [(beside, 0., 100.25), (beside, .001, 100.25)])), 'departure', 120., 45.), {}
    yield 'conflict', (route(('climb', [(0., 0., 0.), (0., .001, 0.)])), 'departure', route(('climb', [(0., 0., 1e-9), (0., .001, 1e-9)])), 'departure',
                       0., 0.), {}
    for points in (((0, 0), (0, 0), (2, 0), (3, 0)), ((0, 0), (1, 0), (2, 0), (3, 0)), ((0, 0), (4, 4), (0, 4), (4, 0)),
                   ((0, 0), (4, 0), (4, 0), (4, 9)), ((0, 0), (0, 0), (0, 0), (0, 0)), ((0, 0), (9, 0), (2, 0), (3, 0))):
        yield 'segment_distance', points, {}
    while True:
        yield rng.choice((conflict, conflict, conflict, clear, clear, distance, distance, limited, limited, limited, limited, pieces,
                          crossing, crossing, at_the_edge, edge))(rng)


def route(*phases):
    return [(stage, points) for stage, points in phases]


def near(rng, origin, spread_m):
    return (origin[0]+rng.gauss(0, spread_m)/111320., origin[1]+rng.gauss(0, spread_m)/88300., origin[2])


def terminal(rng, origin, spread_m):
    """The four stages of a flight around one pad, with the vertical legs over the pad itself."""
    pad, top = near(rng, origin, spread_m), rng.choice((40., 60., rng.uniform(20, 120)))
    ground = rng.choice((30., 30., rng.uniform(0, 60)))
    over, below = (pad[0], pad[1], ground+top), (pad[0], pad[1], ground)
    way = [over]
    for _ in range(rng.randrange(1, 6)):
        last = way[-1]
        way.append((last[0]+rng.gauss(0, .003), last[1]+rng.gauss(0, .003), rng.choice((last[2], last[2]+rng.uniform(-40, 90)))))
    container = rng.choice((tuple, tuple, list))
    way, below, over = [container(p) for p in way], container(below), container(over)
    if rng.random() < .1:
        way.insert(1, way[0])
    return route(('gate_out', [below, over]), ('takeoff', [below, over]), ('climb', way), ('cruise', [way[-1], container(near(rng, origin, 5000))]),
                 ('descent', way[::-1]), ('landing', [over, below]), ('gate_in', [below, below]))


def limits(rng):
    return rng.choice((120., 120, 150., rng.uniform(0, 400))), rng.choice((45., 45, 50., 0., rng.uniform(0, 90)))


def conflict(rng):
    origin = (37.5+rng.gauss(0, .1), 127.+rng.gauss(0, .1), 0.)
    spread = rng.choice((50., 300., 1500.))
    first, second = terminal(rng, origin, spread), terminal(rng, origin, spread)
    return 'conflict', (first, rng.choice(KINDS), second, rng.choice(KINDS), *limits(rng)), {}


def clear(rng):
    origin = (37.5+rng.gauss(0, .1), 127.+rng.gauss(0, .1), 0.)
    path = terminal(rng, origin, 200.)
    along = rng.choice([p for stage, points in path[1:3] for p in points])
    position = near(rng, along, rng.choice((0., 60., 200.)))
    position = (*position[:2], position[2]+rng.choice((0., 45., -45., rng.uniform(-90, 90))))
    return 'clear_of', (path, rng.choice(KINDS), position, *limits(rng)), {}


def edge(rng):
    """The limit at which the answer changes, to the last bit; the answer itself is rounded or only yes or no."""
    (_, (first, first_kind, second, second_kind, *limit), _), (_, (path, kind, position, *_), _) = conflict(rng), clear(rng)
    vertical = rng.random() < .3
    if rng.random() < .4:
        return 'least_clear', (path, kind, position, limit[not vertical], vertical), {}
    return 'least_conflict', (first, first_kind, second, second_kind, limit[not vertical], vertical), {}


def to_segment(p, a, b):
    """How far p is from the way from a to b, worked out as the module does it, so that a limit can lie exactly there."""
    dx, dy = b[0]-a[0], b[1]-a[1]
    length = dx*dx+dy*dy
    t = max(0.0, min(1.0, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)) if length else 0.0
    return math.hypot(p[0]-a[0]-t*dx, p[1]-a[1]-t*dy)


def crossing(rng):
    """Two straight ways, each climbing or sinking, with limits close to what separates them."""
    origin = (37.5+rng.gauss(0, .1), 127.+rng.gauss(0, .1), 0.)
    a, b, c, d = ((*near(rng, origin, 400.)[:2], rng.uniform(40, 220)) for _ in range(4))
    gap = max(min(a[2], b[2]), min(c[2], d[2]))-min(max(a[2], b[2]), max(c[2], d[2]))
    vertical = max(0., gap+rng.choice((0., 0., rng.uniform(-3, 3), rng.uniform(0, 60))))
    scale = 111320.0*math.cos(math.radians(a[0]))
    points = [((p[0]-a[0])*111320.0, (p[1]-a[1])*scale) for p in (a, b, c, d)]
    apart = min(to_segment(points[i], points[j], points[k]) for i, j, k in ((0, 2, 3), (1, 2, 3), (2, 0, 1), (3, 0, 1)))
    horizontal = max(0., apart+rng.choice((0., rng.uniform(-2, 2), rng.uniform(0, 200))))
    kinds = rng.choice(KINDS), rng.choice(KINDS)
    stages = [rng.choice(('takeoff', 'climb') if kind == 'departure' else ('descent', 'landing')) for kind in kinds]
    return 'conflict', (route((stages[0], [a, b])), kinds[0], route((stages[1], [c, d])), kinds[1], horizontal, vertical), {}


def at_the_edge(rng):
    """A position whose distance from the way, or height above it, is the limit itself or lies next to it."""
    origin = (37.5+rng.gauss(0, .1), 127.+rng.gauss(0, .1), 0.)
    a, b = ((*near(rng, origin, 300.)[:2], rng.uniform(40, 220)) for _ in range(2))
    kind, vertical = rng.choice(KINDS), rng.choice((45., rng.uniform(0, 90)))
    low, high = min(a[2], b[2])-vertical, max(a[2], b[2])+vertical
    height = rng.choice((low, high, low-1e-9, high+1e-9, rng.uniform(low, high), rng.uniform(low, high)))
    place = (*near(rng, rng.choice((a, b, origin)), 120.)[:2], height)
    scale = 111320.0*math.cos(math.radians(place[0]))
    apart = to_segment((0, 0), *(((p[0]-place[0])*111320.0, (p[1]-place[1])*scale) for p in (a, b)))
    horizontal = max(0., apart+rng.choice((0., 0., 1e-9, -1e-9, rng.uniform(-2, 2), 50.)))
    return 'clear_of', (route(('climb' if kind == 'departure' else 'descent', [a, b])), kind, place, horizontal, vertical), {}


def flat(rng, spread):
    return (rng.choice((0., 0, rng.uniform(-spread, spread))), rng.choice((0., rng.uniform(-spread, spread), rng.randrange(-5, 5))))


def distance(rng):
    points = [flat(rng, rng.choice((5., 300., 9000.))) for _ in range(4)]
    if rng.random() < .15:
        points[rng.randrange(4)] = points[rng.randrange(4)]
    return 'segment_distance', points, {}


def limited(rng):
    """The separation itself, before it is rounded to a tenth of a metre."""
    spread = rng.choice((.05, 5., 300., 3000.))
    points = [flat(rng, spread) for _ in range(4)]
    if rng.random() < .2:
        points[1] = points[0]
    heights = [rng.choice((100., 145., rng.choice((145.0005, 145.3)), rng.uniform(0, 300), rng.uniform(80, 160))) for _ in range(4)]
    return 'limited', (*points, *heights, rng.choice((0., 45., 45.000000001, rng.uniform(0, 30), rng.uniform(0, 120)))), {}


def pieces(rng):
    return 'segments', (terminal(rng, (37.5, 127., 0.), 300.), rng.choice(KINDS)), {}


def flown(value):
    """A route as the functions read it: phases with a stage and points."""
    if type(value) is list and all(type(item) is tuple and len(item) == 2 and type(item[0]) is str for item in value):
        return SimpleNamespace(phases=[SimpleNamespace(stage=stage, points=points) for stage, points in value])
    return value


def least(too_close):
    """The smallest limit at which it is too close, to the last bit."""
    low, high = 0., 20000.
    if too_close(low) or not too_close(high):
        return too_close(low), too_close(high)
    while low < (middle := (low+high)/2) < high:
        low, high = (low, middle) if too_close(middle) else (middle, high)
    return high


def run(case):
    from models import terminal_paths
    name, arguments, named = case
    if name == 'limited':
        within = getattr(terminal_paths, '_distance_with_vertical_limit', None)
        if within is None:
            from foundation.native import load
            within = load('terminal_paths').distance_with_vertical_limit
        return within(*arguments)
    arguments = [flown(item) for item in rebuild(tuple(arguments), Phase=lambda fields: SimpleNamespace(**fields),
                                                 Route=lambda fields: SimpleNamespace(**fields))]
    if name in ('least_conflict', 'least_clear'):
        *fixed, given, vertical = arguments
        if name == 'least_clear':
            return least(lambda limit: not terminal_paths.clear_of(*fixed, *((given, limit) if vertical else (limit, given))))
        return least(lambda limit: terminal_paths.conflict(*fixed, *((given, limit) if vertical else (limit, given))) is not None)
    return getattr(terminal_paths, name)(*arguments, **named)
