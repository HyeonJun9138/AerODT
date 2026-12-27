"""solutions/aam/integrated_operations/mission/scenario_pilots.py: one flight along its route, the pilots of a day and what they decide.

Flights are flown in two ways: on the compiled models, for a few seconds or to the end, and on a flight that follows a script. The
second notes what it is asked for, jumps over waypoints, sinks below its plan, takes too long, fails, or lacks what a flight can do.
Every sample, every request and every answer of the pilots' seat is compared, also through the sensor pilots of the physical fleet.
"""
from collections.abc import Mapping
import math
import os

FOR_THE_RECORD = os.environ.get('PARITY_REAL') == 'off'
MODELS = ('quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8')
NEAR = (None, .001, 12.3456, 12.34561, 12.3465, 12.3461)  # headings of which some are one question
ASSETS, UNKNOWN = ('projectairsim_airtaxi', 'joby_s4', 'amvlab_evtol', 'kp2a'), ('nobody', 'KP2')
FLOWN_AS = dict(projectairsim_airtaxi='quad_tilt1600', joby_s4='joby_tilt6', amvlab_evtol='amvlab_tilt8', kp2a='kp2a_tilt')
BUILT = 'data/workspace/build/aerodt/windows-release/bin/vehicle_models'
ABILITIES = ('control_surfaces', 'actuator_observation', 'guidance_status', 'waypoint_start_s')
RULES = dict(arrival_request_lead_s=(60, 600), traffic_horizontal_m=(60, 300), traffic_vertical_m=(20, 90), max_speed_mps=(15, 60),
             precision_capture_m=(2, 40), turn_capture_m=(20, 300), approach_brake_mps2=(.4, 1.5), approach_gain=(.2, .8),
             climb_rate_mps=(2, 9), descent_rate_mps=(1, 5), hold_speed_mps=(4, 15), approach_horizontal_speed_mps=(4, 20))


# ---------------------------------------------------------------- inputs
def rules(rng):
    values = {name: rng.uniform(*span) if rng.random() < .8 else round(rng.uniform(*span)) for name, span in RULES.items() if rng.random() < .3}
    if rng.random() < .15:
        values[rng.choice(('traffic_avoidance', 'pilot_self_hold'))] = rng.random() < .5
    if rng.random() < .3:
        # All the numbers of the guidance. With some of them only, the flight models keep their own.
        values.update(approach_brake_mps2=.7, approach_gain=.35, reverse_speed_mps=8., reverse_transition_s=20., reverse_margin_m=100.,
                      reverse_brake_span=rng.random() < .7, climb_rate_mps=rng.uniform(3, 8), descent_rate_mps=2.54, landing_rate_mps=1.2,
                      hover_capture_m=.6, hover_settle_s=1., descent_settle_s=1., hold_speed_mps=8., wing_stall_mps=23., wing_recover_mps=26.,
                      approach_horizontal_speed_mps=10., wing_altitude_gain=.7)
    return values


def moved(place, metres, degrees, height=None):
    return (place[0] + metres * math.cos(math.radians(degrees)) / 111320.,
            place[1] + metres * math.sin(math.radians(degrees)) / (111320. * math.cos(math.radians(place[0]))),
            place[2] if height is None else height)


def way(rng, model=None, leg=900.):
    """A route as (stage, points, duration, speed) of its phases, and the aircraft model."""
    deck, top, heading = rng.choice((0., 12.5, 41.)), rng.uniform(60, 330), rng.uniform(0, 360)
    top += deck
    place = (37.5 + rng.uniform(-.2, .2), 127. + rng.uniform(-.2, .2), deck)
    phases = []
    if rng.random() < .8:
        phases.append(('gate_out', [moved(place, 40, heading + 180), moved(place, 12, heading + 160), place], 21., 2.5))
    hover = place[:2] + (deck + rng.choice((15., 30.5, 0.)),)
    phases.append(('takeoff', [place, hover], 12., 2.5))
    place = hover
    if rng.random() < .9:
        climb = [place]
        for part in range(rng.choice((1, 1, 2, 3))):
            climb.append(moved(climb[-1], rng.uniform(.3, 1) * leg, heading, climb[-1][2] + (top - climb[-1][2]) * (part + 1) / 3))
        phases.append(('climb', climb, 40., rng.choice((30., 45., 66.87772))))
        place = climb[-1]
    ground = deck + rng.choice((0., 0., 0., -30., 25.))  # where it lands
    cruise = [place]
    for _ in range(rng.choice((0, 1, 1, 2, 3, 5))):
        heading += rng.choice((0, 0, rng.uniform(-100, 100)))
        cruise.append(moved(cruise[-1], rng.choice((0., 1., rng.uniform(.2, 2) * leg)), heading, top))
    phases.append(('cruise', cruise, 100., rng.choice((60., 66.87772, 25., 90., 0., .4))))
    place = cruise[-1]
    if rng.random() < .15:
        phases.insert(rng.randrange(len(phases) + 1), (rng.choice(('charge', 'parked', 'hold', 'hold_exit', 'transit')), [place, place], 5., 3.))
    if rng.random() < .9:
        low = moved(place, .8 * leg, heading, ground + 30.)
        phases.append(('descent', [place, moved(place, .3 * leg, heading, (top + deck) / 2), low] if rng.random() < .5 else [place, low], 50., 20.))
        place = low
    phases.append(('landing', [place, place[:2] + (ground,)], 26., 1.2))
    place = place[:2] + (ground,)
    if rng.random() < .85:
        first = moved(place, rng.choice((0., .01, .049, .06, 8., 30.)), rng.uniform(0, 360))
        phases.append(('gate_in', [place, first, moved(first, 25, rng.uniform(0, 360))] if rng.random() < .8 else [place], 30., 3.))
    if rng.random() < .06:
        phases = [phase for phase in phases if phase[0] in ('gate_out', 'gate_in')] or phases
    if rng.random() < .04:
        at = rng.randrange(len(phases))
        phases[at] = (phases[at][0], phases[at][1][:1], *phases[at][2:])
    return dict(phases=phases, model=model)


