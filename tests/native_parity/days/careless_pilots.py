"""The example day with four aircraft flown by hand, by pilots who also do what nobody asked them for.

They follow the advice as the pilot of by_hand.py does, and in between they send any message at any time (also twice, out of order or
with a number that is none), fall silent, report broken measurements and heights of other decks, lift off without a permission,
turn up over the pad while they are held, give up a hold, hand the aircraft back in the air and ask everything there is to ask.
The second one is careful enough to get as far as the last approach; what is seldom in the way of an arrival is put there for the
length of one question. The fourth stays at its stand and meets what happens there
seldom: a day that refuses him in every way there is (odd_moments).
What they do is drawn anew at every moment from the time alone, so that both programs meet the same pilots, also in a closer look.
"""
import contextlib
import importlib.util
import itertools
import math
from pathlib import Path
import random

MINUTES = 60
LOOKS_BACK = True
POLICY = {'psu': {'predictive_arrivals': False, 'assign_gate_after_touchdown': False, 'approach_capacity': 1}}
CREWS = 3
KINDS = ('departure', 'arrival', 'hold', 'takeoff', 'approach', 'landing', 'report_airborne', 'report_landed', 'report_gate', 'coffee')
SEQUENCES = (None, None, None, None, 1, 2, 5, 40, 0, -1, True, '3', 2.)
BROKEN = (math.nan, math.inf, None, True, '3', [1.])
REFUSALS = {  # what the day says for the length of one question
    '_queue_return_clear': lambda *_: False, '_commit_final_arrival': lambda *_: False, '_gate_path_blockers': lambda *_: ['UAM7', 'UAM8'],
    '_departure_blockers': lambda *_: [{'flight_id': 'FPL7'}, {'flight_id': 'FPL8'}]}
KEEPS_LANDINGS_APART_S = 240.  # somebody has to wait in the air


