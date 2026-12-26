"""engine/simulation/scenario_engine.py: a stand for an arrival, and what happens to it while it lands.

One aircraft arrives at a deck that another one is leaving, as in tests/web_live/test_predictive_ground.py, with everything
disturbed that the decisions look at: who stands and taxies where, what he is permitted, how the pads lie, the rules, the
moment. A few questions are asked one after the other on the same day; their answers and what they left behind are compared.

    compare.py engine_gates --lines engine/simulation/scenario_engine.py
"""
import importlib
from pathlib import Path
import sys

COMPARE_INPUTS = False
COMMAS = True
STANDS = ('G1', 'G2', 'G3', 'G4')
TOLD = ('착륙 출구 확보 대기: X', '사용 가능한 주기장 확보 대기', '출발편 뒤 게이트 선예약', '선착륙 후 FATO 대기', '다른 이유')


def cases(rng, count):
    while True:
        case = dict(kind=rng.choice(('leaving', 'leaving', 'entry', 'landed', 'landed', 'rolling')), operators=rng.random() < .4,
                    changes=[change(rng) for _ in range(rng.choice((0, 1, 1, 2, 3)))],
                    steps=[step(rng) for _ in range(rng.randrange(1, 5))])
        if rng.random() < .5:
            case.update(situation(rng))
        elif rng.random() < .15:  # rarely met by chance: another one that comes down with little left, and a reason that is over
            case.update(rng.choice((
                dict(kind='landed', operators=True, steps=[('assign', 0., None), *case['steps']], changes=[
                    ('another_lands', rng.choice((5., 15., 60.)), rng.choice((None, 3., 50.))), ('charge', rng.choice((40., 60., 95.))),
                    ('reassign', True), ('free', 'G2')]),
                dict(kind=rng.choice(('leaving', 'entry')), steps=[('ensure', 0., 'nobody', 400.), *case['steps']],
                     changes=[('told', rng.choice(TOLD)), ('free', 'G1'), ('free', 'G2'), ('free', 'G3')]))))
        yield case


