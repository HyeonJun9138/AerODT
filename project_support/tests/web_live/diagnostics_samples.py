def plan(flight='F', aircraft='A', **values):
    return {**dict(flight_id=flight, aircraft_id=aircraft, origin='V1', destination='V2',
                off_block_s=0, departure_fato='F1', arrival_fato='F2', seats=6), **values}


def event(kind, at, flight='F', **values):
    return dict(flight_id=flight, kind=kind, time_s=at, **values)


def decision(at, outcome='hold', node='terminal_departure', **values):
    return event('psu_decision', at, node=node, outcome=outcome,
                 vertiport='V1' if node.endswith('departure') else 'V2', fato='F1', **values)


def source(events=(), plans=None, now=100):
    return dict(schema_version=1, meta=dict(scenario_id='s', schedule_id='p', observed_s=now,
                start_s=0, state='playing', engine='native'),
                plans=plans if plans is not None else [plan()], events=list(events), active={},
                facilities={'V1': '출발', 'V2': '도착'})
