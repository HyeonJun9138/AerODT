"""solutions/aam/integrated_operations/mission/traffic_awareness.py: the pilots' look at the traffic around them."""
import copy
import math


def cases(rng, count):
    yield from captured()  # python tests/native_parity/real_day.py --from-s 600 --call solutions...:TrafficAwareness.commands
    policies = [{}, {'pilot_self_hold': False}, {'traffic_avoidance': False}, {'traffic_lookahead_s': 20.0},
                {'traffic_horizontal_m': 200, 'traffic_vertical_m': 60, 'wing_recover_mps': 30.},
                {'approach_horizontal_speed_mps': 0.}, {'approach_gain': 0}, {'approach_gain': -.1, 'traffic_lookahead_s': 50}]
    while True:
        if rng.random() < .3:
            question = before_takeoff(rng)
            yield question
            yield at_the_edge(rng, *question)
            continue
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
        if rng.random() < .08:
            yield {'wing_recover_mps': rng.choice((25., 45., rng.uniform(5, 45)))}, slow_approach_ahead(rng)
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


def beside_the_pad(rng, north, east, height, near=0.):
    """Metres from the pad all these questions are about."""
    return (37.5 + (north+rng.uniform(-near, near))/111320., 127. + (east+rng.uniform(-near, near))/(111320.*math.cos(math.radians(37.5))), height)