def situation(rng):
    """What a decision depends on is seldom there all at once by chance: situations made for one decision each."""
    seen, late = rng.choice((None, 'now', 'nobody')), rng.choice((0., 1., 30.))
    return rng.choice((
        # Several have landed: who gets his stand first, and one whose permit the traffic manager does not know.
        lambda: dict(kind='landed', operators=rng.random() < .5, steps=[('assign', late, seen), ('assign', late, seen)], changes=[
            ('reassign', rng.random() < .8), ('free', 'G2'), ('landed_too', rng.choice((-20., 0., 0., 20.)), rng.choice((0, 1, 5)), rng.choice(('A0', 'D', 'Z'))),
            ('sequence', rng.choice((0, 1, 4))), ('planned', rng.choice((None, '', 'G2', 'G4')))]),
        # Ground controls that offer their ways in other words.
        lambda: dict(kind='landed', operators=rng.random() < .5, steps=[('assign', late, seen)], changes=[
            ('reassign', True), ('free', 'G2'), ('turned', rng.choice((None, 0., 90., 200.))), ('charge', rng.choice((5., 20., 40., 79., 80., 95.))),
            ('offers', [(rng.choice((0, 1, 2, 3)), rng.choice(((), (), ('X',), ('X', 'Y'))), rng.choice((0., .5, 1., 1., 1.)), rng.choice((2, 2, 2, 1, 0))) for _ in range(3)])]),
        # How many come down with little left, counted by the operators.
        lambda: dict(kind='landed', operators=True, steps=[('assign', 0., seen)], changes=[
            ('another_lands', rng.choice((5., 15., 20., 60.)), rng.choice((None, 3., 20., 50.))), ('charge', rng.choice((40., 60., 95.))), ('reassign', True), ('free', 'G2'),
            rng.choice((('failed', 'D'), ('others', 'released_s', 5.), ('others', 'stand', 'G3'), ('others', 'state', 'refused'), ('others', 'vertiport', 'VP1'), ('phase', 'D', 'parked'), ('phase', 'D', 'cruise')))]),
        # A stand that is free again, whatever was said before.
        lambda: dict(kind=rng.choice(('leaving', 'entry')), steps=[('ensure', 0., 'nobody', rng.choice((None, 400.)))], changes=[
            ('free', 'G2'), ('free', rng.choice(STANDS)), ('permit', rng.choice(('G2', 'G2', 'G3', 'G4', ''))), ('told', rng.choice((*TOLD, None, '')))]),
        # Rolling to the stand with others on the way.
        lambda: dict(kind='rolling', steps=[('ahead', late, [(rng.uniform(-60, 60), rng.uniform(-60, 60), rng.choice((3., 7., 12.))) for _ in range(3)], rng.choice((None, 60.))),
                                             ('ensure', late, rng.choice(('nobody', [(rng.uniform(-40, 40), rng.uniform(-40, 40), 7.)])), None)],
                     changes=[('free', 'G2'), ('rolled_in', rng.choice((0., 3., 12., 30., 1e9))), ('reassign', rng.random() < .8), ('permit', rng.choice(('G2', 'G3', 'G4'))),
                              ('speed', 'A', rng.choice((0., .005, .01, .02, 3.)))]),
        # An approach cut before its last part, by every kind of leg.
        lambda: dict(kind='entry', steps=[('entry', rng.choice((57., 58., 150., 400.)))], changes=[
            ('legs', [(rng.uniform(.001, .02), rng.choice((-1., 0., 1.))*rng.uniform(0., 60.)) for _ in range(rng.randrange(1, 6))], rng.choice((.4, 1., 8., 15., 40.)), rng.random() < .5),
            ('rule', 'final_guard_s', rng.choice((5, 45, 90))), ('speed', 'A', rng.choice((0., 5., 15., 40., 60.))), ('climb', rng.choice((0., -3., 8., -40.))),
            ('brakes', rng.choice((0., .05, .1, 1., 3.))), ('separated', rng.choice(('horizontal_m', 'vertical_m')), rng.choice((5., 30., 200., 600.)))]),
        # Whether the pad can hold one that waits: another pad, nobody near it, the way of the departure free.
        lambda: dict(kind='leaving', operators=rng.random() < .5, steps=[('staging', rng.choice(('nobody', 'now', [(rng.uniform(-30, 30), rng.uniform(-30, 30), rng.choice((3., 7., 12.)))])))], changes=[
            rng.choice((('without', rng.choice(('route', 'flight', 'taxi'))), ('no_pad',), ('same_pad',), ('crossing',), ('pad_owner', 'F2', rng.choice(('someone', 'A', 'D'))),
                        ('pad', 'F1', (rng.uniform(-60, 60), rng.uniform(-260, 30))), ('speed', 'A', 5.))), ('moved_way', rng.uniform(-.0006, .0006), rng.uniform(-.0006, .0006))]),
        # Behind a departure, at the edge of the time that is left.
        lambda: dict(kind='leaving', steps=[('forecast', late, 'now', rng.choice((None, 20., 60., 120.)), rng.random() < .3)], changes=[
            ('rolled', rng.choice((2., 20., 60., 120.))), ('authority', 500., rng.choice((.5, 2., 4.))), ('permit', rng.choice(('G2', 'G3', ''))),
            ('rule', rng.choice(('landing_staging_wait_s', 'ground_lookahead_s')), rng.choice((0, 5, 30, 60, 600))), ('reassign', rng.random() < .5)]),
        # Down, waiting because every stand is taken, and then one becomes free; the drawn way alone when nobody offers any.
        lambda: dict(kind='landed', operators=rng.random() < .5, steps=[('assign', 0., seen), ('then', ('free', rng.choice(('G2', 'G3')))), ('assign', late, seen)], changes=[
            ('reassign', rng.random() < .7), *(('take', stand, 'X') for stand in STANDS if stand != 'G2'), *([('no_proposals',)] if rng.random() < .6 else []), ('by_hand', rng.random() < .5)]),
        # Not down yet, or down and led by hand or standing on the way: may the stand still change?
        lambda: dict(kind=rng.choice(('landed', 'rolling')), steps=[('ensure', late, seen, None), rng.choice((('retarget', rng.choice(STANDS), None), ('retarget_on', rng.choice(STANDS), 0, rng.random() < .7, None)))], changes=[
            ('free', 'G2'), ('elapsed', rng.uniform(0., 9.)), *([('not_down', rng.random() < .5)] if rng.random() < .4 else []), *([('by_hand', rng.random() < .8)] if rng.random() < .6 else []),
            ('reassign', rng.random() < .6), ('permit', rng.choice(('G2', 'G3'))), ('speed', 'A', rng.choice((0., .005, .01, .0100001, 1.)))]),
        # One that waits on the pad beside others, and beside the way of the departure.
        lambda: dict(kind='leaving', steps=[('staging', rng.choice(('nobody', ('near the pad', rng.uniform(-30, 30), rng.uniform(-30, 30), rng.choice((3., 7., 12.)), rng.choice(('Z', 'Z', 'A')), rng.choice(('VP2', 'VP2', 'VP1'))))))],
                     changes=[('way_by_pad', rng.uniform(-.0004, .0004), rng.uniform(-.0004, .0004), rng.choice((.0003, -.0003))), ('assumed', rng.random() < .8)]),
        # Whether the aircraft is far enough from the last part of its approach to begin.
        lambda: dict(kind='entry', steps=[('entry', 500.)], changes=[
            ('legs', [(rng.uniform(.0002, .01), rng.choice((-1., 0., 1.))*rng.uniform(0., 90.)) for _ in range(rng.randrange(2, 6))], rng.choice((4., 15., 40.)), rng.random() < .5),
            ('separated', 'horizontal_m', rng.uniform(5., 2500.)), ('separated', 'vertical_m', rng.choice((20., 60., 150., 1e4))), ('rule', 'final_guard_s', rng.choice((5, 20, 45))),
            ('speed', 'A', rng.uniform(0., 60.)), ('climb', rng.uniform(-40., 10.)), ('brakes', rng.choice((.05, 1., 3.)))]),
        # Pilots that are told the heading of the stand.
        lambda: dict(kind='leaving', steps=[('retarget', rng.choice(STANDS), rng.choice((None, 'D')))], changes=[
            ('free', rng.choice(STANDS)), ('steered', rng.random() < .6, rng.choice((None, True, False)), rng.random() < .8), ('by_hand', rng.random() < .5)]),
    ))()


