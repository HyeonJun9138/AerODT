"""Aircraft flown by a script instead of the model: it asks what the advisory offers, waits for the answer and follows its own route.

The script is slower than the plan and waits where a person would. Message numbers and the clock of the heartbeat are fixed here,
because the program takes them from chance and from the wall clock.
"""
import itertools
import math
from types import SimpleNamespace

SCHEDULE = 'real'
PHYSICAL = True   # without pilots nobody refreshes the arrival order, and a hand-flown arrival waits for ever
MINUTES = 55   # two crews go on with their second flight after 45 min
LOOKS_BACK = True  # compares too what somebody kept of a hold, a seat, an instruction or a permit since the last block
FLEET, START_S, CREWS, WITHIN_S, PACE = 24, 60., 3, 1200., .9
FAR_APART = (300., 1500., 300.)  # from, until, seconds between two landings on one pad: somebody has to wait in a bay
crews, before = {}, [None]


def given(arguments):
    """The aircraft that leave first, so that the day is quick: a script needs the whole flight, not the whole fleet."""
    schedule = arguments['schedule']
    first = sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:FLEET]
    names = {row['aircraft_id'] for row in first}
    arguments['schedule'] = dict(schedule, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names],
                                 flights=[row for row in schedule['flights'] if row['aircraft_id'] in names])
    return arguments


def quiet(engine):
    from engine.simulation import manual_procedure, manual_takeover
    numbers = itertools.count(1)
    manual_takeover.new_message_id = manual_procedure.new_message_id = lambda kind: f'{kind}-{next(numbers)}'
    manual_procedure.time = SimpleNamespace(monotonic=lambda: engine.time_s)


def toward(here, there, step):
    """A straight line at 15 m/s: the next place, and whether it is the end."""
    north, east = (there[0]-here[0])*111320, (there[1]-here[1])*111320*math.cos(math.radians(here[0]))
    part = min(1., 15.*step/max(1e-6, math.hypot(north, east, there[2]-here[2])))
    return tuple(a+(b-a)*part for a, b in zip(here[:3], there[:3])), part >= 1.


def fly(engine, aircraft, crew, step):
    """Where the script puts the aircraft now: (latitude, longitude, altitude, heading, airborne)."""
    here = (aircraft.latitude, aircraft.longitude, aircraft.altitude, aircraft.heading)
    ext, route = aircraft.external, aircraft.route
    if not ext['departed'] or ext.get('completed') or route is None:
        crew.update(index=0, elapsed=0.)
        return (*here, False)
    phase = route.phases[crew['index']]
    if phase.stage == 'gate_in' and not (aircraft.clearance and aircraft.clearance.stand and 'report_landed' in ext.get('reports', {})):
        return (*here, False)
    asked = aircraft.clearance is not None
    bay = aircraft.hold.get('fix') if aircraft.hold and phase.stage == 'descent' and 'approach_cleared_s' not in ext else None
    if bay:  # to the place the service gave
        crew['away'] = True
        return (*toward(here, bay, step)[0], here[3], True)
    if crew.get('away'):  # and back to where the descent was left
        place, there = toward(here, phase.at(crew['elapsed']), step)
        crew['away'] = not there
        return (*place, here[3], True)
    if phase.stage == 'descent' and asked and 'approach_cleared_s' not in ext:
        return (*here, True)  # asked, not cleared, no bay: stay
    crew['elapsed'] += step*PACE
    if crew['elapsed'] >= phase.duration_s:
        following = route.phases[crew['index']+1].stage if crew['index']+1 < len(route.phases) else None
        gate = {'takeoff': 'takeoff_cleared_s', 'descent': 'approach_cleared_s'}.get(following)
        if following == 'descent' and not asked or following == 'landing':
            gate = None  # too far out to ask: go on, the request becomes possible on the way down
        if following and (gate is None or ext.get(gate) is not None):
            crew.update(index=crew['index']+1, elapsed=0.)
            phase = route.phases[crew['index']]
        else:
            crew['elapsed'] = phase.duration_s
    if phase.stage == 'landing' and ext.get('landing_cleared_s') is None:
        crew['elapsed'] = min(crew['elapsed'], .5*phase.duration_s)  # half way down the last column, not further without the permit
    latitude, longitude, altitude, heading = phase.at(crew['elapsed'])
    airborne = phase.stage not in ('gate_out', 'gate_in') and not (phase.stage == 'landing' and crew['elapsed'] >= phase.duration_s)
    return latitude, longitude, altitude, here[3] if heading is None else heading, airborne


def company(engine, row):
    """How many others land at the same vertiport shortly before this flight."""
    own = engine.flights[row['flight_id']]
    return sum(1 for flight in engine.flights.values() if flight['destination'] == own['destination'] and flight is not own
               and 0. <= own['touchdown_s']-flight['touchdown_s'] <= 900.)


def act(engine, now, note):
    from engine.simulation import manual_takeover
    if before[0] is None:
        quiet(engine)
    step, before[0] = 0. if before[0] is None else now-before[0], now
    begin, end, apart = FAR_APART
    wanted_s = apart if begin <= now-engine.opens_s < end else 90.
    if engine.psu.tuning.landing_separation_s != wanted_s:
        engine.psu.tuning.landing_separation_s = wanted_s
        note('landing separation', wanted_s)
    if now-engine.opens_s >= START_S and len(crews) < CREWS:
        for row in sorted(manual_takeover.candidates(engine, within_s=WITHIN_S), key=lambda row: (-company(engine, row), row['off_block_s'])):
            if len(crews) < CREWS and row['aircraft_id'] not in crews:
                crews[row['aircraft_id']] = dict(index=0, elapsed=0., asked_s=now, looked_s=now)
                note('taken', manual_takeover.hand_over(engine, row['aircraft_id']))
    for name, crew in crews.items():
        aircraft = engine.aircraft[name]
        if not aircraft.external:
            continue
        old = (aircraft.latitude, aircraft.longitude, aircraft.altitude)
        latitude, longitude, altitude, heading, airborne = fly(engine, aircraft, crew, step)
        north = (latitude-old[0])*111320/max(step, 1e-6)
        east = (longitude-old[1])*111320*math.cos(math.radians(latitude))/max(step, 1e-6)
        down = (old[2]-altitude)/max(step, 1e-6)
        manual_takeover.place(engine, name, latitude=latitude, longitude=longitude, altitude=altitude, heading=heading, step=step or None,
                              airborne=airborne, speed_mps=math.hypot(north, east) if step else 0.,
                              telemetry={'velocity_ned_mps': (north, east, down), 'tilt_deg': 90. if not airborne or abs(down) > 1. else 0.} if step else None)
        if now-crew['looked_s'] < 1.:
            continue
        crew['looked_s'] = now
        found = manual_takeover.check(engine, name)
        advice = manual_takeover.advisory(engine, name)
        note(name, found, advice)
        wanted = (advice['procedure'] or {}).get('next', {})
        if wanted.get('enabled') and wanted.get('kind') and now-crew['asked_s'] >= 3.:
            crew['asked_s'] = now
            note(name, wanted['kind'], manual_takeover.request(engine, name, wanted['kind'], eta_s=300. if wanted['kind'] == 'arrival' else None))
        if advice['completed'] and advice['next_flight'] and advice['next_flight']['ready']:
            try:
                note(name, 'goes on', manual_takeover.continue_flight(engine, name, battery_pct=95.))
                crew.update(index=0, elapsed=0.)
            except ValueError as problem:
                note(name, str(problem), manual_takeover.release(engine, name))