def short_way(model, cruise_s=60.):
    """Two minutes up, along and down again, at speeds every rule allows."""
    pad = (37.5, 127., 20.)
    top, there = moved(pad, 350, 40., 120.), moved(pad, 900, 40., 120.)
    return dict(model=model, phases=[
        ('gate_out', [moved(pad, 25, 200., 20.), pad], 21., 2.5), ('takeoff', [pad, pad[:2] + (50.,)], 12., 2.5),
        ('climb', [pad[:2] + (50.,), top], 40., 30.), ('cruise', [top, there], cruise_s, 30.), ('descent', [there, moved(there, 250, 40., 50.)], 50., 10.),
        ('landing', [moved(there, 250, 40., 50.), moved(there, 250, 40., 20.)], 26., 1.2),
        ('gate_in', [moved(there, 250, 40., 20.), moved(there, 280, 40., 20.)], 30., 3.)])


def with_gate(phases):
    """A route without the way to its gate is no arrival."""
    if any(phase[0] == 'gate_in' for phase in phases):
        return phases
    end = phases[-1][1][-1] if phases[-1][1] else (37.5, 127., 20.)
    return phases + [('gate_in', [end, moved(end, 20, 45.)], 30., 3.)]


def other_arrival(rng, route):
    """The same route with another end, as a later choice of the pad makes it."""
    phases = [(stage, list(points), duration, speed) for stage, points, duration, speed in route['phases']]
    if rng.random() < .12:  # the same way, with a point less or some more before the gate
        at = max(index for index, phase in enumerate(phases) if phase[0] != 'gate_in' or index == 0)
        points = phases[at][1]
        phases[at] = phases[at][0], rng.choice((points, points[:-1], points + [moved(points[-1], 3. + more, 45.) for more in range(rng.randrange(1, 4))])), *phases[at][2:]
        return dict(phases=with_gate(phases), model=route['model'])
    first = rng.randrange(len(phases)) if rng.random() < .3 else max(0, len(phases) - rng.choice((2, 3, 3, 4)))
    metres, degrees, up = rng.uniform(5, 80), rng.uniform(0, 360), rng.choice((0., 0., rng.uniform(-45, 5)))
    for at in range(first, len(phases)):
        stage, points, duration, speed = phases[at]
        skip = 1 if at == first else 0
        points = points[:skip] + [moved(point, metres, degrees, point[2] + up) for point in points[skip:]]
        phases[at] = stage, points, duration * rng.choice((1, 1, 60)), speed * rng.choice((1, 1, 1.2))
    if rng.random() < .1:
        phases = [phase for phase in phases if phase[0] == 'gate_in' or rng.random() < .8] or phases[-1:]
    return dict(phases=with_gate(phases), model=route['model'] if rng.random() < .93 else rng.choice((None, *MODELS)))


def weather(rng):
    speed, towards = rng.uniform(0, 11.9), rng.uniform(0, 2 * math.pi)
    return dict(version=1, temperature_c=rng.uniform(-10, 35), pressure_hpa=rng.uniform(990, 1030), wind_north_mps=speed * math.cos(towards),
                wind_east_mps=speed * math.sin(towards), rain_mm_h=rng.choice((0, rng.uniform(0, 40))), snow_water_mm_h=0)


def script(rng):
    """How the made flight goes: waypoints per second, seconds that pass for one that is flown, how it drifts and what goes wrong."""
    return dict(pace=rng.choice((.02, .1, .4, 1.3, 6.)), along=0., capable=rng.choice((True,) * 8 + (False, None)), clock=rng.choice((1., 1., 1., 1., 40., 900.)), sink=rng.choice((0., 0., 0., .5, 9.)),
                seed=rng.randrange(10**6), fails=rng.choice((None, None, None, None, 0, rng.randrange(12))),
                fault=rng.choice(('RuntimeError', 'ValueError', 'KeyError', 'ZeroDivisionError')),
                lacks=[name for name in ABILITIES if rng.random() < .12], refuses=rng.random() < .15, starts=rng.random() < .8)


def flyable(steps, script):
    """A flight that does not tell where it is cannot be given another arrival."""
    return [step for step in steps if 'guidance_status' not in script['lacks'] or step[0] not in ('replace', 'replace_arrival')]


def heading_of(rng):
    return rng.choice((None, 0, 0., rng.uniform(-180, 360), 90))


def place_of(rng, route):
    points = rng.choice(route['phases'])[1]
    return moved(rng.choice(points), rng.uniform(0, 200), rng.uniform(0, 360), rng.uniform(20, 300))


def flight_steps(rng, route, made, whole=False):
    if whole:
        return [('advance', 1., None)] * 600
    steps, hold, usual, patience = [], None, rng.choice((.2, .2, 1., 2.) if made else (.2, .2, .1, 1.)), rng.choice((.1, .1, .3))
    for _ in range(rng.randrange(1, 40)):
        draw = rng.random()
        if draw < .8:
            if rng.random() < patience:
                hold = None if hold else place_of(rng, route)
            steps.append(('advance', usual if rng.random() < .85 else rng.choice((0, .05, 2.)), hold))
        elif draw < .9:
            steps.append(('replace', rng.randrange(1, 3)))
        elif draw < .97:
            steps.append(('look',))
        elif draw < .985 or made:
            steps.append(('traffic', rng.choice((0., 35.)), rng.choice((1., .8))))
        else:
            steps.append(('close',))
    return steps


