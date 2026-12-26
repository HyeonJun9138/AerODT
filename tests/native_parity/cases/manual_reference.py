"""manual_reference of solutions/aam/integrated_operations/mission/replay_prediction.py: which part of the plan a hand-flown aircraft follows."""
import math
import types

STAGES = ('climb', 'transition', 'cruise', 'cruise', 'approach', 'descent')


def cases(rng, count):
    yield from given()
    real = captured('uam_trajectory')
    while True:
        for _ in range(4):
            legs = plan(rng)
            yield 'flown', legs, list(flight(rng, legs))
        if real:  # an aircraft of a real day on the rest of its own route
            yield 'kept', *rng.choice(real), [(rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, 1), rng.uniform(0, 360)) for _ in range(4)]


def given():
    line = [[127, 37, 100], [127, 37.001, 100], [127, 37.01, 1000]]
    there_and_back = [[127, 37, 100], [127, 37.01, 100], [127.0001, 37.01, 100], [127.0001, 37, 100]]
    still = dict(altitude_m=100, velocity_ecef_mps=None, entity_id='manual', state_time=10, flight_phase='cruise')
    yield 'flown', {'legs': [{'stage': 'cruise', 'path': line, 'speed_mps': 30}]}, [dict(still, latitude_deg=37.0015, longitude_deg=127.0001, heading_deg=0)]
    yield 'flown', {'legs': [{'stage': 'cruise', 'path': there_and_back}]}, [
        dict(still, latitude_deg=latitude, longitude_deg=longitude, heading_deg=180) for latitude, longitude in ((37.008, 127.0001), (37.007, 127), (37.003, 127))]
    # Where the axes of the globe are those of the place, a speed is exactly what it says: half a metre a second is still standing.
    yield 'flown', {'legs': [{'stage': 'cruise', 'path': [[0, 0, 100], [.001, 0, 100], [.001, .001, 100], [0, .001, 100]]}]}, [
        dict(still, latitude_deg=0., longitude_deg=longitude, velocity_ecef_mps=(0., east, 0.), heading_deg=0)
        for longitude in (0., .0011) for east in (.5, .5000001, -.5, -.5000001)]
    # Turning round weighs as much as 28.28 m beside the way.
    for metres in (28.27, 28.3):
        apart = metres/111320
        yield 'flown', {'legs': [{'stage': 'cruise', 'path': [[0, 0, 100], [.01, 0, 100], [.01, apart, 100], [0, apart, 100]]}]}, [
            dict(still, latitude_deg=apart, longitude_deg=.005, velocity_ecef_mps=(0., 20., 0.), heading_deg=0)]
    # Round and round: the same piece comes twice, two pieces end at one place, one is shorter than a step.
    a, b, c = [127, 37, 100], [127, 37.01, 100], [127.01, 37.01, 100]
    toward = lambda latitude, longitude, heading: dict(still, latitude_deg=latitude, longitude_deg=longitude, heading_deg=heading)
    yield 'flown', {'legs': [{'stage': 'cruise', 'path': [a, b, a, b, a]}]}, [toward(37.005, 127, heading) for heading in (0, 180, 0, 180, 180, 0)]
    yield 'flown', {'legs': [{'stage': 'cruise', 'path': [a, b, c, b, a]}]}, [toward(37.01, 127.005, 270), toward(37.005, 127, 0), toward(37.01, 127.005, 90), toward(37.005, 127, 180)]
    yield 'flown', {'legs': [{'stage': 'cruise', 'path': [a, [127, 37.000003, 100], b]}]}, [toward(37, 127, heading) for heading in (180, 0, 90)]
    # Nobody flies along the way to a charger, however near it is.
    yield 'flown', {'legs': [{'stage': 'charge', 'path': [a, b]}, {'stage': 'cruise', 'path': [[127.01, 37, 100], c]}]}, [toward(37.005, 127, 0)]*2
    # Another plan than a moment ago, or none.
    cruise = {'legs': [{'stage': 'cruise', 'path': [a, b, c]}]}
    yield 'changed', [(cruise, toward(37.01, 127.005, 90)), (cruise, toward(37.005, 127, 0)), ({'legs': [{'stage': 'climb', 'path': [a, b]}, *cruise['legs']]}, toward(37.005, 127, 0))]
    for nothing in ({}, {'legs': None}, {'legs': []}):
        yield 'changed', [(cruise, toward(37.005, 127, 0)), (nothing, toward(37.005, 127, 0)), (cruise, toward(37.005, 127, 0))]
    here = dict(still, latitude_deg=37.005, longitude_deg=127., heading_deg=None)
    for legs in ({}, {'legs': None}, {'legs': []}, {'legs': [{'stage': 'parked', 'path': line}]}, {'legs': [{'path': line}]}, {'legs': [{'stage': 'cruise'}]},
                 {'legs': [{'stage': 'cruise', 'path': line[:1]}, {'path': line}]}, {'legs': [{'stage': 'cruise', 'path': [line[0]]*3}]},
                 {'legs': [{'stage': 'cruise', 'path': [[127, 37], [127, 38]]}]}, {'legs': [{'stage': 'cruise', 'path': [[127, 37, None], [127, 38, 100]]}]},
                 {'legs': [{'stage': 'cruise', 'path': tuple(map(tuple, line)), 'speed_mps': 0}]}):
        yield 'flown', legs, [here, here]


