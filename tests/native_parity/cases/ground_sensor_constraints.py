"""engine/live_twin/domains/uam/ground_sensor_constraints.py: when an aircraft on its deck counts as standing still."""
import math


def cases(rng, count):
    while True:
        yield case_of(rng)


def case_of(rng):
    now = rng.choice((1000., 1000., 1.7981e9 + rng.uniform(0, 1e5), 1.7981e9 + rng.uniform(0, 1e5), 0.))
    offset = rng.choice((None, 0, 0., rng.uniform(-4, 4)))
    shift = offset or 0.
    latitude, longitude, height = 37.5 + rng.gauss(0, .1), 127. + rng.gauss(0, .1), rng.uniform(10, 300)
    if rng.random() < .1:
        latitude, longitude, height = rng.uniform(-80, 80), rng.choice((0., 180., rng.uniform(-180, 180))), rng.uniform(-100, 5000)
    held = rng.random() < .6
    state = posterior(rng, now + shift - rng.choice((0., .1, 1., 5.)), latitude, longitude, height)
    old = None
    if held or rng.random() < .3:
        old = dict(state, time=state['time'] - rng.choice((0., 1., 1.5, 9., 29.9, 30., 31.)), outcome='filtered',
                   covariance=tuple((rng.uniform(.01, 2), rng.uniform(-.01, .01), rng.uniform(1e-4, .1)) for _ in range(3)))
        if held:
            old.update(stationary_since=old['time'] - rng.choice((0., .5, 1.5, 60.)),
                       stationary_position=near(rng, state['position'], rng.choice((.1, 1.5, 3.))),
                       stationary_attitude=rng.choice((None, (.25, 0., 0.), *[near(rng, state['attitude'] or (145., 0., 0.), rng.choice((.1, 1., 3.)))]*4)),
                       stationary_motion_count=rng.choice((0, 1, 2)))
    # Parked without a doubt, so that what follows depends on position, attitude and speed.
    calm = rng.random() < .8
    age = ages(rng, calm)
    speed = rng.choice((0., .03, .1, .2, .3, .449, .45, .5, .649, .65, 3.))
    where = near(rng, (0., 0., 0.), rng.choice((.2, 2., 2.9, 9.)))
    sensors = {
        'gnss': {'sample_time': now - age(), 'values': {'latitude_deg': latitude + where[0]/111320, 'longitude_deg': longitude + where[1]/88000,
                                                       'altitude_ellipsoid_m': height + where[2], 'velocity_ned_mps': turned(rng, speed)},
                 'uncertainty': {'position_variance_ned_m2': rng.choice(([.25, .25, .25], [.8, .8, 3.4], [9., 4., 16.], [0., 0., 0.])),
                                 'velocity_variance_m2ps2': [.0144]*3}},
        'vehicle': {'sample_time': now - age(), 'uncertainty': {}, 'values': {
            'flight_phase': rng.choice(('parked', 'charge') if calm else ('parked', 'charge', 'gate_in', 'gate_out', 'gate_out', 'taxi', None)),
            'grounded': True if calm else rng.choice((True, True, True, False, 1, None))}},
        'imu': {'sample_time': now - age(), 'uncertainty': {}, 'values': {'angular_rate_radps': rng.choice(
            ([0., 0., .001], [.0001, .002, .001], [0., .0149999, 0.], turned(rng, .015)) if calm else ([0., 0., .001], [.015, 0., 0.], [0., 0., .08]))}},
        'ahrs': {'sample_time': now - age(), 'values': dict(zip(('heading_deg', 'pitch_deg', 'roll_deg'), angles_of(rng, state, old))),
                 'uncertainty': rng.choice(({'attitude_variance_deg2': [.0625]*3}, {'attitude_variance_deg2': [.3]*3}, {'attitude_variance_deg2': [0.]*3}, {},
                                            {'attitude_variance_deg2': [1.5, .1]}, {'attitude_variance_deg2': [-1, 0, math.nan]}))},
    }
    if rng.random() < .1:  # what the receiver does not check is only looked at once a stop is held
        sensors['ahrs']['uncertainty'] = {'attitude_variance_deg2': rng.choice((
            None, .25, 'low', '', {}, (.1,), [.1, .1], [.1, .1, .1, None], [None]*3, [.1, 'x', .1], [4., 4., None], [True, .1, False], [math.inf]*3))}
    elif not held and rng.random() < .03:
        sensors['ahrs']['uncertainty'] = None
    if held:
        seen = sensors[rng.choice(('gnss', 'ahrs'))]['sample_time'] + shift
        old.update(stationary_motion_time=rng.choice((-1., seen - 1., seen, seen - 5e-7, seen - 1e-6, seen - 1.0005e-6)))
    packet = {'sensors': sensors, 'intent': {'phase': 'parked'}}
    if rng.random() < .9:
        packet['surface_reference'] = rng.choice(({'vertiport_id': 'VP001', 'altitude_m': height + rng.choice((0., .5, -3., 7.9, 8.1, 20.))},
                                                  {'vertiport_id': 'VP001', 'altitude_m': height}, None))
    if rng.random() < .8:
        packet['operations'] = rng.choice((None, {}, {'ground_waiting': True}, {'ground_waiting': True}, {'ground_waiting': False}, {'ground_waiting': 1}))
    if rng.random() < .1:
        on_the_gates(rng, state, old if held else None, sensors, packet)
    for name in tuple(sensors):
        if rng.random() < .03:
            sensors[name] = rng.choice(({}, None))
        elif rng.random() < .03:
            del sensors[name]
    record = {'packet': packet}
    if offset is not None:
        record['clock_offset_s'] = offset
    if rng.random() < .3:
        record['aligned_sensors'], packet['sensors'] = sensors, {}
    return state, old, record, now + shift, rng.random() < .97