def seat_steps(rng, routes, heavy):
    """What the day engine and the tools ask of the pilots of a few aircraft."""
    names, steps, started = [f'A{index}' for index in range(1, 7)], [], []
    arrivals = [at for at, route in enumerate(routes) if with_gate(route['phases']) is route['phases']]
    usual = rng.choice((.2, .2, 1.))

    def request():
        name = rng.choice(started) if started and rng.random() < .97 else rng.choice(names)
        return name, usual if rng.random() < .9 else rng.choice((0, .05, .013, .5)), place_of(rng, routes[0]) if rng.random() < .1 else None

    if rng.random() < .2:  # the weather of a day is told before anybody flies
        steps.append(('set_departure_weather', weather(rng), rng.sample(ASSETS, 1)))
    for _ in range(rng.randrange(3, 40)):
        draw = rng.random()
        if draw < .22 or not started:
            name = rng.choice(names)
            steps.append(('start', name, rng.randrange(len(routes)), heading_of(rng)))
            if name not in started:
                started.append(name)
        elif draw < .55:
            asked = [request() for _ in range(rng.choice((0, 1, 2, 5, 9)))]
            if heavy:  # two steps of one heavy aircraft at once were flown by two threads
                asked = list({name: (name, *rest) for name, *rest in asked}.values())
            steps.append(('submit_many', asked))
        elif draw < .6:
            steps.append(('submit', *request()))
        elif draw < .66:
            steps.append(('advance', *request()))
        elif draw < .71:
            name = rng.choice(names)
            steps.append(('finish', name))
            started = [other for other in started if other != name]
        elif draw < .75:
            steps.append(('set_traffic', rng.choice(names), rng.choice(({}, {'right_m': 35.}, {'speed_factor': .8}, {'right_m': 12, 'speed_factor': .9, 'action': 'x'}))))
        elif draw < .78:
            steps.append(('set_landing_yaw', rng.choice(names), rng.choice((90., -20, 359.5))))
        elif draw < .85:
            steps.append(rng.choice((('can_replace_arrival', rng.choice(names)), ('replace_arrival', rng.choice(names), rng.choice(arrivals)))))
        elif draw < .9:
            steps.append(('flights',))
        elif draw < .93:
            steps.append(rng.choice((('drain',), ('drain',), ('capture', rng.random() < .5))))
        elif draw < .95:
            # One that nobody can fly at most: which of two is named is chance in the old program.
            steps.append(('set_departure_weather', rng.choice((None, weather(rng))),
                          rng.sample(ASSETS, rng.choice((0, 1, 1, 2))) + rng.sample(UNKNOWN, rng.choice((0, 0, 0, 1)))))
        elif draw < .97:
            steps.append(('rule', rng.choice(list(RULES)), rng.uniform(3, 60)))
        else:
            steps.append(('close',))
            started = []
    return steps


def estimate_steps(rng, routes):
    steps = []
    for _ in range(rng.randrange(1, 25)):
        draw, asked = rng.random(), (rng.randrange(len(routes)), rng.choice((heading_of(rng), rng.choice(NEAR))))
        if draw < .3:
            steps.append(('estimate_to_entry', *asked))
        elif draw < .5:
            steps.append(('cached_entry_estimate', *asked))
        elif draw < .55:
            steps.append(('prepare_entry_estimate', *asked))
        elif draw < .75:
            steps.append(('estimate_many', [(rng.randrange(len(routes)), rng.choice((asked[1], heading_of(rng), rng.choice(NEAR)))) for _ in range(rng.choice((0, 1, 3, 12)))], rng.random() < .8))
        elif draw < .8:
            steps.append(('rule', rng.choice(list(RULES)), rng.choice((3., 5., 7.5))))
        elif draw < .85:
            steps.append(('set_departure_weather', rng.choice((None, weather(rng))), []))
        else:
            observed = dict(first_index=rng.randrange(3), position=place_of(rng, routes[0]), end_index=rng.choice((None, 3)),
                            velocity=(rng.uniform(-50, 50), rng.uniform(-50, 50), rng.uniform(-3, 3)), heading=rng.uniform(0, 360), tilt_deg=rng.uniform(0, 90))
            steps.append(('remaining_route_estimate', asked[0], rng.choice((None, None, {'climb_rate_mps': 2.})), observed))
    return steps


def traffic(rng):
    """Aircraft on their way to a pad, with what PSU told them, some of it unusable."""
    def number(low, high):
        return rng.choice((None, 'x', True, float('nan'), float('inf'))) if rng.random() < .12 else round(rng.uniform(low, high)) if rng.random() < .2 else rng.uniform(low, high)
    rows, exact = [], rng.random() < .4
    for index in range(rng.randrange(0, 7)):
        row = dict(aircraft_id=f'A{index}', phase=rng.choice(('cruise', 'descent', 'hold')), latitude_deg=37.5 + rng.gauss(0, .003),
                   longitude_deg=127. + rng.gauss(0, .003), altitude_m=rng.uniform(280, 330), heading_deg=rng.uniform(0, 360),
                   speed_mps=rng.uniform(0, 50), sequence=index, destination='V1', arrival_fato=rng.choice(('F1', 'F2', 'F1', 'F2', 'F1', 'F2', None)), requested_s=rng.uniform(0, 100))
        if rng.random() < .85:
            forecast = dict(order=index, expected_wait_s=number(0, 900), touchdown_soc_pct=number(5, 60), reserve_soc_pct=number(20, 35),
                            critical_soc_pct=number(8, 24))
            energy = dict(unimpeded_soc_pct=number(10, 70), hold_soc_pct_per_s=number(-.001, .05))
            if exact:  # numbers that meet each other, and halves to round
                forecast.update(touchdown_soc_pct=rng.choice((0, 8, 20, 20., 25, 24.875, 100, -1, 101)), reserve_soc_pct=rng.choice((20, 25, 25., 8, 100, 101)),
                                critical_soc_pct=rng.choice((0, 8, 8., 20, 25, 100, -1)))
                energy = dict(unimpeded_soc_pct=rng.choice((8, 20, 25)) + rng.randrange(-4, 90) * .125, hold_soc_pct_per_s=rng.choice((.5, .25, 1, .125, .5, 0, -.5)))
            for name in rng.sample(list(forecast), rng.choice((0, 0, 0, 1))):
                forecast.pop(name)
            row.update(psu_forecast=rng.choice((forecast,) * 9 + (None, {})), psu_order=rng.choice((index, index, index + 1, 0, None)),
                       manual=rng.random() < .1, **energy)
            for name in rng.sample(('manual', 'psu_order', 'unimpeded_soc_pct', 'hold_soc_pct_per_s'), rng.choice((0, 0, 0, 1))):
                row.pop(name)
        rows.append(row)
    return rows


