"""The example day with one aircraft flown by hand, by a pilot who does what the service tells it and nothing before.

This is what reaches manual_takeover, manual_procedure and the hand-flown seat (`aircraft.external`): hand-over, requests that
wait, taxi to the pad, take-off, the way to the waiting bay, approach, landing, the way to the gate and the next flight.
Message identifiers and the clock on the wall are replaced, so that two programs can be compared.
"""
import itertools
import math

MINUTES = 30
LOOKS_BACK = True  # compares too what somebody kept of a hold, a seat, an instruction or a permit since the last block
POLICY = {'psu': {'predictive_arrivals': False}}  # without flight models nobody predicts an arrival, and a hand-flown one would wait for ever
LEAVES_AFTER_S = 60.  # the first flight that is due at least so long after the day opens
GROUND_MPS, LIFT_MPS, SINK_MPS = 4., 4., 2.
METRES = 111320.
PATIENCE_S = 10.  # before it asks for the same thing again

pilot = None


def given(arguments):
    from engine.contracts import pilot_psu
    from engine.simulation import manual_procedure, manual_takeover
    numbers = itertools.count(1)
    identifier = lambda prefix: f'{prefix}-{next(numbers):06d}'  # noqa: E731
    for module in (pilot_psu, manual_procedure, manual_takeover):
        if hasattr(module, 'new_message_id'):
            module.new_message_id = identifier

    class Wall:
        monotonic = staticmethod(lambda: pilot.now if pilot else 0.)
    manual_procedure.time = Wall
    return arguments


class Hand:
    def __init__(self, engine, aircraft_id=None):
        self.engine, self.now, self.last = engine, engine.time_s, engine.time_s
        due = sorted((row['off_block_s'], row['flight_id'], row['aircraft_id']) for row in engine.flights.values()
                     if row['off_block_s'] >= engine.time_s+LEAVES_AFTER_S)
        self.name = aircraft_id or next(name for _, _, name in due if len(engine.aircraft[name].flights) > 1)
        self.path, self.stage, self.asked = [], None, {}

    def fly(self, now, note):
        from engine.simulation import manual_takeover as manual
        engine, step = self.engine, now-self.last
        self.now = self.last = now
        aircraft = engine.aircraft[self.name]
        if not aircraft.external:
            note('hand over', manual.hand_over(engine, self.name))
        self.move(manual, aircraft, step)
        advice = manual.advisory(engine, self.name)
        note('advice', advice)
        ask = ((advice or {}).get('procedure') or {}).get('next') or {}
        if ask.get('enabled') and ask.get('kind'):
            self.request(manual, ask['kind'], note)
        elif aircraft.airborne and aircraft.clearance is not None and aircraft.clearance.holding and aircraft.hold is None:
            self.request(manual, 'hold', note)
        note('check', manual.check(engine, self.name))
        if aircraft.external.get('completed') and aircraft.phase == 'parked':
            note('next', manual.next_flight(engine, aircraft))
            if manual.next_flight(engine, aircraft) and aircraft.ready_s <= now:
                note('continue', manual.continue_flight(engine, self.name, battery_pct=98.))
                self.path, self.stage = [], None

    def request(self, manual, kind, note):
        if self.now-self.asked.get(kind, -math.inf) < PATIENCE_S:
            return
        self.asked[kind] = self.now
        try:
            note(kind, manual.request(self.engine, self.name, kind))
        except ValueError as error:
            note(kind, str(error))

    def move(self, manual, aircraft, step):
        """Follow the published route as far as the last permission goes."""
        airborne, speed = aircraft.airborne, 0.
        place = (aircraft.latitude, aircraft.longitude, aircraft.altitude)
        goals = self.goals(aircraft)
        left = max(0., step)
        while goals and left > 0:
            goal, mps, up = goals[0]
            flat = math.hypot((goal[0]-place[0])*METRES, (goal[1]-place[1])*METRES*math.cos(math.radians(place[0])))
            away = math.hypot(flat, goal[2]-place[2])
            if away <= mps*left:
                place, left, airborne = goal, left-away/mps, up
                goals.pop(0)
            else:
                share = mps*left/away
                place = tuple(a+(b-a)*share for a, b in zip(place, goal))
                left, speed, airborne = 0., mps, True if up else airborne
        manual.place(self.engine, self.name, latitude=place[0], longitude=place[1], altitude=place[2], heading=0., step=step,
                     airborne=airborne, speed_mps=speed,
                     telemetry={'pitch_deg': 1., 'roll_deg': 0., 'velocity_ned_mps': (0., speed, 0.), 'control_surface_deg': (0., 0., 0., 0.)})

    def goals(self, aircraft):
        """Where the last permission lets it go: [(place, speed, in the air there)]."""
        seat, route = aircraft.external, aircraft.route
        if route is None or not seat.get('departed') or seat.get('completed'):
            return []
        reports = seat.get('reports', {})
        if 'report_landed' in reports:
            stage = 'in' if aircraft.clearance is not None and aircraft.clearance.stand else None
        elif seat.get('landing_cleared_s') is not None:
            stage = 'landing'
        elif seat.get('approach_cleared_s') is not None:
            stage = 'approach'
        elif aircraft.hold and aircraft.hold.get('fix'):
            stage = ('bay', tuple(aircraft.hold['fix']))
        elif 'report_airborne' in reports:
            stage = 'way'
        elif seat.get('takeoff_cleared_s') is not None:
            stage = 'lift'
        else:
            stage = 'out'
        if stage != self.stage:
            self.stage, self.path = stage, self.way(route, stage)
        return self.path

    @staticmethod
    def way(route, stage):
        def of(*names, mps=None, up=True):
            return [(tuple(point), mps or max(5., phase.speed_mps), up) for phase in route.phases if phase.stage in names for point in phase.points]
        if stage == 'out':
            return of('gate_out', 'taxi_out', mps=GROUND_MPS, up=False)
        if stage == 'lift':
            return of('takeoff', mps=LIFT_MPS)
        if stage == 'way':
            return of('climb', 'cruise')
        if stage == 'approach':
            return of('descent')
        if stage == 'landing':
            down = of('landing', mps=SINK_MPS)
            return [*down[:-1], (down[-1][0], SINK_MPS, False)]
        if stage == 'in':
            return of('gate_in', 'taxi_in', mps=GROUND_MPS, up=False)
        return [(stage[1], 20., True)] if stage else []


def act(engine, now, note):
    global pilot
    if pilot is None or pilot.engine is not engine:
        pilot = Hand(engine)
    pilot.fly(now, note)