def change(rng):
    return rng.choice((
        ('speed', 'D', rng.choice((0., .04, .5, 2., 4.))), ('speed', 'A', rng.choice((0., .005, 5., 20., 40.))),
        ('failed', rng.choice('AD')), ('phase', 'D', rng.choice(('gate_in', 'parked', 'takeoff', 'gate_out'))),
        ('rolled', rng.choice((0., 2., 10., 25., 40., 60., 90.))), ('authority', rng.choice((None, 3., 20., 60., 500.)), rng.choice((4., 2., 8., 0.))),
        ('other_route',), ('uncommitted',), ('rule', rng.choice(('predictive_ground', 'predictive_arrivals', 'progressive_approach')), False),
        ('rule', 'landing_staging_wait_s', rng.choice((0, 5, 20, 60, 200))), ('rule', 'ground_lookahead_s', rng.choice((5, 30, 120, 600))),
        ('rule', 'prediction_buffer_s', rng.choice((0, 5, 12.5, 30))), ('rule', 'final_guard_s', rng.choice((5, 45, 90))),
        ('reassign', True), ('reassign', True), ('take', rng.choice(STANDS), rng.choice(('X', 'A'))), ('book', rng.choice(STANDS), rng.choice(('F9', 'A'))),
        ('free', rng.choice(STANDS)), ('pad', 'F1', (rng.uniform(-60, 60), rng.uniform(-260, 30))), ('pad_owner', rng.choice(('F1', 'F2')), rng.choice(('someone', 'A', 'D'))),
        ('same_pad',), ('no_pad',), ('crossing',), ('permit', rng.choice(STANDS)), ('refused',), ('no_control',), ('charge', rng.choice((5., 20., 40., 79., 95.))),
        ('separated', rng.choice(('horizontal_m', 'vertical_m')), rng.choice((5., 30., 200.))), ('by_hand', rng.random() < .7),
        ('no_proposals',), ('no_proposals',), ('another_lands', rng.choice((5., 15., 60.)), rng.choice((None, 3., 50.))), ('told', rng.choice(TOLD)),
        ('steered', rng.choice((True, True, False)), rng.choice((None, True, False)), rng.random() < .8), ('other_pad', rng.choice(('F1', 'F2'))),
        ('final', rng.random() < .5), ('nowhere', rng.choice(STANDS)), ('move', rng.choice('AD'), rng.uniform(-.0006, .0006), rng.uniform(-.0006, .0006))))