def outlook(rng):
    """A departure of an operating day and those in the air whom it could meet: as the engine tells it, with routes instead of names."""
    pad = (37.5, 127., 20.)
    hover, up = (*pad[:2], 50.), moved(pad, rng.choice((600, 900)), 40, 300.)
    turn, entry = moved(up, 1500, rng.choice((40, 60)), 300.), moved(up, rng.uniform(2500, 5000), 40, 300.)

    def flight(points, end, model):
        """From a pad over these points down to `end`."""
        low = moved(end, 40, 10, rng.choice((60., 60., 90., 140.)))
        return dict(model=model, phases=[('gate_out', [moved(points[0], 60, 200), points[0]], 30., 2.5), ('takeoff', [points[0], (*points[0][:2], points[0][2]+30.)], 12., 2.5),
                                         ('climb', [(*points[0][:2], points[0][2]+30.), points[1]], 40., 30.), ('cruise', points[1:], 100., rng.choice((45., 66.87772))),
                                         ('descent', [points[-1], low], 60., 10.), ('landing', [low, end], 26., 1.2), ('gate_in', [end, moved(end, 30, 90)], 30., 3.)])

    there = moved(entry, 500, 40, 20.)
    own = flight([pad, up, *([turn] if rng.random() < .5 else ()), entry], there, rng.choice((None, 'quad_tilt1600', 'joby_tilt6')))
    about = dict(takeoff_index=1, departure_heading=rng.choice((None, 40., 220.)))
    spacing, others, vacating = rng.choice((60., 150.)), [], rng.random() < .1
    for index in range(rng.randrange(1, 5)):
        row = dict(flight_id=f'F{rng.randrange(9)}', aircraft_id=f'A{index}', climb_end=None, inbound=False, holding=False)
        kind = rng.choice(('ahead', 'ahead', 'joins', 'crosses', 'comes', 'comes', 'waits', 'descends', 'descends', 'turns'))
        if kind == 'waits':
            row.update(position=moved(up, rng.uniform(0, 240), rng.uniform(0, 360), 300.+rng.choice((0., 30., 50.))), inbound=True, holding=True)
        elif kind in ('descends', 'turns'):
            here = moved(pad, rng.uniform(300, 1500), 40+rng.uniform(-8, 8), rng.choice((300., 200., 90.)))
            side = moved(pad, rng.uniform(80, 200), 130, 20.)
            row.update(inbound=True, position=here, approach=[here, moved(side, 100, 40, 90.), (*side[:2], 60.)], approach_heading=rng.choice((220., 180., None)),
                       bay_velocity=None, outbound=None)
            if kind == 'turns':
                out, bay = rng.choice((130, -50)), rng.uniform(300, 900)
                at = moved(here, rng.uniform(100, 400), out)
                row.update(approach=[here, at, moved(here, bay, out+rng.uniform(-30, 30)), moved(pad, rng.uniform(100, 1200), 40, 150.)],
                           outbound=own)
                speed = rng.uniform(1, 20)
                row['bay_velocity'] = (speed*math.cos(math.radians(out)), speed*math.sin(math.radians(out)), 0.)
            row.update(**about, vacating=vacating, entry_spacing_s=spacing, climb=[pad, hover, up])
        else:
            shared, start = kind in ('ahead', 'joins'), moved(pad, rng.uniform(3000, 6000), rng.uniform(0, 360))
            if kind == 'ahead':
                way = [pad, up, *([moved(turn, 100, 0)] if rng.random() < .3 else ()), entry]
            elif kind == 'joins':
                way = [start, moved(start, 800, 120, 300.), rng.choice((turn, moved(entry, 700, 200))), rng.choice((entry, moved(entry, rng.choice((60, 400)), 0)))]
            elif kind == 'crosses':
                middle = moved(up, rng.uniform(200, 2000), 40, 300.)
                way = [start, moved(middle, 1500, 130), moved(middle, 1500, -50)]
            else:
                way = [start, rng.choice((entry, turn, moved(turn, 60, 0))), rng.choice((turn, moved(up, 700, 40), moved(up, 300, 100))), moved(up, rng.choice((0, 90, 300)), 100)]
            route = flight(way, rng.choice((there, moved(there, 60, 90))) if shared else moved(pad, 100, 130), rng.choice((None, 'quad_tilt1600', 'joby_tilt6')))
            phase = rng.choice((1, 2, 2, 3, 3, 3))
            points = route['phases'][phase][1]
            segment = rng.randrange(max(1, len(points)-1))
            a, b, share = points[segment], points[min(segment+1, len(points)-1)], rng.random()
            row.update(position=tuple(u+(v-u)*share for u, v in zip(a, b)), same_origin=kind == 'ahead', same_fato=rng.random() < .5, departure_route=own, **about, entry_spacing_s=spacing,
                       shared_entry=shared, route=route, first_index=phase, heading=rng.choice((40., rng.uniform(0, 360))), segment_index=segment,
                       velocity=rng.choice(((rng.uniform(-50, 50), rng.uniform(-50, 50), 0.), None)), tilt_deg=rng.choice((None, 90., 0.)), inbound=kind == 'comes')
            if kind == 'ahead' and phase < 3 and rng.random() < .7:
                row['climb_end'] = up
        others.append(row)
    given = {} if rng.random() < .7 else rules(rng)
    return dict(kind='departure', rules=given, start=pad, climb_end=up, others=others, edge=rng.choice(LIMITS))


# What a pilot on the pad goes by, and how far it is moved to see where the answer changes.
LIMITS = (('traffic_horizontal_m', 10., 600.), ('traffic_vertical_m', 5., 200.), ('traffic_lookahead_s', .5, 200.), ('max_speed_mps', 5., 200.),
          ('traffic_clear_s', .5, 60.), ('approach_horizontal_speed_mps', 1., 40.), ('climb_rate_mps', 1., 20.), ('landing_rate_mps', .3, 4.))


