"""mission/flight_forecast.py: the pilot layer step by step, the response model and the path of a flight over the next seconds."""
import math

COMPARE_INPUTS = False
HEADING_LEAD_RAD = .55
MODEL = ('time_s', 'north_m', 'east_m', 'altitude_m', 'north_mps', 'east_mps', 'climb_mps', 'heading_rad', 'yaw_radps', 'accel_n', 'accel_e')


def response(rng):
    if rng.random() < .5:
        return None
    values = dict(acceleration_mps2=rng.uniform(1, 8), brake_mps2=rng.uniform(1, 8), vertical_mps2=rng.choice([3, rng.uniform(1, 5)]),
                  yaw_acceleration_deg_s2=rng.choice([205, rng.uniform(40, 300)]), max_tilt_deg=rng.choice([32, rng.uniform(5, 50)]))
    for name, low, high in (('response_s', .2, 1.), ('velocity_s', .3, 1.5), ('attitude_s', .05, .5), ('drag_per_s', 0., .2),
                            ('drag_per_m', 0., .02), ('climb_s', .05, 1.), ('heading_radps', 2., 9.), ('heading_damping', .2, 1.2)):
        if rng.random() < .7:
            values[name] = rng.uniform(low, high)
    return values


def request(rng, still=.4):
    if rng.random() < still:
        return (0., 0., rng.choice([0., 0., rng.uniform(-2, 2), 5e-5]), rng.choice([0., rng.uniform(-90, 90)]))
    return (rng.uniform(-9, 9), rng.uniform(-9, 9), rng.choice([0., rng.uniform(-3, 3)]), rng.choice([0, rng.uniform(-90, 90)]))


def state(rng, time=0., slow=False):
    reach = .3 if slow else 9.
    return dict(time_s=time, grounded=rng.random() < .1, north_m=rng.uniform(-90, 90), east_m=rng.uniform(-90, 90),
                altitude_m=rng.choice([0., rng.uniform(0, 3), rng.uniform(0, 40)]), heading_deg=rng.choice([0., 359.9, rng.uniform(0, 360)]),
                north_mps=rng.uniform(-reach, reach), east_mps=rng.uniform(-reach, reach), climb_mps=rng.uniform(-.2, .2) if slow else rng.uniform(-3, 3))


def after(rng, before, dt):
    slow = rng.random() < .5
    turned = {**state(rng, before['time_s'] + dt, slow), 'grounded': rng.random() < .1}
    for name in ('north_m', 'east_m', 'altitude_m'):
        turned[name] = before[name] + rng.uniform(-.5, .5)
    turned['heading_deg'] = (before['heading_deg'] + rng.uniform(-9, 9)) % 360
    return turned


def about(rng, square):
    """Two numbers whose squares add up to almost this."""
    size, angle = math.sqrt(square * (1 + rng.choice([-.1, -3e-4, 0., 3e-4, .1]))), rng.uniform(-math.pi, math.pi)
    return size * math.cos(angle), size * math.sin(angle)


def motion(rng):
    row = state(rng, slow=rng.random() < .6)
    pull = rng.choice([.05, 5.])
    moved = dict({name: row[name] for name in MODEL[1:7]}, heading_rad=rng.uniform(-math.pi, math.pi), accel_n=rng.uniform(-pull, pull),
                 accel_e=rng.uniform(-pull, pull))
    if rng.random() < .4:  # where the pilot layer decides that the aircraft has stopped
        moved['north_mps'], moved['east_mps'] = about(rng, rng.choice([.06, 1., 2.25]))
        moved['accel_n'], moved['accel_e'] = about(rng, rng.choice([.005, .01]))
        moved['climb_mps'] = rng.choice([-1, 1]) * .16 * (1 + rng.choice([-.1, -3e-4, 0., 3e-4, .1]))
    return moved


def let_go(rng):
    """The sticks held for a moment and let go: the command dies away and the layer looks for a place to hold."""
    asked = [request(rng, 0.) for _ in range(rng.randint(0, 2))] + [(0., 0., 0., 0.)] * rng.randint(3, 25)
    return asked, [motion(rng) for _ in asked]


