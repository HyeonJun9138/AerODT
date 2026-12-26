"""solutions/aam/integrated_operations/mission/approach_separation.py: where a stopped approach may give way to."""
import math

POLICIES = ({}, {}, {}, {'traffic_horizontal_m': 200}, {'traffic_horizontal_m': 60., 'traffic_vertical_m': 20}, {'traffic_lookahead_s': 0.}, {'traffic_lookahead_s': 90.},
            {'traffic_horizontal_m': 0., 'traffic_vertical_m': 0.})
METRES = 111320.


def cases(rng, count):
    # python tests/native_parity/real_day.py --call solutions.aam.integrated_operations.mission.approach_separation:clear_transfer ...:candidates
    yield from ((name, arguments) for name, arguments, _ in captured()[:count//3])
    for policy in POLICIES:
        yield 'clear_transfer', (row(rng, 0), (37.5, 127., 300.), [], policy)
        yield 'candidates', (waiting(rng), [], policy)
    yield 'candidates', ({'aircraft_id': 'UAM0000', 'latitude_deg': 37.5, 'longitude_deg': 127., 'altitude_m': 300.}, [], {})
    yield 'candidates', (dict(waiting(rng), instruction={}), [row(rng, 1)], {})
    # A row that misses what every row has. The old program only noticed when it came to that row, so it comes first here.
    for name in ('aircraft_id', 'latitude_deg', 'longitude_deg', 'altitude_m'):
        broken = [{key: value for key, value in row(rng, index).items() if key != name or index != 1} for index in (1, 2)]
        yield 'clear_transfer', (dict(row(rng, 0), latitude_deg=37.5, longitude_deg=127., altitude_m=300.), (37.5, 127., 300.), broken, {})
    yield from on_the_equator()
    while True:
        if rng.random() < .3:
            yield 'clear_transfer', at_the_limit(rng)
            continue
        own = waiting(rng)
        rows = [own, *(row(rng, index) for index in range(1, rng.choice((1, 2, 2, 3, 5, 9))))]
        if rng.random() < .7 and len(rows) > 1:  # the neighbour it yields to: near and standing
            rows[1] = dict(row(rng, 1, .0009), altitude_m=own['altitude_m']+rng.choice((0., rng.uniform(-50, 50))), **still(rng))
        rng.shuffle(rows)
        policy = rng.choice(POLICIES)
        if rng.random() < .45:
            yield 'candidates', (own, rows, policy)
            continue
        away, angle = rng.choice((0., 180., 180., 240., 241., rng.uniform(0, 260))), rng.uniform(0, 2*math.pi)
        yield 'clear_transfer', (own, place(own, away, angle, rng.choice((0., 0., .5, 1., -1., 1.01, -3.))), rows, policy)


def place(own, distance, angle, up=0.):
    return (own['latitude_deg']+math.cos(angle)*distance/METRES,
            own['longitude_deg']+math.sin(angle)*distance/(METRES*math.cos(math.radians(own['latitude_deg']))), own['altitude_m']+up)


def metres(a, b):
    """North and east from one place to the other, as the module counts them."""
    return (b[0]-a[0])*111320, (b[1]-a[1])*111320*math.cos(math.radians(a[0]))


def at_the_limit(rng):
    """A neighbour that stands, and a way past it that is just allowed or just not: every limit is met exactly now and then."""
    here, near, angle = (37.5, 127., 300.), rng.uniform(40, 118), rng.uniform(0, 2*math.pi)
    own = dict(row(rng, 0), latitude_deg=here[0], longitude_deg=here[1], altitude_m=here[2])
    there, away, policy, moves = place(own, near, angle), angle+math.pi, {}, {}
    kind = rng.randrange(9)
    if kind == 0:    # the way has to end 20 m farther off than the usual distance
        target = place(own, 140.-near+rng.uniform(-2, 2), away)
    elif kind == 1:  # and may come 5 cm closer before that
        closer = rng.choice((math.radians(rng.uniform(-1, 8)), math.acos(1-.05*rng.choice((.9999, 1.0001, 1.0005))/near)))
        target = place(own, rng.uniform(170, 240), angle+rng.choice((-1, 1))*(math.pi/2-closer))
    elif kind == 2:  # above or below the neighbour
        limit, policy = rng.choice(((45., {}), (45., {}), (30, {'traffic_vertical_m': 30})))
        there = there[0], there[1], here[2]+rng.choice((1, -1))*(limit+rng.choice((0., .01, -.5)))
        target = place(own, rng.uniform(5, 60), rng.choice((away, angle)))
    elif kind == 3:  # exactly the usual distance away
        target, policy = place(own, rng.uniform(1, 19), away), {'traffic_horizontal_m': math.hypot(*metres(here, there))}
    elif kind == 4:  # exactly as far as it may go at once
        target = place(own, rng.uniform(130, 240), away)
        policy = {'traffic_horizontal_m': (math.hypot(*metres(here, target))-1)/2}
    elif kind == 5:  # exactly 20 m more than the usual distance at the end
        target = place(own, rng.uniform(25, 120), away)
        policy = {'traffic_horizontal_m': math.dist(metres(here, target), metres(here, there))-20}
    elif kind == 6:  # it comes near this height within the time that counts, or just not
        side, rise = rng.choice((1, -1)), rng.uniform(8, 60)
        there, moves = (there[0], there[1], here[2]+side*(45+rise)), dict(climb_mps=-side*rise/35*rng.choice((.9999, 1.0001, .5)))
        target = place(own, rng.uniform(30, 150), away)
    elif kind == 7:  # it stands and has been sent away itself
        up = rng.choice((0., 0., 50.))
        there, moves = (there[0], there[1], here[2]+up), dict(separation_target=place(own, near+rng.uniform(50, 180), angle, up))
        target = place(own, rng.uniform(80, 200), away)
    else:            # it hardly moves
        speed = rng.choice((.5, .5, .4998, .5002, .5000000000000001))
        moves = rng.choice((dict(speed_mps=speed, heading_deg=math.degrees(angle)+rng.uniform(-60, 60)), dict(north_mps=0., east_mps=speed),
                            dict(climb_mps=rng.choice((.2, -.2, .2001, -.2001, .20000000000000004)))))
        target = place(own, rng.uniform(110, 230), away)
    return own, target, [own, neighbour(*there, **moves)], policy


def neighbour(latitude, longitude, altitude, **more):
    return dict(dict(aircraft_id='UAM0001', phase='hold', latitude_deg=latitude, longitude_deg=longitude, altitude_m=altitude, speed_mps=0., heading_deg=0.), **more)


def on_the_equator():
    """At latitude 0 and longitude 0 a place is the difference itself: the limits met to the last bit."""
    own = neighbour(0., 0., 0., aircraft_id='UAM0000', airborne=True, guidance={'landing_yaw_mutable': True}, instruction={'traffic_id': 'UAM0001'})
    north, east = .000965076474223484, .0004802645849364249  # exactly 120 m away
    yield 'clear_transfer', (own, (-north/12, -east/12, 0.), [own, neighbour(north, east, 0.)], {})
    yield from (('clear_transfer', (own, (north/12, east/12, 0.), [own, neighbour(north/2, east/2, up)], {})) for up in (45., 45.00000000000001, -45., -45.00000000000001))
    yield from (('clear_transfer', (own, (north, east, up), [own], {})) for up in (1., 1.0000000000000002, 1.0005, -1.0000000000000002))
    for degrees in range(0, 360, 17):
        yield 'candidates', (own, [own, neighbour(math.cos(math.radians(degrees))*7e-4, math.sin(math.radians(degrees))*7e-4, 0.)], {})
    yield 'candidates', (own, [own, neighbour(-7e-4, 0., 0.)], {})  # straight away from it is the bearing 0
    yield 'candidates', (dict(own, latitude_deg=37.07), [own, neighbour(37.0693, 0., 0.)], {})  # a latitude whose cosine shows how the angle was made
    # it stands: half a metre a second, which two ways of adding the squares see differently
    yield from (('clear_transfer', (own, (-1e-3, 0., 0.), [own, neighbour(9e-4, 0., 0., north_mps=n, east_mps=e)], {})) for n, e in (
        (.07926664209901957, .4936768168046237), (.22670004637343294, .4456535526328534), (.3, .4), (.5, 0.), (.5000000000000001, 0.)))
    # past it on the way out: exactly 0.05 m closer than now, and a little more
    yield from (('clear_transfer', (own, (.001921840893215549, east, 0.), [own, neighbour(0., .0009925218053343922, 0.)], {}))
                for east in (5.783733099250554e-05, 5.783733099251e-05, 5.7837331e-05, 5.79e-05, 5.77e-05))
    # who has not taken off yet, or is on the wing, does not move away
    yield from (('candidates', (dict(own, **change), [own, neighbour(7e-4, 0., 0.)], {})) for change in (
        dict(airborne=False), dict(airborne=None), dict(airborne=0), dict(airborne=1), dict(speed_mps=1.), dict(speed_mps=1.0000000000000002), dict(speed_mps=30.)))
    yield 'candidates', ({name: value for name, value in own.items() if name != 'airborne'}, [own, neighbour(7e-4, 0., 0.)], {})


def still(rng):
    speed = rng.choice((0., .3, .5, .51))
    return rng.choice((dict(speed_mps=speed, heading_deg=rng.uniform(0, 360)), dict(speed_mps=0., heading_deg=None),
                       dict(speed_mps=speed, north_mps=speed, east_mps=0., climb_mps=rng.choice((0., .2, .21, -.2, -.3)))))


def row(rng, index, spread=.0025):
    result = dict(aircraft_id=f'UAM{index:04d}', phase=rng.choice(('hold', 'descent', 'cruise')), latitude_deg=37.5+rng.gauss(0, spread),
                  longitude_deg=127.+rng.gauss(0, spread), altitude_m=rng.choice((300., 300., rng.uniform(240, 360))), heading_deg=rng.uniform(0, 360),
                  speed_mps=rng.choice((0., rng.uniform(0, 1.2), rng.uniform(0, 40))), airborne=rng.random() < .95)
    if rng.random() < .5:
        result.update(north_mps=rng.uniform(-6, 6), east_mps=rng.uniform(-6, 6), climb_mps=rng.choice((0., rng.uniform(-3, 3))))
    if rng.random() < .15:
        result['separation_target'] = rng.choice((None, place(result, 180., rng.uniform(0, 6)), list(place(result, 60., rng.uniform(0, 6)))))
    if rng.random() < .5:
        result['instruction'] = {'action': 'yield', 'traffic_id': rng.choice(('UAM0001', 'UAM0002', 'UAM0000', None))}
    if rng.random() < .3:
        result['guidance'] = rng.choice(({}, {'available': False}, {'landing_yaw_mutable': False}))
    return result


def waiting(rng):
    """Stopped in its approach, mostly still free to turn its landing, mostly told whom it yields to."""
    result = dict(row(rng, 0, .0009), speed_mps=rng.choice((0., 0., .4, 1., 1.001)), altitude_m=300., airborne=True,
                  guidance={'available': True, 'landing_yaw_mutable': rng.choice((True, True, True, True, True, True, False, None, 1))},
                  instruction={'action': 'yield', 'traffic_id': rng.choice(('UAM0001',)*8+('UAM0002', 'UAM0077', None, 'UAM0000'))})
    if rng.random() < .05:
        del result[rng.choice(('speed_mps', 'instruction', 'guidance', 'airborne'))]
    return result


def run(case):
    from solutions.aam.integrated_operations.mission import approach_separation
    name, arguments = case
    return getattr(approach_separation, name)(*arguments)
