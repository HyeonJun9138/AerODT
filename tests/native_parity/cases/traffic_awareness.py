"""solutions/aam/integrated_operations/mission/traffic_awareness.py: the pilots' look at the traffic around them."""
import copy
import math


def cases(rng, count):
    yield from captured()  # python tests/native_parity/real_day.py --from-s 600 --call solutions...:TrafficAwareness.commands
    policies = [{}, {'pilot_self_hold': False}, {'traffic_avoidance': False}, {'traffic_lookahead_s': 20.0},
                {'traffic_horizontal_m': 200, 'traffic_vertical_m': 60, 'wing_recover_mps': 30.},
                {'approach_horizontal_speed_mps': 0.}, {'approach_gain': 0}, {'approach_gain': -.1, 'traffic_lookahead_s': 50}]
    while True:
        if rng.random() < .1:
            own = rng.choice((None, None, [rng.uniform(-50, 50), rng.uniform(-50, 50), rng.uniform(-3, 3)]))
            yield row(rng, 0), row(rng, 1), rng.choice((35., 0., -1., 5, rng.uniform(1, 60))), own
            continue
        if rng.random() < .1:
            yield rng.choice(policies), waiting_follower(rng)
            continue
        if rng.random() < .15:
            yield single_question(rng)
            continue
        if rng.random() < .4:
            yield {**rng.choice(policies), **rng.choice(({}, {}, {'traffic_right_m': rng.uniform(5, 60)}, {'traffic_clear_s': rng.choice((0., 1., 3.5))},
                                                         {'wing_recover_mps': rng.uniform(10, 45)}))}, in_the_lane(rng)
            continue
        steps, now = [], rng.uniform(20000, 60000)
        fleet = [row(rng, index) for index in range(rng.randrange(0, 14))]
        for _ in range(rng.randrange(1, 9)):
            steps.append((copy.deepcopy(fleet), now))
            now += rng.choice((1.0, 1.0, 0.2, 9.5))
            for aircraft in fleet:
                if rng.random() < .3:
                    aircraft.update({key: value for key, value in row(rng, 0).items()
                                     if key in rng.sample(('phase', 'heading_deg', 'speed_mps', 'latitude_deg', 'psu_order',
                                                           'psu_holding_assigned', 'approach_started_s', 'resume_target'), 3)})
        yield rng.choice(policies), steps


def single_question(rng):
    """The small questions one by one: in the whole picture their exact numbers are rarely seen."""
    own, other = row(rng, 0), row(rng, 1)
    name = rng.choice(('resumed_approach', 'resumed_approach', 'resumed_approach', 'arrival_priority', 'arriving', 'velocity', 'relative'))
    if name == 'relative':
        return name, [own, other]
    if name != 'resumed_approach':
        if rng.random() < .2:
            own['speed_mps'] = own['ground_speed_mps'] = -3.
            own.pop('north_mps', None)
        return name, [own]
    near = rng.choice((0., 9e-6, 2e-5, .0005, .003, .01, .01))
    own['resume_target'] = [own['latitude_deg'] + rng.uniform(-near, near), own['longitude_deg'] + rng.uniform(-near, near),
                            own['altitude_m'] + rng.choice((0., rng.uniform(-90, 5), rng.uniform(-3, 3)))]
    if rng.random() < .1:
        own['resume_target'][rng.randrange(3)] = rng.choice((None, float('nan'), float('inf'), 37, 'x'))
    policy = {}
    if rng.random() < .5:
        policy['approach_horizontal_speed_mps'] = rng.choice((0, 5, rng.uniform(1, 30), rng.uniform(1, 30)))
    if rng.random() < .5:
        policy['approach_gain'] = rng.choice((.05, .35, 1., rng.uniform(.01, 2), rng.uniform(.01, .1), 0, -.2))
    if rng.random() < .5:
        policy['descent_rate_mps'] = rng.choice((0., .5, 2.54, rng.uniform(.1, 6)))
    return name, [own, policy, rng.choice((35., 20, rng.uniform(1, 60)))]


def in_the_lane(rng):
    """Somebody ahead in the same lane, crossing it or coming towards us, with room to the right or without, and a third one beside."""
    heading, speed = rng.uniform(0, 360), rng.choice((rng.uniform(26, 60), rng.uniform(26, 60), rng.uniform(5, 32)))
    fleet = [dict(row(rng, 0), phase='cruise', heading_deg=heading, speed_mps=speed, altitude_m=350., latitude_deg=37.5, longitude_deg=127.,
                  right_room_m=rng.choice((0., rng.uniform(0, 60), 50.)), right_offset_m=rng.choice((0., 0., rng.uniform(0, 45))))]
    turn = rng.choice((rng.uniform(-4, 4), rng.uniform(-14, 14), rng.uniform(-180, 180), 180 + rng.uniform(-8, 8)))
    for index in range(1, rng.choice((2, 2, 3, 4))):
        distance, side = rng.uniform(30, 1500), rng.choice((rng.uniform(-60, 60), rng.uniform(-200, 200)))
        if index > 1:
            distance = rng.uniform(-300, 900)
        angle = math.radians(heading)
        north, east = distance * math.cos(angle) - side * math.sin(angle), distance * math.sin(angle) + side * math.cos(angle)
        fleet.append(dict(row(rng, index), phase=rng.choice(('cruise', 'cruise', 'descent', 'climb')), heading_deg=heading + (turn if index == 1 else rng.uniform(-10, 10)),
                          speed_mps=rng.choice((speed * rng.uniform(.3, 1.1), rng.uniform(0, 50))), altitude_m=350. + rng.choice((0., rng.uniform(-60, 60))),
                          latitude_deg=37.5 + north / 111320., longitude_deg=127. + east / (111320. * math.cos(math.radians(37.5)))))
    if rng.random() < .8:
        for aircraft in fleet:
            for name in ('north_mps', 'east_mps', 'climb_mps', 'ground_speed_mps'):
                aircraft.pop(name, None)
    steps, now = [], 30000.
    for _ in range(rng.choice((1, 2, 4))):
        steps.append((copy.deepcopy(fleet), now))
        pause = rng.choice((1., 1., 3., 9.))
        now += pause
        for aircraft in fleet:
            angle, way = math.radians(aircraft['heading_deg'] or 0.), aircraft['speed_mps'] * pause
            aircraft['latitude_deg'] += way * math.cos(angle) / 111320.
            aircraft['longitude_deg'] += way * math.sin(angle) / (111320. * math.cos(math.radians(37.5)))
        if rng.random() < .3:
            fleet[1]['heading_deg'] = (fleet[1]['heading_deg'] or 0.) + rng.uniform(-90, 90)
    return steps