def step(rng):
    after = rng.choice((0., 0., 1., 5., 30.))
    seen = rng.choice((None, None, 'now', 'nobody', [(rng.uniform(-50, 50), rng.uniform(-60, 60), rng.choice((3., 7., 12.))) for _ in range(rng.randrange(1, 4))]))
    clear_by = rng.choice((None, None, 1., 20., 60., 120., 400.))
    return rng.choice((
        ('ensure', after, seen, clear_by), ('ensure', after, seen, clear_by), ('ensure_by', after, seen, clear_by), ('forecast', after, seen, clear_by, rng.random() < .3),
        ('staging', seen), ('entry', rng.choice((10., 57., 58., 120., 200., 300., 500.))), ('clear_time', rng.choice(STANDS), rng.choice((5., 14., 20.)), after),
        ('blockers', rng.choice(STANDS), after, seen, clear_by), ('retarget', rng.choice(STANDS), None), ('retarget', rng.choice(STANDS), rng.choice(('D', 'X'))),
        ('retarget_on', rng.choice(STANDS), rng.choice((0, 1, 5)), rng.random() < .5, rng.choice((None, '', '이유'))),
        ('assign', after, seen), ('assign', after, seen), ('candidate', rng.choice((*STANDS, 'G9')))))


def fixture_of(case):
    here = str(Path(__file__).resolve().parents[2] / 'web_live')
    if here not in sys.path:
        sys.path.insert(1, here)
    days, leaving = importlib.import_module('test_scenario_engine'), importlib.import_module('test_predictive_ground')
    # The engine as it is now: mutate.py puts a changed one in place after those files were read.
    days.ScenarioEngine = importlib.import_module('engine.simulation.scenario_engine').ScenarioEngine
    if case['operators']:
        from copy import deepcopy
        from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
        from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators

        def engine_of(*rows):
            ports = deepcopy(days.VERTIPORTS)
            return days.ScenarioEngine(days.schedule_of(*rows), vertiports=ports, network=days.NETWORK, ground_control=VertiportGroundControl(),
                                       vertiport_operators=VertiportOperators(ports))
        leaving.engine_of = engine_of
    else:
        leaving.engine_of = days.engine_of
    engine, a, d = (leaving.entry_fixture if case['kind'] == 'entry' else leaving.fixture)()
    if case['kind'] in ('landed', 'rolling'):  # down on its pad, the stand still open
        clearance = a.clearance
        clearance.deferred_stand, clearance.planned_stand = True, clearance.planned_stand or 'G2'
        clearance.used_s = engine.time_s
        a.index = a.route.landing_index
        landing = a.route.phases[a.route.landing_index]
        a.phase, a.speed_mps = 'landing', 0.
        a.place(*landing.points[-1])
    if case['kind'] == 'rolling':
        a.index = next(n for n, phase in enumerate(a.route.phases) if phase.stage == 'gate_in')
        a.phase = 'gate_in'
        a.place(*a.route.phases[a.index].points[0])
        engine._start_ground(a, engine.time_s)
        a.clearance.deferred_stand = False
    return engine, a, d


def without_proposals():
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl

    class Plain(VertiportGroundControl):
        def __getattribute__(self, name):
            if name == 'propose_routes': raise AttributeError(name)
            return super().__getattribute__(name)
    return Plain()


def offering(changes):
    """Ways with another rank, blockers, a shorter clear part or fewer points than the ground control found."""
    from dataclasses import replace
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl

    class Offering(VertiportGroundControl):
        def propose_routes(self, *given, **named):
            rows = []
            for n, row in enumerate(super().propose_routes(*given, **named)):
                rank, blocked, clear, points = changes[n % len(changes)]
                rows.append(replace(row, rank=rank, blocked_by=blocked, clear_distance_m=row.distance_m*clear, path_m=row.path_m if points > 1 else row.path_m[:points]))
            return tuple(rows)
    return Offering()