def before_takeoff(rng):
    """Whether a departure would meet somebody: its climb and an arrival beside the pad, or two paths in time."""
    turn = rng.choice((0., rng.uniform(0., 2.*math.pi)))  # of the whole picture; it is drawn with a climb to the north

    def turned(north, east):
        return north*math.cos(turn)-east*math.sin(turn), north*math.sin(turn)+east*math.cos(turn)

    def place(rng, north, east, height, near=0.):
        return beside_the_pad(rng, *turned(north, east), height, near)

    horizontal, vertical = rng.choice((120., 120., rng.uniform(40, 250))), rng.choice((45., 45., rng.uniform(15, 90)))
    pad, top, end = place(rng, 0, 0, 20.), place(rng, 0, 0, 50.), place(rng, 600, 0, rng.choice((300., 200., 60.)))
    climb = [pad, top, *([place(rng, 300, 0, rng.choice((150., 50., end[2])))] if rng.random() < .4 else ()), end]
    name = rng.choice(('climb_gap_at_bay', 'approach_reaches_climb', 'climb_intersects_approach', 'departure_conflict', 'departure_conflict',
                       'departure_conflict'))
    if name == 'climb_gap_at_bay':
        first, bay, out = rng.uniform(150, 900), rng.uniform(150, 900), rng.choice((-1, 1))
        way = [place(rng, first, 0, 200., 30), place(rng, first+rng.choice((0, 30, -100)), out*rng.uniform(80, 700), 200.),
               place(rng, first+rng.uniform(-50, 700), out*bay, 200.), place(rng, first*rng.uniform(.2, 1), 0, 200., 60)]
        if rng.random() < .05:
            way = rng.choice((way[:3], way+way[:1], [way[0], way[0], *way[2:]]))
        speed = rng.uniform(1, 25)
        velocity = rng.choice((None, (0., out*speed, 0.), (0., out*speed, 0.), (0., out*speed), (speed*rng.uniform(-1, 1), out*speed, -1.), (0., -speed, 0.),
                               (math.nan, 1., 0.), (3.,)) if rng.random() < .4 else ((0., out*speed, 0.),))
        if velocity is not None and len(velocity) > 1:
            velocity = (*turned(*velocity[:2]), *velocity[2:])
        seconds = [0., 12., *sorted(rng.uniform(20, 70) for _ in climb[2:])]
        policy = {} if rng.random() < .4 else dict(traffic_horizontal_m=horizontal, traffic_clear_s=rng.choice((0., 1., 8.)), traffic_lookahead_s=rng.choice((0., 5., 35.)),
                                                   approach_horizontal_speed_mps=rng.choice((0., 5., 10., 25.)))
        path = list(zip(seconds, climb)) if rng.random() < .95 else list(zip(seconds, climb))[:2]
        return name, [path, way, velocity, policy]
    if name != 'departure_conflict':
        beside, height = rng.choice((0., 0., 100., 119., 300.)), rng.choice((50., 90., 200., 300.))
        ahead = rng.uniform(50, 2500)
        way = [place(rng, ahead, beside, height, 40), *(place(rng, ahead*share, beside*share, 20+(height-20)*share, 5) for share in rng.choice(((.5, 0.), (0.,), (), (.8, .4)))),
               *([place(rng, 0, beside, 20.)] if rng.random() < .3 else ())]
        if rng.random() < .3:  # it turns out of the lane or into it
            way.insert(1, place(rng, ahead-rng.uniform(-100, 200), rng.choice((-1, 1))*rng.uniform(0, 300), height))
        if rng.random() < .1:
            way = [place(rng, rng.uniform(-300, 300), rng.uniform(-300, 300), height) for _ in range(rng.randrange(0, 4))]
        climb = climb if rng.random() < .95 else rng.choice(([], climb[:2], [pad, top, pad]))
        if name == 'climb_intersects_approach':
            return name, [climb, way, rng.choice((horizontal, horizontal, 0.)), rng.choice((vertical, vertical, 0.))]
        return name, [climb, way, rng.choice((None, 0, *(math.degrees(turn)+to for to in (180., 180., 175., 169., 90., rng.uniform(0, 360))))), rng.choice((10., 0., 20.)), horizontal, vertical,
                      rng.choice((60., 150., 0.))]
    level, far = 300., rng.uniform(1500, 5000)
    own = [place(rng, 0, 0, 50.), place(rng, 600, 0, level), *(place(rng, 600+(far-600)*share, rng.choice((0., 0., 300.)), level) for share in rng.choice(((), (.5,), (.3, .6)))),
           place(rng, far, 0, level)]
    if rng.random() < .2:  # a turn is flown over points that lie close together
        own.insert(2, place(rng, 600+rng.uniform(5, 100), 0, level))
    other = [place(rng, *(rng.choice(((0, 0), (300, 0), (600, 0), (600, 800), (900, -900), (-500, 0)))), rng.choice((level, level, 150., 330., 50.)), 60)]
    for fix in rng.choice((own[1:], own[1:], own[2:], own[-1:], own[-2:], own[1:2], own[:2][::-1], own[::-1])):
        if rng.random() < .2:  # one more point in its turn
            other.append((fix[0]-rng.uniform(100, 500)/111320., fix[1]+rng.uniform(-300, 300)/88000., fix[2]+rng.choice((0., 0., 120.))))
        other.append((*(value+rng.choice((0., 0., rng.uniform(-90, 90)/111320.)) for value in fix[:2]), fix[2]+rng.choice((0., 0., 0., 44.9, -45., 80.))))
    if rng.random() < .3:
        other.append(place(rng, rng.uniform(0, far), rng.uniform(-900, 900), level))

    def timed(points, late):
        path = [(0., points[0])]
        for point in points[1:]:
            path.append((path[-1][0]+rng.choice((10., 0. if rng.random() < .1 else 20., rng.uniform(5, 60), rng.uniform(5, 60)))+late, point))
            late = 0.
        return path if rng.random() < .98 else path[:1]

    rules = dict(horizontal=horizontal, vertical=vertical, spacing=rng.choice((60., 30., 5., 150.)))
    given = dict(shared_entry=rng.random() < .5, merge_margin=rng.choice((35., 0.)), same_origin=rng.random() < .4, climbing=rng.random() < .4,
                 climb_exit=rng.choice((None, own[1], own[-1], place(rng, 610, 0, level))), touchdown_gap=rng.choice((None, 20., -20., 59.9, 300.)),
                 cruise_speed=rng.choice((0., 60., 60., 20.)))
    rules.update({key: value for key, value in given.items() if rng.random() < .85})
    return name, dict(rules, own=timed(own, rng.choice((0., 30.))), other=timed(other, rng.choice((0., 0., rng.uniform(0, 200)))))