def decision(rng):
    kind = rng.choice(('ask', 'traffic', 'departure', 'separation'))
    if kind == 'ask':
        given, lead = rules(rng), rng.choice((60, 180., rng.uniform(60, 600)))
        if rng.random() < .5:
            given['arrival_request_lead_s'] = lead
        return dict(kind=kind, rules=given, asked=[
            dict(remaining_s=rng.choice((rng.uniform(-20, 900), rng.randrange(400), 180., 180.5, 179.5, lead, lead + 1e-9, -20, -.4, .5, 1.5, 2.5, float('inf'), float('nan'))),
                 phase_index=rng.randrange(6), descent_index=rng.randrange(1, 9), **rng.choice(({}, {}, {'near_entry': False}, {'near_entry': True}))) for _ in range(5)])
    if kind == 'traffic':
        ticks, given = [traffic(rng) for _ in range(rng.randrange(1, 4))], rules(rng)
        if rng.random() < .15:  # nobody looks around: a row may leave out where the aircraft is
            given['traffic_avoidance'] = False
            ticks = [[{name: value for name, value in row.items() if name not in ('latitude_deg', 'longitude_deg', 'altitude_m', 'phase')} for row in rows]
                     for rows in ticks]
        return dict(kind=kind, rules=given, rows=ticks, now_s=rng.choice((25000., 30000.25, rng.uniform(0, 80000))))
    pad = (37.5, 127., 20.)
    if kind == 'departure' and rng.random() < .8:
        return outlook(rng)
    if kind == 'departure':
        up = moved(pad, 600, 40, 300.)
        others = [dict(flight_id=f'F{rng.randrange(5)}', aircraft_id=f'A{index}', position=moved(pad, rng.choice((0., rng.uniform(0, 400), rng.uniform(119, 121))), rng.uniform(0, 360), 90.),
                       climb_end=moved(up, rng.choice((0., rng.uniform(0, 250), rng.uniform(119, 121))), rng.uniform(0, 360), 300. + rng.choice((0., 45., 44.9, rng.uniform(-80, 80)))))
                  for index in range(rng.randrange(0, 7))]
        given = rules(rng)
        if rng.random() < .3:
            given.update(rng.choice(({'traffic_avoidance': False}, {'pilot_self_hold': False}, {'traffic_avoidance': True}, {'traffic_vertical_m': rng.uniform(20, 90)})))
        return dict(kind=kind, rules=given, start=pad, climb_end=up, others=others)
    rows = [dict(aircraft_id=f'A{index}', latitude_deg=37.5 + rng.gauss(0, .001), longitude_deg=127. + rng.gauss(0, .001), altitude_m=300. + rng.uniform(-30, 30),
                 airborne=True, speed_mps=rng.uniform(0, 5), heading_deg=rng.uniform(0, 360), instruction={'traffic_id': 'A0'},
                 guidance={'landing_yaw_mutable': True}) for index in range(rng.randrange(1, 5))]
    return dict(kind=kind, rules=rules(rng), rows=rows, target=moved((37.5, 127., 300.), rng.uniform(0, 400), rng.uniform(0, 360)))


def cases(rng, count):
    """The record for test_recorded.py has no compiled flights in it: it has to stay true when an aircraft model is built anew."""
    for case in some(rng):
        if not (FOR_THE_RECORD and 'compiled' in case.get('library', '')):
            yield case


