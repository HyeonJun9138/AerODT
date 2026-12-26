"""engine/live_twin/domains/uam/trajectory.py: the forecast from the remaining waypoints and the phase of a flight."""
import copy
import math

PHASES = ('cruise', 'cruise', 'climb', 'descent', 'landing', 'takeoff', 'hold', 'hold_exit', 'hold_return', 'gate_in', 'gate_out', 'parked', 'charge')
START = 1766534400.


def cases(rng, count):
    flown = captured()  # an entity and its intent as the session hands them over, on a real day
    rng.shuffle(flown)
    for entity, intent in flown[:count // 2]:
        yield 'kept', entity, intent, rng.choice((10, 15, 30., 60, 60, 60, 120, 240, 999))
    while True:
        if rng.random() < .03:
            yield 'place', rng.uniform(-90, 90), rng.uniform(-180, 180), rng.uniform(-100, 9000)
            continue
        if rng.random() < .04:
            yield 'made', *departure(rng), rng.choice((60, 30., 15))
            continue
        yield 'made', *flight(rng), rng.choice((
            60, 60, 60., 15, 10, 10.5, 9.5, 240, 1000, .4, 1e-9, 0, -1, math.nan, math.inf, rng.uniform(1, 260),
            2.0000001))  # a last sample at the same clock value as the one before it: division by zero


def flight(rng):
    phase = rng.choice(PHASES)
    # Near the equator now and then: one axis of the frame is then exactly zero.
    lat, lon = (37.5+rng.gauss(0, .1), 127.+rng.gauss(0, .1)) if rng.random() < .9 else (rng.choice((0, 0., -40.)), rng.choice((0, 180., -75.)))
    alt = rng.choice((300, 300., 20., rng.uniform(0, 600)))
    state = START+rng.choice((0., rng.uniform(0, 86400)))
    speed = {'cruise': 50., 'climb': 30., 'descent': 20.}.get(phase, 3.)*rng.choice((0., .01, 1., rng.random()))
    course = rng.uniform(-math.pi, math.pi)
    climb = rng.choice((0., 0., 2., -2.5, rng.uniform(-3, 3)))
    entity = dict(entity_id='scenario:A', flight_phase=phase, state_time=state, latitude_deg=lat, longitude_deg=lon, altitude_m=alt,
                  position_ecef_m=place(lat, lon, alt), velocity_ecef_mps=velocity(lat, lon, speed*math.cos(course), speed*math.sin(course), climb),
                  heading_deg=rng.choice((None, 0, math.degrees(course) % 360, rng.uniform(0, 360))), valid_until=None, observation_time=state)
    points, here, previous = [], (lat, lon, alt), phase
    for index in range(rng.choice((0, 1, 1, 2, 3, 5, 8, 20))):
        length = rng.choice((0., .005, .5, 5, 20, 36, 80., 300., 1500., rng.uniform(1, 4000)))
        course += rng.choice((0., 0., math.pi/2, -math.pi/2, math.pi, rng.gauss(0, .6)))
        height = here[2]+(rng.uniform(-150, 150) if rng.random() < .5 else rng.choice((0., 0., .5, -.5, 3.9, 40)))
        end = (here[0]+length*math.cos(course)/111320, here[1]+length*math.sin(course)/88000, height)
        previous = phase if index == 0 else rng.choice((previous, rng.choice(PHASES)))
        start = here if rng.random() < .95 else (here[0]+1e-4, here[1], here[2])
        points.append((start, end, rng.choice((55., 45, 20., 8., 1.2, 0, rng.uniform(0, 70))), previous))
        here = end
    if points and rng.random() < .5:  # the aircraft is already on its way along the first leg
        (a, b, *_), share = points[0], rng.random()
        spot = tuple(p+(q-p)*share for p, q in zip(a, b))
        entity.update(latitude_deg=spot[0], longitude_deg=spot[1], altitude_m=spot[2], position_ecef_m=place(*spot))
    intent = dict(entity_id='scenario:A', state_time=state, mission_id=rng.choice((None, 'F0001')), phase=phase, waypoints=tuple(points),
                  target_index=rng.choice((0, 0, 1, 1, 5)), holding=rng.random() < .1)
    if rng.random() < .5:
        intent.update(max_speed_mps=rng.choice((55., 60, 30.)), climb_rate_mps=rng.choice((2., 5, .5)), descent_rate_mps=rng.choice((2.54, 4.)),
                      landing_rate_mps=rng.choice((1.2, .8)), approach_speed_mps=rng.choice((10., 15)), hold_speed_mps=6.,
                      brake_mps2=rng.choice((.7, 1.5, .1, 9)), reverse_speed_mps=rng.choice((8., 12)), reverse_transition_s=rng.choice((20., 5)),
                      reverse_margin_m=rng.choice((100., 10)), wing_recover_mps=rng.choice((26., 20)))
    odd(rng, entity, intent)
    return entity, (intent if rng.random() < .95 else None)


def departure(rng):
    """An aircraft over its pad that turns towards its first leg before it leaves, whichever way is shorter."""
    intent = None
    while intent is None:
        entity, intent = flight(rng)
    lat, lon, state = 37.5, 127., entity['state_time']
    towards = rng.uniform(-math.pi, math.pi)
    end = (lat+900*math.cos(towards)/111320, lon+900*math.sin(towards)/88000, 330.)
    entity.update(flight_phase='climb', latitude_deg=lat, longitude_deg=lon, altitude_m=300., position_ecef_m=place(lat, lon, 300.), valid_until=None,
                  velocity_ecef_mps=velocity(lat, lon, rng.choice((0., .5, .99, 1.01)), 0., rng.choice((0., 1.))),
                  heading_deg=rng.choice((None, 0, rng.uniform(0, 360), rng.uniform(0, 360), (math.degrees(towards)+rng.choice((180, 179.9, -179.9))) % 360)))
    intent.update(entity_id=entity['entity_id'], state_time=state, phase='climb', target_index=1, holding=False,
                  waypoints=(((lat, lon, 300.), end, 45, 'climb'), (end, (end[0]+.02, end[1], 330.), 55., 'cruise')))
    return entity, intent


def odd(rng, entity, intent):
    """What a mismatch, a missing or a broken value does."""
    pick, state = rng.random(), entity['state_time']
    if pick < .08:
        entity['valid_until'] = state+rng.choice((-1., 0., .4, 2., 30, 61.5, 9.75, rng.uniform(0, 300), 1e-9))
    elif pick < .1:
        intent.update(rng.choice(({'entity_id': 'scenario:B'}, {'state_time': state+1}, {'state_time': state+9e-7}, {'phase': 'parked'})))
    elif pick < .13:
        entity['velocity_ecef_mps'] = rng.choice((None, (0, 0, 0), (math.nan, 0., 0.), (0., math.inf, 0.)))
    elif pick < .14:
        entity.update(rng.choice(({'latitude_deg': 86.}, {'latitude_deg': -85.0001}, {'altitude_m': math.nan}, {'longitude_deg': math.inf},
                                  {'flight_phase': None}, {'state_time': math.nan}, {'position_ecef_m': (math.nan, 0., 0.)})))
    elif pick < .16:
        intent[rng.choice(('brake_mps2', 'max_speed_mps', 'reverse_margin_m', 'climb_rate_mps'))] = rng.choice((0, -1., math.nan, math.inf))
    elif pick < .18 and intent['waypoints']:
        points = list(intent['waypoints'])
        index = rng.randrange(len(points))
        start, end, speed, phase = points[index]
        points[index] = rng.choice(((start, (math.nan, 0., 0.), speed, phase), (start, end, -1., phase), (start, end, math.inf, phase)))
        intent['waypoints'] = tuple(points)
    elif pick < .182:
        intent['waypoints'] = tuple(intent['waypoints'])*600  # more than it looks at
    elif pick < .2:
        entity['latitude_deg'] = rng.choice((84.5, -84.5, 85, -85.))  # the last ones it still answers for
    elif pick < .24:  # beside a long leg and faster than its look ahead grows, with a pusher that is quicker than the wing needs
        lat, lon, alt = entity['latitude_deg'], entity['longitude_deg'], entity['altitude_m']
        entity.update(flight_phase='cruise', velocity_ecef_mps=velocity(lat, lon, rng.choice((49., 52., 65.)), rng.choice((0., 3.)), 0.))
        middle = (lat+rng.choice((.02, .03)), lon+.0004, alt)
        intent.update(phase='cruise', max_speed_mps=80., reverse_speed_mps=rng.choice((35., 30)), wing_recover_mps=rng.choice((20, 26.)),
                      waypoints=(((lat, lon+.0004, alt), middle, 70., 'cruise'), (middle, (lat+.05, lon-.001, alt), rng.choice((70., 40.)), 'cruise')))


def place(latitude, longitude, altitude):
    lat, lon = math.radians(latitude), math.radians(longitude)
    n = 6378137.0/math.sqrt(1-6.69437999014e-3*math.sin(lat)**2)
    return ((n+altitude)*math.cos(lat)*math.cos(lon), (n+altitude)*math.cos(lat)*math.sin(lon), (n*(1-6.69437999014e-3)+altitude)*math.sin(lat))


def velocity(latitude, longitude, north, east, up):
    lat, lon = math.radians(latitude), math.radians(longitude)
    return (-math.sin(lon)*east-math.sin(lat)*math.cos(lon)*north+math.cos(lat)*math.cos(lon)*up,
            math.cos(lon)*east-math.sin(lat)*math.sin(lon)*north+math.cos(lat)*math.sin(lon)*up, math.cos(lat)*north+math.sin(lat)*up)


def run(case):
    from engine.contracts.prediction import PredictionWaypoint, UamPredictionIntent
    from engine.live_twin.domains.uam import trajectory
    way, *rest = case
    if way == 'place':
        return trajectory._ecef(*rest), trajectory.MAX_SECONDS, trajectory.LEAD_SECONDS, trajectory.MAX_POINTS, trajectory.STEP_SECONDS
    entity, intent, seconds = rest
    if way == 'kept':
        return trajectory.uam_trajectory(rebuild(entity), seconds, rebuild(intent))
    import types
    if intent is not None:
        intent = UamPredictionIntent(**dict(intent, waypoints=tuple(PredictionWaypoint(*point) for point in intent['waypoints'])))
    before = copy.deepcopy(intent)
    return trajectory.uam_trajectory(types.SimpleNamespace(**entity), seconds, intent), repr(before) == repr(intent)