def plan(rng):
    """The legs of one flight: stand, taxi, climb, corridor, descent, landing, taxi, stand and sometimes on to the next one."""
    here, legs = [127+rng.gauss(0, .1), 37.552+rng.gauss(0, .1), float(rng.randrange(20, 80))], []
    whole = rng.random() < .3

    def move(east_m, north_m, up_m):
        here[0] += east_m/88000
        here[1] += north_m/111320
        here[2] += up_m
        point = [here[0], here[1], round(here[2]) if whole else here[2]]
        return point if rng.random() < .97 else point+[0.]  # some points carry more than their place

    def leg(stage, path, **more):
        legs.append({'stage': stage, 'path': path, 'speed_mps': rng.choice((0, 1.5, 30, 55., rng.uniform(1, 60))), **more})

    for _ in range(rng.choice((1, 1, 1, 2))):
        if rng.random() < .7:
            leg('parked', rng.choice(([], [move(0, 0, 0)], [move(0, 0, 0), move(0, 0, 0)])))
        if rng.random() < .7:
            leg('taxi_out', [move(rng.uniform(-40, 40), rng.uniform(-40, 40), 0) for _ in range(rng.randrange(1, 6))])
        leg('takeoff', [move(0, 0, 0), move(0, 0, rng.uniform(10, 60))])
        course = rng.uniform(0, 2*math.pi)
        for stage in STAGES:
            if rng.random() < .2:
                continue
            path = [move(0, 0, 0)]
            for _ in range(rng.choice((1, 1, 2, 3, 6))):
                course += rng.choice((0, rng.gauss(0, .3), rng.gauss(0, .3), math.pi, math.pi/2))
                length = rng.choice((0, .00005, .9, 1., 1.1, 60, 400, rng.uniform(0, 3000)))
                path.append(move(length*math.sin(course), length*math.cos(course), rng.choice((0, 0, rng.uniform(-80, 80)))))
            leg(stage, path)
        if rng.random() < .8:
            leg('landing', [move(0, 0, 0), move(0, 0, -rng.uniform(5, 60))])
        if rng.random() < .8:
            leg('taxi_in', [move(rng.uniform(-40, 40), rng.uniform(-40, 40), 0) for _ in range(rng.randrange(1, 6))])
        leg(rng.choice(('charge', 'parked')), rng.choice(([], [move(0, 0, 0)]*2)))
    if rng.random() < .15:
        spoiled = rng.choice(legs)
        name = rng.choice(('stage', 'speed_mps', 'path'))
        spoiled.pop(name)
    if rng.random() < .1:
        legs.append(rng.choice(legs))  # over the same ground again
    return {'legs': legs}