def some(rng):
    yield dict(kind='names')
    yield dict(kind='crew', given=[{}, {'policy': None}, {'workers': None, 'fast_workers': None}, {'workers': 1, 'fast_workers': 1}, {'workers': '6', 'fast_workers': '2'}, {'workers': 64},
                                   {'workers': 65, 'fast_workers': 64}, {'workers': 90, 'fast_workers': 90}, {'workers': 0, 'fast_workers': 3}, {'workers': -4}, {'workers': 2.9, 'fast_workers': 1.9},
                                   {'workers': 8, 'fast_workers': -2}, {'workers': 8, 'fast_workers': 7, 'placement': {'fast': (257, 258), 'general': None}},
                                   {'workers': 8, 'placement': {'fast': (257,), 'general': None}}])
    # More questions than answers are kept, and one of the first again.
    routes = [way(rng, rng.choice((None, *MODELS))) for _ in range(12)]
    yield dict(kind='seat', seat='plain', library='object', rules={}, workers=None, fast=0, script=None, routes=routes,
               steps=[('estimate_many', [(at % 12, at * .001) for at in range(1100)]), ('cached_entry_estimate', 3, .003), ('cached_entry_estimate', 3, 1.095),
                      ('estimate_to_entry', 3, .003), ('estimate_many', [(at % 12, 1. + at * .01) for at in range(600)]), ('cached_entry_estimate', 3, .003)])
    # The question for which all the others are forgotten.
    yield dict(kind='seat', seat='plain', library='object', rules={}, workers=None, fast=0, script=None, routes=routes[:1],
               steps=[('estimate_many', [(0, at * .001) for at in range(1023)], False), ('cached_entry_estimate', 0, 0.), ('estimate_to_entry', 0, 5.), ('cached_entry_estimate', 0, 0.),
                      ('estimate_to_entry', 0, 6.), ('cached_entry_estimate', 0, 0.), ('cached_entry_estimate', 0, 6.)])
    for budget in ({'scenario_physics_workers': 24, 'scenario_physics_fast_workers': 7}, {'scenario_physics_workers': 24, 'scenario_physics_fast_workers': 8},
                   {'scenario_physics_workers': 24, 'scenario_physics_fast_workers': 30}, {'scenario_physics_workers': 0, 'scenario_physics_fast_workers': 3},
                   {'scenario_physics_workers': 90, 'scenario_physics_fast_workers': 0}, {'scenario_physics_workers': '6'}, {'scenario_physics_workers': 9, 'scenario_physics_fast_workers': '3'},
                   {'scenario_physics_workers': 9, 'scenario_physics_fast_workers': None}, {'scenario_physics_workers': 1, 'scenario_physics_fast_workers': 1}):
        for performance in (None, tuple((256 + 2 * unit, 257 + 2 * unit) for unit in range(8))):
            yield dict(kind='operating_day', budget=budget, performance=performance, rules=rules(rng))
    while True:
        draw = rng.random()
        if draw < .2:
            yield decision(rng)
        elif draw < .22:  # the weather of a day, for aircraft of which some cannot fly in it
            told, kind = script(rng), rng.choice(('made', 'made', 'compiled', 'one made', 'one compiled', 'object', 'nothing built'))
            assets = rng.sample(ASSETS, rng.choice((0, 1, 1, 2, 4))) + rng.sample(UNKNOWN, rng.choice((0, 0, 0, 1)))
            told['missing'] = rng.choice((None, MODELS[0], FLOWN_AS.get(assets[0])) if assets else (None,))
            yield dict(kind='weather', library=kind, script=told, sample=rng.choice((None, weather(rng), weather(rng), {}, {**weather(rng), 'wind_east_mps': rng.choice((99., None, 'x'))})),
                       assets=assets if kind in ('made', 'compiled') and not told['missing'] else assets[:1])
        elif draw < .33:
            # Few different routes, so that somebody asks the same again.
            routes = [way(rng, rng.choice((None, 'quad_tilt1600', 'joby_tilt6'))) for _ in range(3)]
            routes += [dict(routes[0]), other_arrival(rng, routes[0])]
            # Another way to the same start: nothing changes for the estimate.
            routes.append(dict(routes[0], phases=[(rng.choice(('charge', 'parked', 'gate_out')), [routes[0]['phases'][0][1][0]] * 2, 9., 1.)] + routes[0]['phases']))
            if rng.random() < .05:
                routes[1]['model'] = 'nobody'
            yield dict(kind='seat', seat='plain', library=rng.choice(('object', 'object', 'made')), rules=rules(rng), workers=4, fast=0, script=script(rng),
                       routes=routes, steps=estimate_steps(rng, routes))
        elif draw < .65:
            made = rng.random() < .8
            whole = not made and rng.random() < .03
            by_model = rng.random() < .8
            model = rng.choice(MODELS[:1] if whole else MODELS) if rng.random() < .94 or whole else rng.choice((None, 'nobody'))
            route = short_way(model if by_model else None) if whole else way(rng, model if by_model or rng.random() < .3 else None)
            told = script(rng)
            yield dict(kind='flight', library=('made' if by_model else 'one made') if made else ('compiled' if by_model or model == 'nobody' else 'one compiled'),
                       routes=[route, other_arrival(rng, route), other_arrival(rng, route)], heading=heading_of(rng), rules=None if whole else rng.choice((None, rules(rng), rules(rng))),
                       weather=weather(rng) if rng.random() < .2 else None, script=told, steps=flyable(flight_steps(rng, route, made, whole), told))
        else:
            made, by_model = rng.random() < .85, rng.random() < .8
            routes = [way(rng, rng.choice(MODELS) if by_model else None) for _ in range(3)]
            routes += [other_arrival(rng, routes[0]), other_arrival(rng, routes[1])]
            fast, told = rng.choice((0, 0, 1, 3)), script(rng)
            steps = seat_steps(rng, routes, fast > 0)
            if not by_model:  # the same file for every aircraft: the first one it cannot fly is named
                steps = [(*step[:2], step[2][:1]) if step[0] == 'set_departure_weather' else step for step in steps]
            yield dict(kind='seat', seat=rng.choice(('plain', 'plain', 'sensor')), rules=rules(rng), workers=rng.choice((None, 1, 2, 4, 4, 6)), fast=fast,
                       library=('made' if by_model else 'one made') if made else ('compiled' if by_model else 'one compiled'), script=told, routes=routes,
                       steps=flyable(steps, told))


# ---------------------------------------------------------------- a flight that follows a script
class MadeFlight:
    def __init__(self, library, points, notes):
        import random
        self.library, self.points, self.notes, self.script = library, points, notes, library.script
        self.random = random.Random(self.script['seed'])
        self.time_s = self.sunk = 0.
        self.along = self.script['along']
        self.asked, self.starts = 0, {}

    def advance(self, seconds, hold=None):
        self.notes.append(('advance', seconds, hold))
        self.asked += 1
        if self.script['fails'] is not None and self.asked > self.script['fails']:
            raise {'RuntimeError': RuntimeError, 'ValueError': ValueError, 'KeyError': KeyError, 'ZeroDivisionError': ZeroDivisionError,
                   'OSError': OSError}[self.script['fault']]('비행 중단')
        before = int(self.along)
        self.time_s += seconds * self.script['clock']
        self.along += 0. if hold is not None else seconds * self.script['pace']
        self.sunk += seconds * self.script['sink']
        for waypoint in range(before + 1, int(self.along) + 1):
            self.starts[waypoint] = self.time_s - self.random.random() * seconds
        at = min(int(self.along), len(self.points) - 1)
        a, b = self.points[max(0, at - 1)], self.points[at]
        share = self.random.random()
        north, east, down = (a[axis] + (b[axis] - a[axis]) * share for axis in range(3))
        north_mps, east_mps, down_mps = (self.random.uniform(-40, 40) for _ in range(3))
        return (self.time_s, north, east, down + self.sunk, north_mps, east_mps, down_mps, self.random.uniform(-400, 800), self.random.uniform(-20, 20),
                self.random.uniform(-40, 40), self.random.uniform(0, 90), 0., self.random.uniform(0, 70), float(at == 0), float(int(self.along)),
                self.random.uniform(0, 300), float(self.along >= len(self.points)))

    def traffic(self, right_m=0, speed_factor=1):
        self.notes.append(('traffic', right_m, speed_factor))

    def set_landing_yaw(self, degrees):
        self.notes.append(('set_landing_yaw', degrees))
        return not self.script['refuses']

    def replace_arrival(self, expected, first, points, yaw):
        self.notes.append(('replace_arrival', expected, first, points, yaw))
        if self.script['refuses']:
            return False
        self.points = self.points[:first] + list(points)
        return True

    def close(self):
        self.notes.append(('close',))


def control_surfaces(flight):
    return None if flight.asked % 3 == 0 else (1.5 * flight.asked, -2., 0., 3.25)


def actuator_observation(flight):
    return None if flight.asked % 4 == 0 else {'package_id': '기체', 'step': flight.asked, 'tilt_deg': [flight.time_s, None], 'ok': True, 'mass_kg': 1600.}


