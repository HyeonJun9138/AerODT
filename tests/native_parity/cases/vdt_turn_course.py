"""mission/vdt_turn_course.py: courses of the turn checks, their line on the map and the guidance along them."""
import math


def cases(rng, count):
    yield 'track', [], None
    yield 'turns', dict(north_m=100, east_m=0), 72, 0., 90, {}
    yield 'leg', [dict(north_m=100, east_m=0, altitude_m=3)], 1, dict(north_m=0, east_m=0, north_mps=1, east_mps=0, airspeed_mps=3), 22., (0., 0., 0.)
    while True:
        kind = rng.random()
        if kind < .2:
            yield 'turns', pad(rng), *course(rng)
        elif kind < .4:
            yield 'track', points(rng), rng.choice([None, 5, 1.7, 90., rng.uniform(.5, 200)])
        else:
            chosen = points(rng)
            index = rng.randrange(len(chosen))
            yield 'leg', chosen, index, state(rng, chosen[index]), rng.choice([59., 22, rng.uniform(5, 70)]), tuple(
                rng.choice([0, 0., rng.uniform(-20, 20)]) for _ in range(3))


def pad(rng):
    reach = rng.choice([500, 6000.])
    return dict(id='VP', label='패드', label_en='Pad', north_m=rng.uniform(-reach, reach), east_m=rng.choice([0, rng.uniform(-reach, reach)]), altitude_m=rng.choice([0, 3.5]),
                **rng.choice([{}, {'note': 'kept'}]))


def course(rng):
    more = {}
    if rng.random() < .6:
        more['direction'] = rng.choice([1, -1])
    if rng.random() < .4:
        more['lateral_accel'] = rng.uniform(1, 4)
    return rng.choice([72, 50., rng.uniform(20, 100)]), rng.choice([59., 22, rng.uniform(8, 70)]), rng.choice([90, 135, 60., rng.uniform(10, 170)]), more


def points(rng):
    if rng.random() < .6:
        from solutions.aam.flight_simulation.mission.vdt_turn_course import turn_waypoints
        height, airspeed, sweep, more = course(rng)
        return turn_waypoints(pad(rng), height, airspeed, sweep, **more)
    made = []
    for _ in range(rng.randint(1, 6)):
        made.append(dict(north_m=rng.choice([0, rng.randint(-900, 900), rng.uniform(-3000, 3000)]), east_m=rng.uniform(-3000, 3000), altitude_m=rng.choice([72, 60.5])))
        if rng.random() < .3:
            made[-1]['arc'] = dict(north_m=rng.uniform(-900, 900), east_m=rng.uniform(-900, 900), radius_m=rng.choice([300, rng.uniform(50, 900)]), sweep_deg=rng.choice([90, -90., rng.uniform(-300, 300)]))
    return made


def state(rng, target):
    near = rng.choice([5., 90., 900.])
    speed, angle = rng.choice([0., rng.uniform(0, 80)]), rng.uniform(-math.pi, math.pi)
    return dict(north_m=target['north_m'] + rng.uniform(-near, near), east_m=target['east_m'] + rng.uniform(-near, near), north_mps=speed*math.cos(angle),
                east_mps=speed*math.sin(angle), airspeed_mps=rng.uniform(0, 80))


def run(case):
    from solutions.aam.flight_simulation.mission import vdt_turn_course as module
    kind, *arguments = case
    if kind == 'turns':
        *plain, more = arguments
        return module.turn_waypoints(*plain, **more)
    if kind == 'track':
        records, step = arguments
        return module.plot_path(records) if step is None else module.plot_path(records, step)
    return module.turn_leg(*arguments)