class Steered:
    def __init__(self, accepts, capable):
        self.told = []
        self.accepts, self.library = accepts, type('Library', (), {} if capable is None else {'terminal_guidance_capable': capable})()

    def set_landing_yaw(self, aircraft_id, heading):
        self.told.append((aircraft_id, heading))
        return self.accepts

    def close(self): pass


def disturb(engine, a, d, item):
    from engine.contracts.ground_operations import MovementAuthority
    kind, rest = item[0], item[1:]
    who = {'A': a, 'D': d}
    if kind == 'speed': who[rest[0]].speed_mps = rest[1]
    elif kind == 'failed': who[rest[0]].failed = True
    elif kind == 'phase': d.phase = rest[1]
    elif kind == 'rolled': d.ground['distance_m'] = rest[0]
    elif kind == 'authority':
        d.ground['authority'] = None if rest[0] is None else MovementAuthority(rest[0], rest[1], route_id=d.ground['route_id'])
    elif kind == 'other_route': d.ground['authority'] = MovementAuthority(100., 4., route_id='another')
    elif kind == 'uncommitted': engine._terminal.release('D', 'departure')
    elif kind == 'rule': engine.policy['psu'][rest[0]] = rest[1]
    elif kind == 'reassign': engine.psu.tuning.reassign_stand = rest[0]
    elif kind == 'take': engine.psu._stands.take('VP2', *rest)
    elif kind == 'book': engine.psu._stands.reserve('VP2', *rest)
    elif kind == 'free': engine.psu._stands.release('VP2', rest[0], engine.psu._stands.occupant('VP2', rest[0]))
    elif kind == 'pad':
        next(p for p in engine._layout('VP2')['fatos'] if p['id'] == rest[0])['center_m'] = list(rest[1])
        engine._vertiports = engine._vertiports
    elif kind == 'pad_owner': engine._active_pads[('VP2', rest[0])] = rest[1]
    elif kind == 'same_pad': d.route.departure['fato'] = 'F2'
    elif kind == 'no_pad': d.route.departure['fato'] = None
    elif kind == 'crossing': d.route.phases[0].points.append(a.route.phases[a.route.landing_index].points[-1])
    elif kind == 'permit': a.clearance.stand = rest[0]
    elif kind == 'refused': a.clearance.state = 'refused'
    elif kind == 'no_control': engine.ground_control = None
    elif kind == 'charge': a.energy.soc_pct = rest[0]
    elif kind == 'separated': setattr(engine._terminal, *rest)
    elif kind == 'by_hand': a.external = {'manual': True, 'departed': rest[0]}
    elif kind == 'final': a.telemetry = {'guidance': {'available': True, 'reason': 'x', 'landing_yaw_mutable': rest[0]}}
    elif kind == 'told': a.clearance.gate_reason = rest[0]
    elif kind == 'other_pad': a.route.arrival['fato'] = rest[0]
    elif kind == 'no_proposals': engine.ground_control = without_proposals()
    elif kind == 'steered':  # by pilots that turn over the pad, or cannot
        engine.pilots, a.pilot_active = Steered(*rest[:2]), rest[2]
    elif kind == 'another_lands':
        import copy
        d.clearance = copy.copy(a.clearance)
        d.clearance.stand, d.clearance.used_s, d.phase, d.energy.soc_pct = None, None, 'cruise', rest[0]
        d.clearance.arrival_forecast = None if rest[1] is None else {'touchdown_soc_pct': rest[1]}
    elif kind == 'nowhere':
        network = dict(engine._network)
        network['links'] = []
        engine._network = network
    elif kind == 'landed_too':  # the same way in, touched down so many seconds later
        import copy
        d.flight, d.route, d.index = dict(a.flight, flight_id=rest[2]), a.route, a.index
        d.clearance = copy.copy(a.clearance)
        d.clearance.flight_id, d.clearance.used_s, d.clearance.sequence = rest[2], a.clearance.used_s + rest[0], rest[1]
    elif kind == 'sequence': a.clearance.sequence = rest[0]
    elif kind == 'planned': a.clearance.planned_stand = rest[0]
    elif kind == 'turned': a.heading = rest[0]
    elif kind == 'offers': engine.ground_control = offering(rest[0])
    elif kind == 'others': setattr(d.clearance, *rest)
    elif kind == 'rolled_in': a.ground['distance_m'] = min(rest[0], a.ground['length_m'])
    elif kind == 'elapsed': a.elapsed = rest[0]
    elif kind == 'not_down': a.clearance.used_s, a.clearance.deferred_stand = None, rest[0]
    elif kind == 'assumed': engine._terminal.assume_mixed_separated = rest[0]
    elif kind == 'way_by_pad':
        Phase, taxi, (north, east, height) = type(d.route.phases[0]), d.route.phases[0], a.route.phases[a.route.landing_index].points[-1]
        north, east = north + rest[0], east + rest[1]
        d.route = type(d.route)('by the pad', [Phase('gate_out', 'departure', [(north, east, height), (north, east + rest[2], height)], taxi.duration_s, 4, dict(taxi.detail)), *list(d.route.phases)[1:]], {}, {'fato': 'F1'})
    elif kind == 'climb': a.climb_mps = rest[0]
    elif kind == 'brakes': engine.policy['pilot']['approach_brake_mps2'] = rest[0]
    elif kind == 'without':
        if rest[0] == 'taxi': d.route = type(a.route)('no taxi', list(d.route.phases)[1:], {}, {'fato': 'F1'})
        else: setattr(d, rest[0], None)
    elif kind == 'moved_way':
        old = d.route
        d.route = type(old)('moved', [type(p)(p.stage, p.label, [(q[0] + rest[0], q[1] + rest[1], q[2]) for q in p.points], p.duration_s, p.speed_mps, dict(p.detail)) for p in old.phases], {}, dict(old.departure)) if old else None
    elif kind == 'legs':  # backwards from the pad
        legs, speed, early = rest
        Phase, landing = type(a.route.phases[-1]), a.route.phases[-1]
        points = [tuple(landing.points[0])]
        for north, up in legs: points.insert(0, (points[0][0] + north, points[0][1], points[0][2] + up))
        start = points[0]
        phases = [Phase('descent', 'approach', points, 100., speed), landing]
        if early: phases.insert(0, Phase('cruise', 'before', [(start[0] + .03, start[1], start[2]), start], 200., 40.))
        a.route = type(a.route)(('legs', 'G2'), phases, {'fato': 'F2', 'gate': 'G2'}, {})
        a.index = 0
        a.place(*(phases[0].at(.5) if early else start))
    elif kind == 'move':
        one = who[rest[0]]
        one.place(one.latitude + rest[1], one.longitude + rest[2], one.altitude)