def cases(rng, count):
    while True:
        kind = rng.random()
        wind = rng.choice([(0., 0., 0.), (rng.uniform(-12, 12), rng.uniform(-12, 12), 0.), (3, 0, 0)])
        layer = dict(response=response(rng), heading=rng.uniform(-3, 3), requests=[request(rng) for _ in range(rng.randint(0, 12))])
        layer['motions'] = [motion(rng)]
        for _ in layer['requests'][1:]:
            layer['motions'].append(motion(rng) if rng.random() < .3 else layer['motions'][-1])
        layer['dt'] = rng.choice([.1, .04, .01])
        if rng.random() < .3:
            layer['requests'], layer['motions'] = let_go(rng)
        before = state(rng, rng.uniform(0, 100))
        now = after(rng, before, rng.choice([.04, .04, .1, 0., 1e-7]))
        if kind < .35:
            yield dict(kind='layer', layer=layer)
        elif kind < .55:
            states = [before]
            for _ in range(rng.randint(1, 12)):
                states.append(after(rng, states[-1], rng.choice([.04, .04, .04, 0.])))
            asked = [request(rng, .6) for _ in states]
            way = rng.random()
            if way < .3:  # turning over north against the lead the command may have
                side = rng.choice([-1, 1])
                asked = [(2., 0., 1., side * 90.)] * len(states)
                states = [{**row, 'heading_deg': (359.5 + rng.uniform(-.5, 1.5)) % 360, 'grounded': False} for row in states]
                layer['requests'], layer['motions'] = [], []
                layer['heading'] = math.radians(states[0]['heading_deg']) + side * (HEADING_LEAD_RAD - rng.uniform(-.01, .01))
            elif way < .7:  # let go and nearly standing: only the change of speed says whether it has stopped
                layer['requests'], layer['motions'] = [], []
                asked = [(0., 0., 0., 0.)] * len(states)
                pull, turn = rng.choice([.05, .099, .101, .2]), rng.uniform(-math.pi, math.pi)
                north, east = rng.uniform(.3, .9), rng.uniform(.3, .9)
                states = [{**row, 'grounded': False, 'north_mps': north + pull * math.cos(turn) * (row['time_s'] - before['time_s']),
                           'east_mps': east + pull * math.sin(turn) * (row['time_s'] - before['time_s'])} for row in states]
            yield dict(kind='follow', layer=layer, states=states, asked=asked, steps=rng.choice([4, 4, 1, 7]))
        elif kind < .75:
            yield dict(kind='model', layer=layer, wind=wind, before=rng.choice([None, before]), now=now, own=rng.random() < .5,
                       asked=[request(rng) for _ in range(rng.randint(1, 40))])
        else:
            span = {} if rng.random() < .6 else dict(horizon_s=rng.uniform(.2, 6), interval_s=rng.choice([.25, .5, .1]), step_s=rng.choice([.05, .04]))
            yield dict(kind='path', layer=layer, wind=wind, before=rng.choice([None, before]), now=now, own=rng.random() < .5, span=span,
                       speed=rng.uniform(0, 7), climb=rng.choice([0., rng.uniform(-3, 3)]), yaw=rng.choice([0., rng.uniform(-80, 80)]))


def look(pilot):
    return (pilot.command_n, pilot.command_e, pilot.command_climb, pilot.command_yaw, pilot.target_heading, pilot.hover, pilot.hold_altitude)


def seen(model):
    return [model[name] for name in MODEL], look(model['pilot'])


def run(case):
    from solutions.aam.flight_simulation.mission.flight_forecast import FlightForecast, FlightResponse, PilotLayer
    figures = case['layer']['response']
    fitted = FlightResponse(**figures) if figures else FlightResponse.of('camera')
    pilot = PilotLayer(fitted, case['layer']['heading'])
    story = [look(pilot)]
    for asked, moved in zip(case['layer']['requests'], case['layer']['motions']):
        story.append((pilot.shape(asked, moved, case['layer']['dt']), look(pilot)))
    if case['kind'] == 'layer':
        kept = pilot.copy()
        pilot.reset(1.5)
        return story, look(pilot), look(kept)
    if case['kind'] == 'follow':
        states = case['states']
        for asked, a, b in zip(case['asked'], states, states[1:]):
            pilot.follow(asked, a, b, case['steps'])
            story.append(look(pilot))
        return story
    forecast = FlightForecast(fitted, case['wind'])
    own = pilot if case['own'] else None
    if case['kind'] == 'model':
        model = forecast.start(case['now'], case['before'], own)
        story.append(seen(model))
        for asked in case['asked']:
            forecast.advance(model, asked, .05)
            story.append((seen(model), FlightForecast.observed(model)))
        return story, look(pilot)
    asked = []

    def command(at):
        asked.append(sorted(at.items()))
        heading = math.radians(at['heading_deg'])
        return case['speed']*math.cos(heading), case['speed']*math.sin(heading), case['climb'], case['yaw']

    return forecast.path(case['now'], command, previous=case['before'], pilot=own, **case['span']), asked[::9], len(asked), look(pilot)