def flight(rng, legs):
    """A pilot along the plan, at some distance from it, now and then the wrong way round or standing still."""
    points = [point for leg in legs['legs'] for point in leg.get('path') or []] or [[127., 37.5, 100.]]
    at, step = rng.random(), rng.choice((0, .002, .02, .1, -.02))
    offset, kind = rng.choice((0, 0, 3, 40, 300)), rng.choice(('velocity', 'velocity', 'heading', 'none'))
    for number in range(rng.choice((1, 2, 4, 8))):
        place = min(max(at+number*step, 0), .999999)*(len(points)-1)
        a = points[int(place)]
        b = points[min(int(place)+1, len(points)-1)]
        share = rng.choice((0, 1, place-int(place), place-int(place)))
        longitude, latitude, altitude = (a[k]+share*(b[k]-a[k]) for k in range(3))
        course = math.atan2((b[0]-a[0])*88000, (b[1]-a[1])*111320)+rng.choice((0, 0, rng.gauss(0, .4), math.pi))
        speed = rng.choice((0, .4, .5, .6, 20, rng.uniform(0, 60)))
        entity = dict(latitude_deg=latitude+rng.gauss(0, offset)/111320, longitude_deg=longitude+rng.gauss(0, offset)/88000, altitude_m=altitude+rng.gauss(0, offset)/5,
                      heading_deg=rng.choice((math.degrees(course), 0, None, 270)), velocity_ecef_mps=None, entity_id='scenario:수동 1', state_time=1766534400.+number,
                      flight_phase=rng.choice(('cruise', 'landing', '순항')))
        if kind == 'velocity':
            entity['velocity_ecef_mps'] = ecef(latitude, longitude, speed*math.sin(course), speed*math.cos(course), rng.choice((0, rng.uniform(-3, 3))))
        elif kind == 'none':
            entity['velocity_ecef_mps'] = rng.choice(((0., 0., 0.), (0, 0, 0), None))
        yield entity


def ecef(latitude_deg, longitude_deg, east, north, up):
    lat, lon = math.radians(latitude_deg), math.radians(longitude_deg)
    return (-math.sin(lon)*east-math.sin(lat)*math.cos(lon)*north+math.cos(lat)*math.cos(lon)*up,
            math.cos(lon)*east-math.sin(lat)*math.sin(lon)*north+math.cos(lat)*math.sin(lon)*up, math.cos(lat)*north+math.sin(lat)*up)


def run(case):
    from dataclasses import replace
    from solutions.aam.integrated_operations.mission.replay_prediction import manual_reference
    way, *rest = case
    if way == 'flown':
        legs, seen = rest
        answers = []
        try:
            for entity in seen:
                answers.append(manual_reference(types.SimpleNamespace(**entity), legs, answers[-1] if answers else None))
        except TypeError:  # Python names the operator that failed, the C++ module the argument
            return 'TypeError'
        return answers, [manual_reference(types.SimpleNamespace(**entity), legs) for entity in seen[1:]]
    if way == 'changed':
        answers = []
        for legs, entity in rest[0]:
            answers.append(manual_reference(types.SimpleNamespace(**entity), legs, answers[-1] if answers else None))
        return answers
    entity, intent, offsets = rest
    entity, intent = rebuild(entity), rebuild(intent)
    legs = {}
    for waypoint in intent.waypoints:  # the plan the intent was made of
        leg = legs.setdefault(waypoint.phase, {'stage': waypoint.phase, 'speed_mps': waypoint.speed_mps, 'path': [[*waypoint.start[1::-1], waypoint.start[2]]]})
        leg['path'].append([*waypoint.end[1::-1], waypoint.end[2]])
    legs, answers = {'legs': list(legs.values())}, [manual_reference(entity, {'legs': list(legs.values())})]
    for east, north, up, heading in offsets:
        moved = replace(entity, latitude_deg=entity.latitude_deg+north*3e-3, longitude_deg=entity.longitude_deg+east*3e-3, altitude_m=entity.altitude_m+up*20, heading_deg=heading)
        answers.append(manual_reference(moved, legs, answers[-1]))
    return answers
