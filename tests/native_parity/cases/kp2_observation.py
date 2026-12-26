"""engine/dynamics/kp2_observation.py: the drives and nacelles of a KP-2 sample as the message of the operations display."""
import copy
import json
import math

import numpy as np


def cases(rng, count):
    yield from edges()
    while True:
        yield sample(rng), rng.uniform(500, 4000)


def run(case):
    from engine.dynamics.kp2_observation import actuator_observation
    observed, mass_kg = copy.deepcopy(case)
    try:
        message = actuator_observation(observed, mass_kg)
    except (TypeError, ValueError):  # nothing or a text where a number belongs: both refuse it, each in its own words
        return 'refused'
    # The route runner writes the message as text: the same letters are asked for, whole and broken numbers included.
    return message, json.dumps(message, separators=(',', ':')), observed


def sample(rng, **changes):
    tilt = rng.choice((0., 90., rng.uniform(-20, 100)))
    vdt = dict(tilt_from_vertical_deg=[tilt, tilt + rng.gauss(0, 3)], tilt_rate_deg_s=[rng.gauss(0, 9), rng.gauss(0, 9)],
               tilt_target_from_vertical_deg=[rng.uniform(-20, 110), rng.uniform(-20, 110)],
               drives=[dict(thrust_n=rng.gauss(4000, 3000), rpm=rng.gauss(900, 600), motor_rpm=1.) for _ in range(4)])
    return dict(time_s=rng.uniform(0, 4000), vdt={**vdt, **changes})


def edges():
    import random
    rng = random.Random(3)
    ordinary = sample(rng)
    yield ordinary, 2192.76
    yield ordinary, 2192
    yield dict(ordinary, time_s=0), np.float64(2192.76)
    for bad in (math.nan, math.inf, -math.inf, -0., 0, True, None, 'x'):
        yield sample(rng, tilt_target_from_vertical_deg=[1., bad]), 2000.
    for bad in (math.nan, math.inf, -math.inf, -0., 0, True, np.float64(3.25), None, 'x'):
        yield sample(rng, tilt_from_vertical_deg=(bad, 1.)), 2000.
        yield sample(rng, tilt_rate_deg_s=[bad, bad]), 2000.
        yield sample(rng, drives=[dict(thrust_n=bad, rpm=1.)] * 4), 2000.
        yield sample(rng, drives=[dict(thrust_n=1., rpm=bad)] * 4), 2000.
        yield dict(ordinary, time_s=bad), 2000.
        yield ordinary, bad
    for name in ('tilt_from_vertical_deg', 'tilt_target_from_vertical_deg', 'tilt_rate_deg_s', 'drives'):
        less = copy.deepcopy(ordinary)
        del less['vdt'][name]
        yield less, 2000.
    yield dict(time_s=1.), 2000.
    yield dict(vdt=ordinary['vdt']), 2000.
    yield sample(rng, drives=[dict(thrust_n=1.)] * 4), 2000.
    yield sample(rng, drives=[dict(rpm=1.)] * 4), 2000.
    yield sample(rng, drives=[dict(thrust_n=float(k), rpm=10.*k) for k in range(6)]), 2000.