def guidance_status(flight):
    if flight.script['refuses'] and flight.asked % 2:
        return {'available': False, 'reason': 'not_started', 'waypoint_index': None, 'landing_yaw_mutable': None}
    return {'available': True, 'reason': 'route_tracking', 'waypoint_index': min(int(flight.along), len(flight.points) - 1), 'landing_yaw_mutable': flight.asked < 9}


def waypoint_start_s(flight, waypoint):
    flight.notes.append(('waypoint_start_s', waypoint))
    return flight.starts.get(waypoint) if flight.script['starts'] else None


class MadeLibrary:
    """The model of one aircraft, whose flights all follow the same script."""
    def __init__(self, script, notes, weather=False):
        self.script, self.notes = script, notes
        if script['capable'] is not None:
            self.arrival_reassignment_capable = script['capable']
        if weather:
            self.create_weather_v1 = object()
        self.kind = type('Flight', (MadeFlight,), {name: globals()[name] for name in ABILITIES if name not in script['lacks']})

    def create(self, points, yaw, landing_yaw, tuning=None, **more):
        notes = [('create', points, yaw, landing_yaw, tuning, more)]
        self.notes.append(notes)
        if not points:
            raise ValueError('경유점이 없습니다')
        return self.kind(self, points, notes)


class MadeLibraries:
    def __init__(self, script, notes):
        self.script, self.notes, self.opened = script, notes, {}
        self.tunable = True

    def for_model(self, identifier):
        if identifier == 'nobody':
            raise ValueError('flight_model: nobody')
        if identifier == self.script.get('missing'):
            raise RuntimeError(f'{identifier} 비행 엔진이 없습니다')
        if identifier not in self.opened:
            self.opened[identifier] = MadeLibrary(self.script, self.notes, True)
        return self.opened[identifier]


# ---------------------------------------------------------------- both sides
COMPILED = {}


def compiled(name):
    from pathlib import Path
    from communication.python.native_pilot import NativePilotLibrary
    from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
    if name not in COMPILED:
        COMPILED[name] = (VehiclePilotLibraries(Path.cwd()) if name == 'compiled' else
                          NativePilotLibrary(Path.cwd() / BUILT / 'aerodt_uam_pilot_conventional1600.dll'))
    return COMPILED[name]


def kept(pilots, library):
    """Whether the pilots still fly the library they were given. The old program had other ones for the weather."""
    return hasattr(library, 'for_weather') or pilots.library is library


def library_of(case, notes, weather=False):
    if case['library'] == 'object':
        return object()
    if case['library'] == 'made':
        return MadeLibraries(case['script'], notes)
    if case['library'] == 'one made':
        return MadeLibrary(case['script'], notes, weather)
    if case['library'] == 'nothing built':
        from pathlib import Path
        from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
        return VehiclePilotLibraries(Path.cwd() / 'data/no_such_folder')
    return compiled(case['library'])


def route_of(given):
    from engine.simulation.scenario_engine import Phase, Route
    return Route('route', [Phase(stage, stage, list(points), duration, speed) for stage, points, duration, speed in given['phases']], {}, {}, given['model'])


def told(error):
    """What a caller gets to know. The words of a TypeError and of an IndexError are the interpreter's own."""
    return type(error).__name__, '' if isinstance(error, (TypeError, IndexError)) else str(error)


def as_dict(answer):
    """What a pilot knows after a step: a dict, or a record of C++ with the same names."""
    if isinstance(answer, Mapping) and not isinstance(answer, dict):
        return {name: as_dict(value) for name, value in answer.items()}
    return answer


def answered(call, *given, **named):
    try:
        return as_dict(call(*given, **named))
    except Exception as error:  # noqa: BLE001 - an error is an answer too
        return told(error)


def looked(pilot):
    return dict(origin=tuple(pilot.origin), indices=list(pilot.indices), waypoints=pilot.waypoints, prediction_points=pilot.prediction_points,
                prediction_policy=dict(pilot.prediction_policy), timeout=pilot.timeout, floor=pilot.floor, hold_s=pilot.hold_s, last_index=pilot.last_index,
                phase_started=pilot.phase_started, flight_model=pilot.flight_model, ned=pilot.ned((37.51, 127.02, 55.)))


def replaced(pilot, route):
    """Changed on purpose (repair 6 of 25 December): the reference kept the speed limit of a way it refused. It is put back here."""
    limit, taken = pilot.prediction_policy['max_speed_mps'], False
    try:
        taken = pilot.replace_arrival(route)
        return taken
    finally:
        if not taken:
            pilot.prediction_policy['max_speed_mps'] = limit


def flown(case, notes):
    from communication.python import native_pilot
    from solutions.aam.integrated_operations.mission.scenario_pilots import FlightPilot
    routes = [route_of(route) for route in case['routes']]
    more = {} if case['weather'] is None else {'flight_weather': case['weather']}
    pilot = answered(lambda: FlightPilot(library_of(case, notes, bool(more)), routes[0], case['heading'], case['rules'],
                                         native_pilot.tuning_array(case['rules']), **more))
    if isinstance(pilot, tuple):
        return pilot
    results = [looked(pilot)]
    try:
        for name, *given in case['steps']:
            if name == 'advance':
                results.append(answered(pilot.advance, *given))
                if isinstance(results[-1], dict) and results[-1]['done']:
                    break
            elif name == 'replace':
                results.append((answered(replaced, pilot, routes[given[0]]), looked(pilot)))
            elif name == 'look':
                results.append(looked(pilot))
            elif name == 'traffic':
                results.append(answered(pilot.native.traffic, *given))
            else:
                results.append(answered(pilot.close))
    finally:
        pilot.close()
    return results