# What may be moved in each of these questions, and how far. Positions by the number of the argument, rules by name.
EDGES = {'climb_gap_at_bay': (('traffic_horizontal_m', 20., 500.), ('traffic_clear_s', .01, 90.), ('traffic_lookahead_s', .01, 300.), ('approach_horizontal_speed_mps', .1, 60.)),
         'approach_reaches_climb': ((2, 0., 180.), (2, 180., 360.), (3, 0., 60.), (4, 5., 900.), (5, 5., 400.), (6, 0., 400.)),
         'climb_intersects_approach': ((2, .5, 900.), (3, .5, 400.)),
         'departure_conflict': (('horizontal', 5., 900.), ('horizontal', 5., 250.), ('vertical', 5., 400.), ('spacing', 0., 400.), ('merge_margin', 0., 300.), ('cruise_speed', .5, 300.),
                                ('late', 0., 400.), ('late', 0., 60.), ('aside', -900., 900.), ('aside', 0., 200.), ('higher', -300., 300.))}


def at_the_edge(rng, name, given):
    """The same question, and one number in it: `run` finds the last one that gives the first answer. A yes or no hides the arithmetic behind it,
    this number shows its last bit."""
    return 'at_the_edge', name, given, rng.choice(EDGES[name])


def moved_edge(ask, name, given, what, value):
    if isinstance(what, int):
        return ask(*given[:what], value, *given[what+1:])
    if name == 'climb_gap_at_bay':
        return ask(*given[:3], {**given[3], what: value})
    if what not in ('late', 'aside', 'higher'):
        return ask(**{**given, what: value})
    late, aside, higher = (value if what == one else 0. for one in ('late', 'aside', 'higher'))
    return ask(**{**given, 'other': [(seconds+late if index else seconds, (fix[0], fix[1]+aside/88000., fix[2]+higher))
                                     for index, (seconds, fix) in enumerate(given['other'])]})


def edge_of(ask, name, given, what, low, high):
    return turning_point(lambda value: moved_edge(ask, name, given, what, value), low, high)


def single_question(rng):
    """The small questions one by one: in the whole picture their exact numbers are rarely seen."""
    own, other = row(rng, 0), row(rng, 1)
    if rng.random() < .2:
        return '_merge_priorities', [[row(rng, index) for index in range(rng.choice((1, 3, 8, 14)))]]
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


def slow_approach_ahead(rng):
    """An arrival on its approach comes slowly towards a cruising aircraft, a third one behind it or beside."""
    speed, distance = rng.uniform(30, 60), rng.uniform(100, 1500)
    own = dict(row(rng, 0), phase='cruise', heading_deg=90., speed_mps=speed, altitude_m=350., latitude_deg=37.5, longitude_deg=127.,
               right_room_m=rng.choice((50., 80., rng.uniform(20, 90))), right_offset_m=rng.choice((0., rng.uniform(0, 45))), terminal_arrival_active=None)
    fleet = [own]
    for index in range(1, rng.choice((2, 2, 3))):
        fleet.append(dict(row(rng, index), phase='descent', heading_deg=270. + rng.uniform(-25, 25), speed_mps=rng.uniform(3, 30),
                          altitude_m=350. + rng.uniform(-20, 20), latitude_deg=37.5 + rng.uniform(-60, 60)/111320.,
                          longitude_deg=127. + index*distance/88000., terminal_arrival_active=True, route_phase='descent',
                          destination='VP001', arrival_fato=rng.choice(('F1', 'F2'))))
    for aircraft in fleet:
        for name in ('north_mps', 'east_mps', 'climb_mps', 'ground_speed_mps'):
            aircraft.pop(name, None)
    return [(copy.deepcopy(fleet), 100.), (copy.deepcopy(fleet), 101.)]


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
    if rng.random() < .3:  # its charge runs low
        result.update(reserve_level=rng.choice((0, 1, 2, 2)), reserve_deadline_s=rng.choice((None, math.inf, 20600., rng.uniform(20000, 21000))))
    if rng.random() < .4:
        result.update(right_room_m=rng.uniform(-5, 60), right_offset_m=rng.uniform(0, 40))
    if rng.random() < .4:
        result['resume_target'] = rng.choice((None, [37.5, 127.0, 200.0], (37.501, 127.002, 300.), (1, 2), [37.5, None, 1.]))
    return result


def run(case):
    from solutions.aam.integrated_operations.mission import traffic_awareness
    if case[0] == 'at_the_edge':
        return edge_of(getattr(traffic_awareness, case[1]), case[1], case[2], *case[3])
    if len(case) == 2 and isinstance(case[0], str):
        ask = getattr(traffic_awareness, case[0])
        return ask(**case[1]) if isinstance(case[1], dict) else ask(*case[1])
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