def ages(rng, calm):
    """A sample is usable from 0.05 s in the future up to 2 s (fresh), 6 s (first stop) or 30 s (stop held) of age."""
    if rng.random() < .2:  # everything the receiver holds comes from one packet
        age = rng.choice((-.04, -.05, -.0500001, -.06, 2., 2.1, 5.99, 6., 6.01, 12., 29., 30., 30.1))
        return lambda: age
    return lambda: rng.choice((0., .1, .4, 1., 1.9, 2., 2.1) if calm else (0., .1, .5, rng.uniform(0, 7), -.04, -.05, -.06, 2., 5.99, 6., 6.01, 29., 31.))


def turned(rng, size):
    """A vector of this length; half of them in no special direction, where the last bit of the length counts."""
    if rng.random() < .5:
        return [size, 0., 0.]
    angle = rng.uniform(0, 2*math.pi)
    return [size*math.cos(angle), size*math.sin(angle), 0.]


def angles_of(rng, state, old):
    held = (old or state).get('stationary_attitude') or state['attitude'] or (145., 0., 0.)
    angles = near(rng, held, rng.choice((.1, 1.25, 1.5, 3., 3., 6.)))
    if rng.random() < .1:  # as far as the gate allows, not further
        angles = tuple(value + gate for value, gate in zip(held, rng.choice(((1.25, 0., 0.), (-1.25, 0., 0.), (0., 1.25, 0.), (0., 0., -1.25)))))
    return angles[0] % 360 + rng.choice((0., 0., 0., 0., 360., -360.)), *angles[1:]


def on_the_gates(rng, state, old, sensors, packet):
    """The deck exactly 8 m off, the held position exactly 2 m off: neither is further than allowed."""
    from engine.live_twin.domains.uam.sensor_covariance import expand, project
    from foundation.geodesy import from_ecef, to_ecef
    fixed = tuple(a + b for a, b in zip(state['anchor'], expand(state['position'], state['axes'])))
    packet['surface_reference'] = {'vertiport_id': 'VP001', 'altitude_m': from_ecef(fixed)[2] - 8.}
    if old:
        values = sensors['gnss']['values']
        seen = to_ecef(values['latitude_deg'], values['longitude_deg'], values['altitude_ellipsoid_m'])
        north, east, down = project(tuple(a - b for a, b in zip(seen, state['anchor'])), state['axes'])
        off = turned(rng, 2.)
        old['stationary_position'] = north - off[0], east - off[1], down
        sensors['gnss']['uncertainty']['position_variance_ned_m2'] = [0., 0., 0.]


def near(rng, point, spread):
    return tuple(value + rng.uniform(-spread, spread) for value in point)


def posterior(rng, at, latitude, longitude, height):
    lat, lon = math.radians(latitude), math.radians(longitude)
    s, c, sl, cl = math.sin(lat), math.cos(lat), math.sin(lon), math.cos(lon)
    radius = 6378137.0/math.sqrt(1 - 6.69437999014e-3*s*s)
    attitude = rng.choice((None, (rng.uniform(0, 360), rng.gauss(0, 1), rng.gauss(0, 1)), (145., 0., 0.), (359.9, .2, -.1)))
    return dict(anchor=((radius + height)*c*cl, (radius + height)*c*sl, (radius*(1 - 6.69437999014e-3) + height)*s),
                axes=((-s*cl, -s*sl, c), (-sl, cl, 0), (-c*cl, -c*sl, -s)), position=near(rng, (0., 0., 0.), rng.choice((0., .3, 1.))),
                velocity=near(rng, (0., 0., 0.), .2),
                covariance=tuple((rng.uniform(.01, 2), rng.uniform(-.01, .01), rng.choice((1e-9, .0005, .002, .1))) for _ in range(3)),
                time=at, seen_gnss=at, attitude=attitude, attitude_time=at if attitude else -1., seen_attitude=at if attitude else -1.,
                gnss_outliers=rng.randrange(3), outcome=rng.choice(('filtered', 'filtered', 'filtered', 'reacquired', 'aligned', 'outlier_rejected')),
                signature=(('coast_seconds', 2), ('enabled', True)), clock_offset_s=rng.choice((0, 0., 1.5)), motion_time_s=rng.choice((None, 12.5)))


def run(case):
    from engine.contracts.sensor_estimation import SensorPosterior
    from engine.live_twin.domains.uam.ground_sensor_constraints import constrain
    state, old, record, target, enabled = case
    given = SensorPosterior(**state)
    try:
        return constrain(given, SensorPosterior(**old) if old else None, record, target, enabled), given
    except TypeError:  # a variance that is no number, on both sides; the text was Python's own
        return 'TypeError', given