def ask(engine, a, d, item):
    from engine.contracts.ground_operations import GroundObservation
    kind, rest = item[0], item[1:]

    def looked(seen):
        if seen == 'now': return tuple(engine._ground_observations())
        if seen == 'nobody': return ()
        if seen and seen[0] == 'near the pad':
            north, east = engine._ground_xy('VP2', a.route.phases[a.route.landing_index].points[-1])
            return (GroundObservation(seen[4], seen[5], (north + seen[1], east + seen[2]), seen[3]),)
        return seen and tuple(GroundObservation(f'Z{n}', 'VP2', (north, east), radius) for n, (north, east, radius) in enumerate(seen))
    now = engine.time_s
    if kind == 'then': return disturb(engine, a, d, rest[0])
    if kind in ('ensure', 'ensure_by'):
        after, seen, clear_by = rest
        until = None if clear_by is None else now + after + clear_by
        given = {'clear_by': lambda: until} if kind == 'ensure_by' else {'clear_by_s': until}
        return engine._ensure_arrival_gate(a, now + after, looked(seen), **given)
    if kind == 'forecast':
        after, seen, clear_by, final = rest
        return engine._forecast_arrival_gate(a, now + after, looked(seen), None if clear_by is None else now + after + clear_by, native_final=final)
    if kind == 'staging': return engine._arrival_staging_clear(a, d, looked(rest[0]) or ())
    if kind == 'entry': return shape(engine._arrival_entry_route(a, rest[0]))
    if kind == 'clear_time':
        spot = engine._stand_place('VP2', rest[0])[:3]
        from models.ground_routes import route_geometry
        way = engine._arrival_candidate(a, rest[0])
        return [engine._taxi_clear_time('D', geometry, rest[1], now + rest[2]) for geometry in (
            route_geometry([engine._ground_xy('VP2', spot)]), *([engine._phase_ground_geometry('VP2', way)] if way else []))]
    if kind == 'blockers':
        way = engine._arrival_candidate(a, rest[0]) or a.route.phases[-1]
        return engine._gate_path_blockers(a, way, looked(rest[2]), now=now + rest[1], clear_by_s=None if rest[3] is None else now + rest[3])
    if kind == 'ahead':
        return engine._gate_path_blockers(a, a.route.phases[a.index], looked(rest[1]), now=now + rest[0], clear_by_s=None if rest[2] is None else now + rest[2])
    if kind == 'retarget': return engine._retarget_arrival_gate(a, rest[0], **({'expected_departure': rest[1]} if rest[1] else {}))
    if kind == 'retarget_on':
        stand, skipped, down, reason = rest
        ways = engine._arrival_ground_proposals(a, stand, tuple(engine._ground_observations()))
        if not ways: return 'no way'
        way = dict(ways[0], points=list(ways[0]['points'])[:1]) if skipped == 5 else ways[min(skipped, len(ways) - 1)]
        return engine._retarget_arrival_gate(a, stand, ground_route=way, post_touchdown=down, reason=reason)
    if kind == 'assign': return engine._assign_landed_gates(now + rest[0], looked(rest[1]))
    way = engine._arrival_candidate(a, rest[0])
    return way and phase_shape(way)