def seated(case, notes):
    from solutions.aam.integrated_operations.mission import scenario_pilots
    if case['seat'] == 'sensor':
        from server.physical_uam.fleet_pilots import SensorScenarioPilots as Seat
    else:
        Seat = scenario_pilots.ScenarioPilots
    library = library_of(case, notes)
    pilots = Seat(library, workers=case['workers'], policy=case['rules'], fast_workers=case['fast'])
    routes = [route_of(route) for route in case['routes']]
    results = [(pilots.mode, pilots.policy, pilots.tuning, pilots.tunable, pilots.fast_workers, pilots.library is library, pilots.flight_weather)]

    def step(name, *given):
        if name == 'start':
            return pilots.start(given[0], routes[given[1]], given[2])
        if name == 'submit_many':
            answers = pilots.submit_many(given[0])
            return [(answered(answer.result), answer.done(), answered(answer.result) == answered(answer.result)) for answer in answers]
        if name == 'submit':
            return pilots.submit(*given).result()
        if name == 'advance' and given[2] is None:
            return pilots.advance(given[0], given[1])
        if name == 'replace_arrival':
            pilot = pilots.flights.get(given[0])
            return pilots.replace_arrival(given[0], routes[given[1]]) if pilot is None else replaced(pilot, routes[given[1]])
        if name == 'flights':
            return ([(identifier, looked(pilot)) for identifier, pilot in pilots.flights.items()], len(pilots.flights), bool(pilots.flights),
                    pilots.flights.get('nobody') is None, 'A1' in pilots.flights)
        if name == 'drain':  # in the order the threads were done with them
            return sorted(pilots.drain().items()) if case['seat'] == 'sensor' else None
        if name == 'capture':
            pilots.capture = given[0]
            return None
        if name == 'set_departure_weather':
            pilots.set_departure_weather(*given)
            return pilots.flight_weather, kept(pilots, library)
        if name == 'rule':
            pilots.policy[given[0]] = given[1]
            return None
        if name == 'estimate_many':
            progress = []
            watched = [lambda done, total: progress.append((done, total))] if given[-1] else []
            asked = [(routes[at], heading) for at, heading in given[0]]
            if isinstance(library, MadeLibraries) and {'nobody', library.script.get('missing')} <= {route.flight_model for route, _ in asked}:
                asked = [row for row in asked if row[0].flight_model != 'nobody']  # which of two is named is chance (a set)
            return pilots.estimate_many(asked, *watched), progress, pilots.estimate_many([]) == []
        if name == 'remaining_route_estimate':
            return pilots.remaining_route_estimate(routes[given[0]], policy=given[1], **given[2])
        if name.endswith('_estimate') or '_to_entry' in name:
            return getattr(pilots, name)(routes[given[0]], given[1])
        return getattr(pilots, name)(*given)

    try:
        for name, *given in case['steps']:
            results.append(answered(step, name, *given))
        results.append(answered(step, 'flights'))
        if case['seat'] == 'sensor':
            results.append(sorted(pilots.drain().items()))
    finally:
        pilots.close()
    results.append(len(pilots.flights))
    return results


def decided(case):
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    pilots = ScenarioPilots(object(), policy=case['rules'])
    if case['kind'] == 'ask':
        return [answered(pilots.arrival_request_decision, **asked) for asked in case['asked']]
    if case['kind'] == 'departure':
        built = {}  # one route for all who name it, as in the engine
        others = [{name: built.setdefault(id(value), None) or built.__setitem__(id(value), route_of(value)) or built[id(value)]
                   if name in ('outbound', 'departure_route', 'route') and value else value for name, value in row.items()} for row in case['others']]
        def told(policy):
            return pilots.departure_traffic(case['start'], case['climb_end'], others, policy)

        if 'edge' not in case:
            return told(pilots.policy)
        name, low, high = case['edge']
        return told(pilots.policy), turning_point(lambda value: told({**pilots.policy, name: value}), low, high)
    if case['kind'] == 'separation':
        own = case['rows'][0]
        return (list(pilots.separation_candidates(own, case['rows'], pilots.policy)), pilots.separation_clear(own, case['target'], case['rows'], pilots.policy))
    return [pilots.traffic_commands(rows, pilots.policy, case['now_s'] + at) for at, rows in enumerate(case['rows'])]


def weathered(case):
    from pathlib import Path
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    library = library_of(case, [])
    pilots = ScenarioPilots(library)
    answer = answered(pilots.set_departure_weather, case['sample'], case['assets'])
    if answer:
        answer = answer[0], answer[1].replace(str(Path.cwd()), '')
    return answer, pilots.flight_weather, kept(pilots, library), type(pilots.library).__name__


def crews(case):
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    results = []
    for given in case['given']:
        pilots = ScenarioPilots(object(), **given)
        results.append((pilots.workers, pilots.fast_workers, pilots.placement, pilots.policy, pilots.tunable, len(pilots.flights)))
        pilots.close()
    return results


def heavy_models(scenario_pilots):
    """The aircraft whose steps cost several times as much as those of the others."""
    from types import SimpleNamespace
    from models import vehicle_flight_models
    if hasattr(scenario_pilots, '_native_variant'):
        return [model for model in (*MODELS, None, '', 'nobody') if scenario_pilots._native_variant(SimpleNamespace(flight_model=model)) in scenario_pilots.HEAVY_VARIANTS]
    return [model for model in (*MODELS, None, '', 'nobody') if scenario_pilots._native.is_heavy(vehicle_flight_models.catalog(), model)]


def operating_day(case):
    from communication.python import processor_classes
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    installed = processor_classes.performance_sets
    processor_classes.performance_sets = lambda: case['performance']
    try:
        pilots = ScenarioPilots.for_operating_day(object(), case['budget'], case['rules'])
    finally:
        processor_classes.performance_sets = installed
    return pilots.workers, pilots.fast_workers, pilots.placement, pilots.policy, pilots.tuning, dict(pilots.flights)


def run(case):
    if case['kind'] == 'names':
        from solutions.aam.integrated_operations.mission import scenario_pilots
        return scenario_pilots.HEAVY_VARIANTS, scenario_pilots.ScenarioPilots.mode, heavy_models(scenario_pilots)
    if case['kind'] == 'crew':
        return crews(case)
    if case['kind'] == 'weather':
        return weathered(case)
    if case['kind'] == 'operating_day':
        return operating_day(case)
    if case['kind'] in ('flight', 'seat'):
        notes = []  # of every made flight, in the order they began
        results = (flown if case['kind'] == 'flight' else seated)(case, notes)
        return results, notes
    return decided(case)