def waiting_follower(rng):
    """A follower that already yields and asks for its approach again: next to the point, far from it, or without room."""
    leader = dict(row(rng, 0), phase='descent', destination='VP001', arrival_fato='F1', sequence=1, terminal_arrival_active=True,
                  speed_mps=rng.uniform(0, 12), psu_holding_assigned=None)
    follower = dict(row(rng, 1), phase='hold', destination='VP001', arrival_fato='F1', sequence=2, terminal_arrival_active=True,
                    speed_mps=rng.choice((0., rng.uniform(0, 3))), altitude_m=leader['altitude_m'] + rng.uniform(-60, 60),
                    latitude_deg=leader['latitude_deg'] + rng.gauss(0, .0008), longitude_deg=leader['longitude_deg'] + rng.gauss(0, .0008))
    near = rng.choice((0., 1e-6, 5e-6, .001, .003))
    follower['resume_target'] = [follower['latitude_deg'] + rng.uniform(-near, near), follower['longitude_deg'] + rng.uniform(-near, near),
                                 follower['altitude_m'] - rng.uniform(-5, 80)]
    away = dict(leader, latitude_deg=leader['latitude_deg'] + rng.choice((0., .002, .01)))
    return [([leader, follower], 100.), ([leader, follower], 101.), ([away, follower], 102.)]


def row(rng, index):
    phase = rng.choice(('cruise', 'cruise', 'cruise', 'descent', 'hold', 'climb', 'landing'))
    result = dict(aircraft_id=f'UAM{index:04d}', phase=phase, latitude_deg=37.5 + rng.gauss(0, .004),
                  longitude_deg=127. + rng.gauss(0, .005), altitude_m=rng.uniform(280, 420),
                  heading_deg=rng.choice((None, 0, rng.uniform(0, 360))), speed_mps=rng.choice((0, 0., rng.uniform(5, 60))))
    if rng.random() < .3:
        result['ground_speed_mps'] = rng.uniform(0, 50)
    if rng.random() < .5:
        result.update(north_mps=rng.uniform(-50, 50), east_mps=rng.uniform(-50, 50), climb_mps=rng.uniform(-3, 3))
    if rng.random() < .8:
        result.update(sequence=rng.randrange(1, 30), destination=rng.choice(('VP001', 'VP002')), arrival_fato=rng.choice(('F1', 'F2')))
    if rng.random() < .4:
        result['terminal_arrival_active'] = rng.random() < .7
    if rng.random() < .5:
        result['route_phase'] = rng.choice(('descent', 'landing', 'cruise'))
    if rng.random() < .3:
        result['approach_started_s'] = rng.choice((None, rng.uniform(20000, 21000)))
    if rng.random() < .15:
        result['final_authorized_s'] = rng.uniform(20000, 21000)
    if rng.random() < .5:
        result['requested_s'] = rng.choice((None, rng.uniform(20000, 21000)))
    if rng.random() < .5:
        result['psu_order'] = rng.choice((None, rng.randrange(1, 6)))
    if rng.random() < .2:
        result['psu_slot_unavailable'] = True
    if rng.random() < .25:
        result['psu_holding_assigned'] = rng.choice((True, 'H1', None))
    if rng.random() < .4:
        result.update(right_room_m=rng.uniform(-5, 60), right_offset_m=rng.uniform(0, 40))
    if rng.random() < .4:
        result['resume_target'] = rng.choice((None, [37.5, 127.0, 200.0], (37.501, 127.002, 300.), (1, 2), [37.5, None, 1.]))
    return result


def run(case):
    from solutions.aam.integrated_operations.mission import traffic_awareness
    if len(case) == 2 and isinstance(case[0], str):
        return getattr(traffic_awareness, case[0])(*case[1])
    if len(case) == 3:  # taken from a real day: name of the method, arguments, named arguments
        def awareness_of(fields):
            found = traffic_awareness.TrafficAwareness()
            found.previous = fields['previous']
            return found
        (awareness, *arguments), named = rebuild(case[1:], TrafficAwareness=awareness_of)
        return awareness.commands(*arguments, **named), awareness.previous
    if len(case) == 4:
        return traffic_awareness.closest(*case)
    policy, steps = case
    awareness = traffic_awareness.TrafficAwareness()
    return [(awareness.commands(rows, policy, now), awareness.previous) for rows, now in steps]