def phase_shape(phase):
    motion = phase.detail.get('ground_motion')
    return (phase.stage, phase.label, [tuple(point) for point in phase.points], phase.duration_s, phase.speed_mps, phase.distance_m,
            motion and {name: list(motion[name]) for name in ('times_s', 'distances_m', 'headings_deg')},
            {name: phase.detail.get(name) for name in ('taxi_waypoints', 'taxi_nodes', 'vertiport_route_id', 'vertiport_route_rank')})


def shape(route):
    return route and (route.key, [phase_shape(phase) for phase in route.phases], dict(route.arrival), dict(route.departure))


PERMIT = ('state', 'stand', 'planned_stand', 'deferred_stand', 'gate_release_aircraft_id', 'gate_available_s', 'landing_staging', 'gate_reason', 'reason', 'sequence')


def left(engine, a, d):
    stands = engine.psu._stands
    return dict(permit=[getattr(a.clearance, name) for name in PERMIT], route=shape(a.route), instruction=dict(a.instruction), others=dict(d.instruction), revision=a.gate_revision,
                elapsed=a.elapsed, told=list(getattr(engine.pilots, 'told', ())), taxies=a.ground is not None,
                stands=[(stand, stands.occupant('VP2', stand), stands.reservation('VP2', stand)) for stand in STANDS],
                events=[dict(event) for event in engine.events], diagnostics=[dict(line) for line in engine.diagnostics])


def sorted_names(value):
    """The order of the names in a record does not count, as in day.py."""
    if hasattr(value, 'keys'): return {name: sorted_names(value[name]) for name in sorted(value)}
    return type(value)(map(sorted_names, value)) if type(value) in (list, tuple) else value


def run(case):
    engine, a, d = fixture_of(case)
    try:
        for item in case['changes']:
            try:
                disturb(engine, a, d, item)
            except ValueError:
                pass  # somebody else is there
        rows = []
        for item in case['steps']:
            try:
                rows.append((item[0], ask(engine, a, d, item), left(engine, a, d)))
            except ValueError as problem:
                rows.append((item[0], str(problem), left(engine, a, d)))
        return sorted_names(rows)
    except (TypeError, AttributeError, KeyError, IndexError, StopIteration, RuntimeError) as problem:
        return 'a state no day has', len(rows) if 'rows' in locals() else None
    finally:
        engine.close()
