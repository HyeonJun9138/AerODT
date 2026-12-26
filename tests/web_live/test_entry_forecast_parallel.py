"""The approach times of a whole day are asked for in one batch before it starts, and a step never waits for one.

Found on a 4,761-flight day: the first step after play took 42 seconds under the session lock. The warm-up had prepared the pad pair
each plan named, and the departure chose another. The warm-up asks for every pair the departure may choose, and an aircraft whose time
is not there yet waits one step at its stand.
"""


class Phase:
    def __init__(self, stage, points, speed=30.):
        self.stage, self.points, self.speed_mps = stage, points, speed
        self.duration_s = 60.

    def at_fraction(self, fraction):
        # (lat, lon, alt, heading) at a point along the phase; the warm-up reads
        # the heading at the end of the taxi out.
        return (*self.points[-1], 45.)


class Route:
    """An airborne route whose descent is the last phase."""
    def __init__(self, tag):
        self.phases = [Phase('gate_out', [(37.5, 127.0, 0.), (37.5, 127.001, 0.)], 3.),
                       Phase('climb', [(37.5, 127.001, 0.), (37.51, 127.001, 300.)]),
                       Phase('cruise', [(37.51, 127.001, 300.), (37.5 + tag, 127.05, 300.)]),
                       Phase('descent', [(37.5 + tag, 127.05, 300.), (37.5 + tag, 127.05, 0.)])]
        self.descent_index = 3
        self.duration_s = 240.


def test_the_engine_warms_the_day_through_the_batch_and_reports_forecast_routes():
    from engine.simulation import scenario_engine
    from engine.simulation.scenario_engine import Aircraft, ScenarioEngine
    routes = {}
    class Pilots:
        def __init__(self):
            self.batches = []
        def estimate_to_entry(self, route, heading):
            raise AssertionError('the batch path must be used when it exists')
        def estimate_many(self, requests, on_progress=None):
            requests = list(requests)
            self.batches.append(requests)
            for index in range(1, len(requests) + 1):
                if on_progress:
                    on_progress(index, len(requests))
            return [100.] * len(requests)
    engine = ScenarioEngine.bare(pilots=Pilots())
    engine.flights = {'F1': {'flight_id': 'F1'}, 'F2': {'flight_id': 'F2'}, 'F3': {'flight_id': 'F3'}}
    engine.aircraft = {name: Aircraft(dict(aircraft_id=name, seats=4, type_id='a4', home='V', stand=stand, flights=flights))
                       for name, flights, stand in (('A', ['F1'], 'S1'), ('B', ['F2'], 'S2'), ('C', ['F3'], 'S3'), ('D', [], 'S4'))}
    def route(flight):
        # The engine flies routes of its own class. F3 never leaves the ground: nothing to forecast for this one.
        phases = [scenario_engine.Phase(p.stage, p.stage, p.points, p.duration_s, p.speed_mps) for p in Route(.01).phases]
        phases = phases[:1] if flight['flight_id'] == 'F3' else phases
        r = scenario_engine.Route(flight['flight_id'], phases, {}, {})
        routes[flight['flight_id']] = r
        return r
    engine.route = route
    events = []
    engine._warm_entry_estimates(lambda phase, done, total: events.append((phase, done, total)))
    assert len(engine.pilots.batches) == 1 and len(engine.pilots.batches[0]) == 2
    # Three aircraft have a first flight to initialise. Only two need a descent
    # forecast. The idle tail contributes to neither progress counter.
    assert events == [('initialize', 0, 3), ('initialize', 1, 3), ('initialize', 2, 3),
                      ('initialize', 3, 3), ('forecast', 1, 2), ('forecast', 2, 2)]


def test_the_warm_up_rehearses_every_pad_pair_a_departure_may_choose():
    from types import SimpleNamespace
    from tests.web_live.test_fato_assignment import multi_engine
    from engine.simulation import fato_assignment
    engine, flight = multi_engine()
    batches = []
    engine.pilots = SimpleNamespace(estimate_many=lambda requests, on_progress=None: (batches.append(list(requests)), [500.] * len(requests))[1],
                                    estimate_to_entry=lambda *args: (_ for _ in ()).throw(AssertionError('a rehearsal inside the day')))
    try:
        engine._warm_entry_estimates()
        aircraft = engine.aircraft[flight['aircraft_id']]
        available, _ = fato_assignment.options(engine, dict(flight, departure_stand=aircraft.stand))
        assert len(available) > 1, 'four shared pads at each end give the departure a choice'
        rehearsed = {id(route) for route, _heading in batches[0]}
        assert all(id(route) in rehearsed for _candidate, route in
                   engine._departure_options(dict(flight, departure_stand=aircraft.stand), False)[0]), \
            'every pair the departure will look at was rehearsed, and the same route objects are kept for it'
        assert len(batches[0]) >= len(available)
    finally:
        engine.pilots = None
        engine.close()


def test_a_first_departure_after_the_warm_up_never_rehearses_in_the_step():
    from types import SimpleNamespace
    from tests.web_live.test_fato_assignment import multi_engine
    engine, flight = multi_engine()
    prepared = {}  # the routes themselves: what Python sees of a C++ route is the same object only while somebody keeps it
    def estimate_many(requests, on_progress=None):
        requests = list(requests)
        prepared.update((id(route), route) for route, _ in requests)
        return [500.] * len(requests)
    engine.pilots = SimpleNamespace(estimate_many=estimate_many,
                                    prepare_entry_estimate=lambda route, heading: id(route) in prepared,
                                    cached_entry_estimate=lambda route, heading: 500. if id(route) in prepared else None,
                                    estimate_to_entry=lambda *args: (_ for _ in ()).throw(AssertionError('a rehearsal inside the day')))
    try:
        engine._warm_entry_estimates()
        aircraft = engine.aircraft[flight['aircraft_id']]
        chosen, route = engine._select_fatos(dict(flight, departure_stand=aircraft.stand), 23460)
        assert engine._meter_arrival_entry(aircraft, chosen, route, 23460), 'metered from the prepared estimate, no wait'
    finally:
        engine.pilots = None
        engine.close()


def test_an_estimate_not_yet_prepared_holds_the_aircraft_one_step_instead_of_the_whole_twin():
    from types import SimpleNamespace
    from tests.web_live.test_fato_assignment import multi_engine
    engine, flight = multi_engine()
    ready = {'now': False}
    asked = []
    def prepare(route, heading):
        asked.append(id(route))
        return ready['now']
    engine.pilots = SimpleNamespace(prepare_entry_estimate=prepare,
                                    cached_entry_estimate=lambda route, heading: 500. if ready['now'] else None,
                                    estimate_to_entry=lambda *args: (_ for _ in ()).throw(AssertionError('a rehearsal inside the day')))
    try:
        aircraft = engine.aircraft[flight['aircraft_id']]
        chosen, route = engine._select_fatos(dict(flight, departure_stand=aircraft.stand), 23460)
        assert engine._meter_arrival_entry(aircraft, chosen, route, 23460) is False
        assert '예측 준비' in aircraft.instruction['reason']
        assert chosen['flight_id'] not in engine._entry_forecasts, 'nothing is booked on a guess'
        ready['now'] = True
        assert engine._meter_arrival_entry(aircraft, chosen, route, 23462) is True
        assert chosen['flight_id'] in engine._entry_forecasts
        assert asked, 'the forecast was asked for, not flown here'
    finally:
        engine.pilots = None
        engine.close()
