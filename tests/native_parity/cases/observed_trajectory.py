"""engine/live_twin/kinematics/observed_trajectory.py: where the estimation model says an aircraft goes next."""
import math


def cases(rng, count):
    for flown, _ in captured('uam_trajectory')[::7]:  # aircraft of a real day
        yield 'path', flown, {'model_id': 'constant_velocity_v1', 'label': '등속 외삽', 'turn': False}, rng.choice((10, 60, 15.)), None, None
        yield 'path', flown, {'model_id': 'coordinated_turn_v1', 'label': '선회', 'turn': True}, 60, rng.uniform(-3, 3), None
    while True:
        if rng.random() < .15:
            yield 'at', points(rng)
            continue
        yield 'path', entity(rng), model(rng), span(rng), rng.choice((None, 0, 0., 3., -3, 1e-9, rng.uniform(-3, 3))), target(rng)


START = 1766534400.


def entity(rng):
    state = START+rng.choice((0., 0., rng.uniform(0, 86400)))
    fields = dict(state_time=state, latitude_deg=rng.uniform(-90, 90), longitude_deg=rng.uniform(-180, 180),
                  position_ecef_m=tuple(rng.uniform(-6.4e6, 6.4e6) for _ in range(3)),
                  velocity_ecef_mps=tuple(rng.uniform(-250, 250) for _ in range(3)),
                  heading_deg=rng.choice((None, 0, 90, rng.uniform(0, 360))),
                  valid_until=rng.choice((None, None, state+rng.choice((-1., 0., .5, 1., 9.5, 60, 1e-9, rng.uniform(0, 90))))),
                  observation_time=rng.choice((None, state, state+1, state-rng.uniform(0, 60))))
    if rng.random() < .06:
        fields['velocity_ecef_mps'] = rng.choice((None, (0., 0., 0.), (0, 0, 0), (1, 2, 3)))
    if rng.random() < .03:
        fields.update(rng.choice(({'state_time': math.nan}, {'state_time': math.inf}, {'latitude_deg': math.nan}, {'longitude_deg': math.inf},
                                  {'state_time': 100, 'valid_until': 130}, {'velocity_ecef_mps': (math.nan, 0., 1.)})))
    return fields


def model(rng):
    fields = {'model_id': 'constant_velocity_v1', 'label': '등속 외삽', 'turn': rng.random() < .6, 'max_speed_mps': 450}
    for name in ('model_id', 'label', 'turn'):
        if rng.random() < .1:
            del fields[name]
    if rng.random() < .1:
        fields['turn'] = rng.choice((0, 1, None, 'yes', ''))
    return fields


def span(rng):
    return rng.choice((10, 15., 60, 120, 999, 0, -5., math.nan, math.inf, .3, 1e-3, 5000.5)) if rng.random() < .5 else rng.uniform(.1, 700)


def target(rng):
    return rng.choice((math.nan, math.inf, START, START-5., 0, START+rng.uniform(0, 70))) if rng.random() < .3 else None


def points(rng):
    moment, row = START*rng.randrange(2), []
    for _ in range(rng.randrange(1, 12)):
        row.append([moment, *(rng.uniform(-100, 100) for _ in range(3))])
        moment += rng.choice((0., 1., rng.random()))
    asked = rng.choice((row[0][0], row[-1][0], row[-1][0]+1, row[0][0]-1, rng.uniform(row[0][0], moment), row[len(row)//2][0]))
    return row, asked


def run(case):
    from engine.live_twin.kinematics import observed_trajectory
    if case[0] == 'at':
        return observed_trajectory._at(*case[1])
    _, fields, chosen, seconds, turn_rate, moment = case
    if type(fields) is dict:
        import types
        state = types.SimpleNamespace(**fields)
    else:
        state = rebuild(fields)
    return (observed_trajectory.aircraft_trajectory(state, chosen, seconds, turn_rate, moment), observed_trajectory.PREDICTION_STEP_SECONDS,
            observed_trajectory.MAX_PREDICTION_POINTS, observed_trajectory.PREDICTION_LEAD_SECONDS)