def careful():
    spec = importlib.util.spec_from_file_location('day_by_hand', Path(__file__).with_name('by_hand.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


Hand = careful().Hand
wall = {'now': 0.}


def given(arguments):
    from engine.contracts import pilot_psu
    from engine.simulation import manual_procedure, manual_takeover
    numbers = itertools.count(1)
    identifier = lambda prefix: f'{prefix}-{next(numbers):06d}'  # noqa: E731
    for module in (pilot_psu, manual_procedure, manual_takeover):
        module.new_message_id = identifier

    class Wall:
        monotonic = staticmethod(lambda: wall['now'])
    manual_procedure.time = Wall
    return arguments


class Careless(Hand):
    def __init__(self, engine, name, seed):
        super().__init__(engine, name)
        self.dice, self.seed, self.met = random.Random(), seed, set()
        self.silent_until, self.lifted_until, self.lost_until, self.gone, self.flooded = 0., 0., 0., False, False
        self.sent = [f'm{seed}-{index}' for index in range(4)]

    def often(self, share):
        return self.dice.random() < share

    @property
    def calm(self):
        return self.seed == 2

    def tried(self, note, what, function, *given, **named):
        try:
            note(self.name, what, function(*given, **named))
        except ValueError as error:
            note(self.name, what, str(error))

    def fly(self, now, note):
        from engine.simulation import manual_procedure, manual_takeover as manual
        engine = self.engine
        aircraft = engine.aircraft[self.name]
        if self.gone:
            return
        self.dice = random.Random(f'{self.seed} {now:.3f}')
        if not aircraft.external:
            for name in ('nobody', self.name, self.name):
                self.tried(note, 'hand over', manual.hand_over, engine, name)
        if self.calm:
            self.obstacles(manual, manual_procedure, aircraft, note)
        else:
            self.turns_back(manual, aircraft, note)
        super().fly(now, lambda *told: note(self.name, *told))
        permit = aircraft.clearance
        # a stray request to hold, or a refusal while he sinks, would send the calm one back to the start of his approach
        landing = self.calm and aircraft.airborne and permit is not None and permit.approach_started_s is not None
        if not landing and self.often(.01 if self.calm else .04):
            self.message(manual, note)
        if self.seed == 1 and 100. <= now-engine.opens_s and not self.flooded:
            self.flooded = True  # more numbers than the program remembers
            for index in range(70):
                self.tried(note, index, manual.request, engine, self.name, 'report_gate', message_id=f'flood-{index}')
            self.tried(note, 'forgotten', manual.request, engine, self.name, 'report_landed', message_id='flood-0')
        if self.often(.02):
            self.questions(manual, manual_procedure, aircraft, note)
        if not landing and aircraft.route is not None and self.often(.01 if self.calm else .03):
            self.refused(manual, aircraft, note)
        if aircraft.external.get('completed') and self.often(.1):
            for battery_pct in (None, True, math.nan, 20):
                self.tried(note, 'goes on', manual.continue_flight, engine, self.name, battery_pct=battery_pct)
        if self.seed == 3 and aircraft.airborne and 'report_airborne' in aircraft.external.get('reports', {}) and self.often(.004):
            note(self.name, 'left', manual.release(engine, self.name), manual.release(engine, self.name))
            self.gone = True

    def request(self, manual, kind, note):
        if self.may(kind):
            super().request(manual, kind, note)

    def may(self, kind):
        """Whoever reports a take-off without having got a route stops both programs with an AttributeError at the next advice."""
        return kind != 'report_airborne' or self.engine.aircraft[self.name].route is not None

    def message(self, manual, note):
        kind, dice = self.dice.choice(KINDS), self.dice
        if not self.may(kind):
            return
        detail = {name: value for name, value in (
            ('message_id', dice.choice((None, '', f'{self.name}-{dice.randrange(10**6)}', dice.choice(self.sent)))),
            ('sequence', dice.choice(SEQUENCES)), ('eta_s', dice.choice((None, None, 90., 400, -30., math.inf))),
            ('reference_message_id', dice.choice((None, 'psu-000004'))), ('reason', dice.choice((None, '', '강풍')))) if self.often(.6)}
        for _ in range(self.dice.choice((1, 1, 2))):
            self.tried(note, kind, manual.request, self.engine, self.name, kind, **detail)

    def refused(self, manual, aircraft, note):
        """The question of the moment, while something is in the way."""
        kind = 'takeoff' if not aircraft.airborne else 'approach' if aircraft.external.get('approach_cleared_s') is None else 'landing'
        name = self.dice.choice([*REFUSALS])
        with answering(self.engine, name, REFUSALS[name]):
            note(self.name, name, manual.advisory(self.engine, self.name))
            self.tried(note, name, manual.request, self.engine, self.name, kind)
        told = aircraft.instruction
        aircraft.instruction = {'action': self.dice.choice(('yield', 'wait_clear', 'ground_wait')), **({'reason': '앞 기체'} if self.often(.5) else {})}
        note(self.name, dict(aircraft.instruction), manual.advisory(self.engine, self.name))
        aircraft.instruction = told

    def first(self, what, now):
        """Whether it is so far for the first time."""
        if not now or what in self.met:
            return False
        self.met.add(what)
        return True

    def turns_back(self, manual, aircraft, note):
        """On the approach with the pad already his: asking for the hold gives both back."""
        permit = aircraft.clearance
        if aircraft.airborne and permit is not None and self.first('turns back', permit.approach_started_s is not None):
            self.engine._active_pads[permit.vertiport, permit.fato] = aircraft.flight['flight_id']
            self.tried(note, 'turns back', manual.request, self.engine, self.name, 'hold')
            note(self.name, [*self.engine._active_pads.items()], permit.approach_started_s)

    def obstacles(self, manual, procedure, aircraft, note):
        engine, seat, permit, flight = self.engine, aircraft.external, aircraft.clearance, aircraft.flight
        reports = seat.get('reports', {})

        def ask(kind):
            self.tried(note, 'obstacle', manual.request, engine, self.name, kind)

        def look():
            self.tried(note, 'obstacle', manual.advisory, engine, self.name)
        blocked = answering(engine, '_departure_blockers', REFUSALS['_departure_blockers'])
        cleared = seat.get('takeoff_cleared_s') is not None
        if flight and not aircraft.airborne and not reports and self.first(('pad', cleared), not procedure.departure_stop_reason(engine, aircraft, flight)):
            with blocked:
                look() if cleared else ask('takeoff')
        if aircraft.airborne and permit is not None and permit.released_s is None:
            port, pad = permit.vertiport, (permit.vertiport, permit.fato)
            if self.first('before the approach', permit.approach_started_s is None):
                ask('landing')
                with having(aircraft, route=None):
                    ask('approach')
            near = permit.approach_started_s is not None and permit.final_authorized_s is None and seat.get('landing_cleared_s') is None \
                and engine._compute_remaining_native(aircraft, include_queue=False) <= engine.policy['psu']['final_guard_s']
            if self.first('before the landing', near):
                with having(aircraft, instruction={'action': 'yield'}):
                    ask('landing')
                engine._terminal.acquire(dict(flight, flight_id='FPL9'), aircraft.route, 'arrival')
                ask('landing')
                look()
                engine._terminal.release('FPL9', 'arrival')
                for taken in [one.stand for one in engine.aircraft.values() if one.vertiport == port and one.phase == 'parked' and one.stand][:1]:
                    with having(permit, stand=taken):
                        ask('landing')
                for owner in ('nobody', *[*engine.flights][:1], next(name for name, row in engine.flights.items() if row['origin'] == port)):
                    engine._active_pads[pad] = owner
                    ask('landing')
                    engine._active_pads.pop(pad)
                others = [one for one in engine.psu._clearances.values() if one is not permit and one.kind == 'arrival' and one.vertiport == port
                          and one.fato == permit.fato and one.released_s is None]
                for other in others[:1]:
                    with having(other, approach_started_s=permit.approach_started_s):
                        ask('landing')
        if permit is not None and self.first('at the gate', 'report_landed' in reports and not seat.get('completed')):
            with having(aircraft, phase='manual'):
                ask('report_gate')
            for later in (False, True):
                with having(permit, stand=None, deferred_stand=later):
                    look()
        if self.first('arrived', seat.get('completed')):
            ask('departure')
            carry_on = lambda **named: self.tried(note, 'goes on', manual.continue_flight, engine, self.name, **named)  # noqa: E731
            for battery_pct in (None, True, math.nan, '98', 20):
                carry_on(battery_pct=battery_pct)
            for changed in (dict(next_flight=len(aircraft.flights)), dict(phase='gate_in'), dict(phase='manual'), dict(vertiport=flight['origin'] if flight else 'VP0')):
                with having(aircraft, **changed):
                    carry_on(battery_pct=98.)
                    note(self.name, manual.next_flight(engine, aircraft))

    def questions(self, manual, procedure, aircraft, note):
        engine, dice, now = self.engine, self.dice, self.now
        some = dice.choice(list(engine.aircraft.values()))
        ports = [*{row['origin']: None for row in engine.flights.values()}]
        note(manual.candidates(engine, asset_id=dice.choice((None, '', some.asset_id, 'other')), vertiport=dice.choice((None, some.vertiport)),
                               seats=dice.choice((None, 0, some.seats, 3)), within_s=dice.choice((600., 2700, 9000.)), now=dice.choice((None, now+300))))
        note(manual.models(engine, vertiport=dice.choice((None, some.vertiport)), within_s=dice.choice((2700., 9000.))))
        note(self.name, manual.assignment(engine, self.name), manual.assignment(engine, some.aircraft_id), manual.assignment(engine, 'nobody'))
        for port in ports:
            for to, fato in ((None, None), *((row['destination'], row.get('arrival_fato')) for row in (aircraft.flight,) if row)):
                note(port, manual.initial_departure_owner(engine, port, now, destination=to, arrival_fato=fato))
        for other in ('nobody', some.aircraft_id):
            note(manual.advisory(engine, other), manual.check(engine, other), manual.release(engine, 'nobody'))
            self.tried(note, 'not his', manual.request, engine, other if not some.external else 'nobody', 'hold')
        self.tried(note, 'departure', manual.request_departure, engine, self.name)
        note(self.name, 'fresh', procedure.fresh(aircraft))
        flight = manual._flight_of(engine, aircraft)
        if flight:
            note(procedure.pad_point(engine, flight, 'departure'), procedure.pad_point(engine, flight, 'arrival'),
                 procedure.departure_stop_reason(engine, aircraft, flight), procedure.earliest_departure(engine, aircraft, flight))
        note(self.name, manual.next_flight(engine, aircraft, now=now+60.))

    def move(self, manual, aircraft, step):
        now = self.now
        if now < self.silent_until:
            return
        if self.often(.004):
            self.silent_until = now+self.dice.uniform(1., 8.)
        before = manual.place

        def place(engine, name, **pose):
            seat, dice = aircraft.external, self.dice
            pose['telemetry'] = self.measured(pose['telemetry'])
            if self.often(.7):
                pose['contact_heights'] = self.heights()
            if self.often(.02):
                before(engine, name, **{**pose, dice.choice(('latitude', 'longitude', 'altitude')): dice.choice((None, math.nan))})
                before(engine, 'nobody', **pose)
            if self.often(.05):
                pose.pop(dice.choice(('heading', 'step', 'speed_mps', 'airborne')))
            early = 0. if self.calm else .02 if seat.get('departed') and seat.get('takeoff_cleared_s') is None else .002
            if self.lifted_until < now and self.often(early) and not aircraft.airborne and not seat.get('completed'):
                self.lifted_until = now+dice.uniform(.5, 3.)
            if now < self.lifted_until:  # up without a permission, and down again
                pose.update(altitude=pose['altitude']+.5, airborne=True, speed_mps=math.nan)
            permit = aircraft.clearance
            if self.lost_until < now and permit is not None and permit.holding and aircraft.airborne and self.often(.002 if self.calm else .01):
                self.lost_until = now+1.
            if now < self.lost_until and aircraft.flight:  # over the pad it was told to wait for
                from engine.simulation.manual_procedure import pad_point
                there = pad_point(engine, aircraft.flight, 'arrival')
                pose.update(latitude=there[0]+2e-5, longitude=there[1], altitude=there[2]+dice.choice((12., 29., 45.)), airborne=True)
            before(engine, name, **pose)
        manual.place = place
        try:
            super().move(manual, aircraft, step)
        finally:
            manual.place = before

    def measured(self, telemetry):
        dice = self.dice
        if self.often(.1):
            return dice.choice((None, {}))
        if self.often(.3):
            for name in dice.sample(('pitch_deg', 'roll_deg', 'tilt_deg', 'rotor_radps', 'control_surface_deg', 'velocity_ned_mps'), 2):
                telemetry[name] = dice.choice(BROKEN)
        if self.often(.3):
            telemetry['velocity_ned_mps'] = dice.choice(([1., 2., -3.], (4, 5, 6), (1., 2.), (1., math.nan, 2.), (1., True, 0.), [dice.uniform(-9, 9)]*3))
        if self.often(.2):
            telemetry['control_surface_deg'] = dice.choice(([1, 2, 3, 4], (1., 2., 3.), 'abcd'))
        return {**telemetry, 'something_else': 1.}

    def heights(self):
        """The decks as the cockpit draws them: a little beside the calculated ones, and now and then nonsense."""
        engine, dice = self.engine, self.dice
        if self.often(.05):
            return {}
        told = {port: engine._deck_height(port)+self.dice.uniform(-.3, .3) for row in engine.flights.values()
                for port in (row['origin'], row['destination'])}
        if self.often(.05):
            told[dice.choice([*told])] = dice.choice((None, math.nan, True, 900., -40.))
        return {**told, 7: 3.}


@contextlib.contextmanager
def having(record, **values):
    """These members have other values for the length of one question."""
    before = {name: getattr(record, name) for name in values}
    for name, value in values.items():
        setattr(record, name, value)
    try:
        yield
    finally:
        for name, value in before.items():
            setattr(record, name, value)


@contextlib.contextmanager
def answering(engine, method, answer):
    before = getattr(engine, method)
    setattr(engine, method, answer)
    try:
        yield
    finally:
        setattr(engine, method, before)


def odd_moments(engine, name, note):
    """One after the other, what the day answers when it cannot give what is asked; before every call of the day the next one."""
    from engine.simulation import manual_procedure, manual_takeover as manual
    aircraft = engine.aircraft[name]

    def tried(what, function, *given, **named):
        try:
            note(name, what, function(engine, *given, **named))
        except ValueError as error:
            note(name, what, str(error))

    def refuse(*_):
        raise ValueError('자리가 없습니다')

    def with_answer(method, answer, function, *given, **named):
        with answering(engine, method, answer):
            tried(method, function, *given, **named)

    def here(**named):
        tried('place', manual.place, name, latitude=aircraft.latitude, longitude=aircraft.longitude, altitude=aircraft.altitude, step=.2, airborne=False, speed_mps=0., **named)

    flying = next(one for one in engine.aircraft.values() if one.flight is not None)
    for ask in (manual.request_departure, manual.request_arrival, manual.request_hold, manual.continue_flight, manual.hand_over):
        tried(ask.__name__, ask, flying.aircraft_id)
    aircraft.failed = True
    tried('failed', manual.hand_over, name)
    tried('failed', manual.initial_departure_owner, aircraft.vertiport, engine.time_s)
    aircraft.failed, turn = False, aircraft.next_flight
    aircraft.next_flight = len(aircraft.flights)
    tried('nothing left', manual.hand_over, name)
    aircraft.next_flight = turn
    flights, aircraft.flights = [*aircraft.flights], ['unknown']
    tried('unknown flight', manual.hand_over, name)
    note(name, [row['aircraft_id'] for row in manual.candidates(engine, within_s=9000.)], manual._flight_of(engine, aircraft))
    aircraft.flights = flights
    yield
    with_answer('_select_fatos', refuse, manual.hand_over, name)
    note(name, dict(aircraft.instruction))
    here()
    tried('too early', manual.request_arrival, name)
    tried('too early', manual.request_hold, name)
    tried('too early', manual.request_departure, name)
    yield
    row = manual._flight_of(engine, aircraft)
    late = max(row['off_block_s'], aircraft.ready_s)+1.
    here()
    home, aircraft.vertiport = aircraft.vertiport, row['destination']
    tried('elsewhere', manual.request_departure, name, now=late)
    aircraft.vertiport = home
    with_answer('_select_fatos', refuse, manual.request_departure, name, now=late)
    note(manual_procedure.pad_point(engine, dict(row, departure_fato='F99'), 'departure'),
         manual_procedure.departure_stop_reason(engine, aircraft, dict(row, departure_fato='F99')))
    yield
    others = [{'flight_id': one} for one in list(engine.flights)[3:5]]+[{'flight_id': 'unknown'}]
    with_answer('_departure_blockers', lambda *_: others, manual.request_departure, name, now=late)
    note(name, manual.advisory(engine, name), manual.advisory(engine, name, now=late))
    tried('taken back', manual.request, name, 'hold')
    yield
    here()
    with_answer('_departure_blockers', lambda *_: others[2:], manual.request_departure, name, now=late)
    with_answer('_departure_blockers', lambda *_: others[:1], manual.advance_request, aircraft, late+2.)
    with_answer('_departure_blockers', lambda *_: others[:1], manual.advance_request, aircraft, late+2.5)
    with_answer('_departure_blockers', refuse, manual.advance_request, aircraft, late+4.)
    with_answer('_meter_arrival_entry', lambda *_, **__: False, manual.request_departure, name, now=late)
    engine.psu.request_departure(flight_id='FPL9', vertiport=row['origin'], fato=row['departure_fato'], earliest_s=late+60., now_s=late)
    with having(engine.psu.tuning, departure_separation_s=999.):
        tried('no slot', manual.request_departure, name, now=late)
    engine.psu.forget('FPL9')
    note(name, manual.advisory(engine, name))
    yield
    here()
    with_answer('_departure_blockers', lambda *_: others[2:], manual.request_departure, name, now=late)
    aircraft.next_flight = len(aircraft.flights)
    tried('nothing left', manual.advance_request, aircraft, late+8.)
    tried('nothing left', manual.request, name, 'departure')
    tried('nothing left', manual.request_departure, name)
    note(name, manual.advisory(engine, name), manual.assignment(engine, name), manual.next_flight(engine, aircraft))
    aircraft.next_flight = turn
    aircraft.instruction = {'action': 'ground_wait'}
    note(name, manual.advisory(engine, name))
    aircraft.instruction = {'action': 'ground_wait', 'reason': '앞 기체'}
    note(name, manual.advisory(engine, name))
    aircraft.instruction = {}
    yield
    note(name, manual.release(engine, name))
    for given in (dict(now=None), dict(now=late)):  # the two minutes pass and nobody asks for anything
        tried('again', manual.hand_over, name, **given)
        tried('prepared', manual.prepare_initial_departure, aircraft, late+1.)
        note(list(engine._assigned_plans), list(engine._entry_forecasts))
        tried('over', manual.prepare_initial_departure, aircraft, late+130.)
        note(list(engine._assigned_plans), list(engine._entry_forecasts), dict(aircraft.external or {}), manual.release(engine, name))


pilots, odd = [], []


def act(engine, now, note):
    wall['now'] = now
    if not pilots or pilots[0].engine is not engine:
        engine.psu.tuning.landing_separation_s = KEEPS_LANDINGS_APART_S
        due = sorted((row['off_block_s'], row['aircraft_id']) for row in engine.flights.values() if row['off_block_s'] >= engine.time_s+60.)
        due = [name for _, name in due if len(engine.aircraft[name].flights) > 1]
        goal = {name: engine.flights[engine.aircraft[name].flights[0]]['destination'] for name in due}
        busy = max(goal.values(), key=[*goal.values()].count)  # to one port, so that they get in each other's way
        names = [*{name: None for name in due if goal[name] == busy}][:CREWS-1]
        names.insert(1, next(name for name in due if goal[name] != busy))  # the calm one arrives where nobody of them blocks the pad
        pilots[:] = [Careless(engine, name, seed) for seed, name in enumerate(names, 1)]
        odd[:] = [odd_moments(engine, next(name for name in reversed(due) if name not in names), note)]
    for pilot in pilots:
        pilot.fly(now, note)
    if now-engine.opens_s >= 40.:
        next(odd[0], None)
