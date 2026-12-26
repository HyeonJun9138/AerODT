"""engine/simulation/mission_phases.py: the stretches of a flight, where an aircraft is on them, and how much is left."""
import math

STAGES = ('gate_out', 'taxi_out', 'climb', 'cruise', 'descent', 'landing', 'hold', 'taxi_in', 'charge')
COMPARE_INPUTS = False  # a route keeps its own copies of the lists; nobody relies on the caller's


def cases(rng, count):
    yield from edges()
    while True:
        yield rng.choice((stretch, stretch, flight, flight, bearing))(rng)


def edges():
    here = (37.5, 127., 30.)
    for points in ([], [here], [here, here], [here, (37.5, 127., 80.)], [here, (37.5, 127.001, 80.)]):
        for duration in (0, 0., -3., 12, 12.5):
            yield 'phase', ('climb', 'x', points, duration, 4), [(0., 0.), (6., .5), (12.5, 1.), (99., 1.5), (-1., -.5)]
    yield 'phase', ('taxi_out', 'x', [here, (37.5001, 127., 30.)], 5., 4., {'ground_motion': {}}), [(2., .5)]
    yield 'phase', ('taxi_out', 'x', [here, (37.5001, 127., 30.)], 5., 4., {'ground_motion': None, 'segment': 'A'}), [(2., .5)]
    yield 'route', ('empty', [], {}, {}), [(0, 0.), (1, 3.), (-1, 0.)]
    yield 'route', (('k', 1, 2., None, ('a', ('b',))), [('landing', 'x', [here], 5.)], {'fato': 'F1'}, {'gate': None}, 'm'), [(0, 0.), (1, 3.), (0, 9.)]
    yield 'bearing', ((37.5, 127.), (37.5, 127.)), None


def path(rng, metres):
    points = [(37.5+rng.gauss(0, .05), 127.+rng.gauss(0, .05), rng.uniform(0, 500))]
    bearing = rng.uniform(0, 2*math.pi)
    for _ in range(rng.choice((0, 1, 1, 1, 2, 3, 8, 30))):
        step = 0. if rng.random() < .05 else rng.uniform(.01, metres)
        bearing += rng.gauss(0, .5)
        lat, lon, alt = points[-1]
        points.append((lat+step*math.cos(bearing)/111195, lon+step*math.sin(bearing)/88000, alt if rng.random() < .3 else rng.uniform(0, 500)))
    return points


def profile(rng, points, duration):
    """A taxi clock over the length of the path; it need not fit exactly."""
    count = rng.choice((2, 3, 6))
    length = sum(math.hypot((b[0]-a[0])*111195, (b[1]-a[1])*88000) for a, b in zip(points, points[1:]))
    times = sorted(rng.uniform(0, duration) for _ in range(count-1))+[duration]
    marks = [length*index/(count-1) for index in range(count)]
    value = dict(times_s=times, distances_m=marks, speeds_mps=[rng.uniform(0, 5) for _ in range(count)])
    if rng.random() < .7:
        value['headings_deg'] = [rng.uniform(0, 360) for _ in range(count)]
        if rng.random() < .4:
            value['heading_alignment'] = dict(from_deg=rng.uniform(0, 360), duration_s=rng.uniform(.5, 9), start_s=rng.uniform(0, 5))
    return value


def one(rng):
    stage = rng.choice(STAGES)
    ground = stage.startswith('taxi')
    points, duration = path(rng, 60 if ground else 3000), rng.choice((0, rng.uniform(1, 400), rng.randrange(1, 90)))
    detail = {}
    if ground and duration and rng.random() < .8 and any(a[:2] != b[:2] for a, b in zip(points, points[1:])):
        detail['ground_motion'] = profile(rng, points, duration)
    if rng.random() < .3:
        detail.update(segment=rng.choice('ABC'), right_offset_m=rng.uniform(0, 50), right_room_m=rng.uniform(0, 30))
    if rng.random() < .2:
        detail['tilt'] = (0, 90.)
    if rng.random() < .2:
        detail['hold_seconds'] = rng.uniform(0, 90)
    if rng.random() < .1:
        detail['something else'] = {'a': [1, 2., None]}
    if rng.random() < .1:
        detail.update(psu_rejoin=points[0], psu_bay_leg=3, psu_direct=True)
    if rng.random() < .1:
        detail.update(taxi_waypoints=tuple((lat, lon) for lat, lon, _ in points), vertiport_route_id='ground:x', vertiport_route_rank=1)
    return (stage, f'구간 {stage}', points, duration, *([rng.uniform(0, 60), detail] if rng.random() < .9 else []))


def stretch(rng):
    phase = one(rng)
    moments = [(rng.choice((0., phase[3], rng.uniform(-5, phase[3]*1.1+5))), rng.choice((0, 1, 1., rng.uniform(-.1, 1.1)))) for _ in range(6)]
    return 'phase', phase, moments


def flight(rng):
    phases = [one(rng) for _ in range(rng.randrange(0, 14))]
    moments = [(rng.randrange(0, len(phases)+2), rng.choice((0, rng.uniform(-3, 300)))) for _ in range(6)]
    key = ('VP001', 'VP002', rng.choice(('G1', None)), rng.randrange(5), rng.uniform(0, 9), ('a', 'b'), rng.choice((1, 1., 'x')))
    return 'route', (key, phases, {'fato': 'F1', 'gate': 'G2', 'name': '강남', 'deck_height_m': 30}, {'gate': 'G1'}, rng.choice((None, 'kp2a'))), moments


def bearing(rng):
    place = lambda: (37.5+rng.gauss(0, .1), 127.+rng.gauss(0, .1))  # noqa: E731
    return 'bearing', (place(), place()), None


def run(case):
    from engine.simulation import mission_phases
    kind, given, moments = case
    if kind == 'bearing':
        return mission_phases._bearing(*given)
    if kind == 'phase':
        phase = mission_phases.Phase(*given)
        return shape(phase), [answer(phase.at, elapsed) for elapsed, _ in moments], [
            answer(phase.at_fraction, fraction, elapsed) for elapsed, fraction in moments]
    key, phases, *ends = given
    route = mission_phases.Route(key, [mission_phases.Phase(*phase) for phase in phases], *ends)
    whole = (route.key, [shape(phase) for phase in route.phases], record(route.arrival), record(route.departure), route.flight_model,
             route.descent_index, route.landing_index, route.distance_m, route.duration_s, route.direct, route.boarding)
    return whole, [(answer(route.elapsed_at, *moment), answer(route.share_at, *moment), answer(route.remaining_to_touchdown, *moment))
                   for moment in moments]


def answer(question, *arguments):
    try:
        return question(*arguments)
    except IndexError as error:  # nothing there to answer about
        return type(error).__name__


def record(value):
    """What is known; None means nothing in these records."""
    return {key: value[key] for key in sorted(value.keys()) if value[key] is not None}


def shape(phase):
    detail = record(phase.detail)
    if 'ground_motion' in detail and not detail['ground_motion']:
        del detail['ground_motion']
    return phase.stage, phase.label, list(phase.points), list(phase.marks), phase.distance_m, phase.duration_s, phase.speed_mps, detail
