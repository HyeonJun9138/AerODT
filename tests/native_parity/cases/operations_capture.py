"""A running day handed over for its analysis: `capture` of an engine in Python against RecordsOf of a RunningDay that knows the same."""
import json
from types import SimpleNamespace

STRICT_NUMBERS = True
PORTS = ('VP001', 'VP002', '여의도')


def clock(rng, optional=True):
    if optional and rng.random() < .15:
        return None
    return rng.choice((rng.randrange(20000, 90000), rng.randrange(40000, 180000) / 2 + .25, 0))


def flight(rng, number):
    """A row as the reader of the schedule makes it."""
    port = lambda: rng.choice(PORTS)  # noqa: E731
    row = {'flight_id': f'F{number:03d}', 'aircraft_id': f'A{rng.randrange(6)}', 'scenario_id': 's', 'date': '2026-12-24', 'type_id': 'T',
           'seats': rng.choice((2, 4, 6)), 'seat_class': 4, 'asset_id': 'kp2a', 'passengers': rng.randrange(7), 'load_factor': .75,
           'origin': port(), 'destination': port(), 'origin_name': rng.choice(('잠실', '', 'VP001')), 'destination_name': '용산',
           'departure_stand': 'G1', 'departure_fato': rng.choice(('F1', '')), 'arrival_stand': 'G2', 'arrival_fato': 'F2',
           'off_block_s': clock(rng, False), 'lift_off_s': clock(rng), 'handoff_s': clock(rng), 'touchdown_s': clock(rng), 'in_block_s': clock(rng),
           'turnaround_s': clock(rng), 'airborne_seconds': rng.choice((None, 0., 610., 612.5)), 'block_seconds': rng.choice((None, 900.)),
           'planned_departure_wait_s': rng.choice((0., 12.5, 60.)),
           'planned_arrival_wait_s': rng.choice((0., 7.25)), 'demand_hour': rng.choice((-1, 7, 23)), 'status': rng.choice(('ready', 'arrival_unresolved')),
           'resolved': True, 'route_path': rng.choice((None, ['N1', 'N2'])), 'route_error': None, 'extra': rng.choice(({}, {'비고': 'x'}))}
    if rng.random() < .2:
        row['ferry'] = True
    return row


def cases(rng, count):
    for _ in range(count):
        flights = [flight(rng, number) for number in range(rng.choice((0, 1, 3, 8)))]
        schedule = {'schema_version': 1, 'schedule_id': f'{rng.randrange(10**6):x}', 'name': rng.choice(('', '하루 운항')), 'date': rng.choice(('2026-12-24', '')),
                    'scenario_id': 's', 'content_sha256': '', 'flights': flights, 'aircraft': [], 'vertiports': [],
                    'window': {'start_s': 0, 'end_s': 0, 'seconds': 0., 'start': '', 'end': ''}, 'problems': [], 'problem_count': rng.choice((0, 3))}
        if rng.random() < .5:
            schedule['generation_summary'] = rng.choice(({}, {'policy': {'headway_s': 90.}, 'notes': ['가', None, 1, 2.5, True]}))
        ids = [row['flight_id'] for row in flights] + ['', 'F900']
        aircraft = []
        for number in range(rng.choice((0, 1, 4, 7))):
            battery = None
            if rng.random() < .8:
                state = {'soc_pct': rng.choice((80, 51.25)), 'charge_state': 'idle', 'warnings': ['battery_low'][:rng.randrange(2)]}
                battery = {'flight_id': rng.choice(ids), 'state': state, 'model': {'capacity_kwh': rng.choice((75, 75., 160.)), 'charge_efficiency': .92}}
            aircraft.append({'seat_class': str(rng.choice((2, 4, 6))), 'flight_id': rng.choice(ids), 'hold_s': rng.choice((0., 0, 33.2)),
                             'phase': rng.choice(('parked', 'cruise', 'taxi_out')), 'failed': rng.random() < .1, 'battery': battery})
        vertiports = []
        for name in rng.sample(PORTS, rng.randrange(len(PORTS) + 1)):
            pads = [{'id': f'F{pad}', 'role': rng.choice(('both', 'arrival', None))} for pad in range(rng.randrange(3))]
            vertiports.append({'id': name, 'name': rng.choice(('', '잠실 포트')), 'pads': pads})
        now = {'scenario_id': 's', 'name': rng.choice(('', '오늘')), 'state': rng.choice(('playing', 'finished')), 'time_s': clock(rng, False),
               'opens_s': 24000, 'closes_s': 86400., 'flight_models': rng.random() < .5, 'aircraft': aircraft, 'vertiports': vertiports,
               'events': [{'kind': rng.choice(('hold', 'touchdown')), 'flight_id': rng.choice(ids), 'time_s': clock(rng, False), 'event_sequence': index + 1,
                           'blockers': ['F001'], 'energy': {'soc_pct': 80.5}} for index in range(rng.randrange(6))]}
        yield schedule, now


class StandInEngine:
    """What `capture` asks of an engine."""

    def __init__(self, now):
        self.time_s, self.opens_s, self.closes_s, self.pilots, self.events = now['time_s'], now['opens_s'], now['closes_s'], now['flight_models'], now['events']
        self.aircraft = {}
        for index, row in enumerate(now['aircraft']):
            one = SimpleNamespace(seat_class=int(row['seat_class']), flight={'flight_id': row['flight_id']} if row['flight_id'] else None,
                                  hold_seconds=row['hold_s'], phase=row['phase'], failed=row['failed'])
            if row['battery']:
                one.energy = SimpleNamespace(flight_id=row['battery']['flight_id'], profile=row['battery']['model'],
                                             snapshot=lambda state=row['battery']['state']: dict(state))
            self.aircraft[f'A{index}'] = one
        self._vertiports = {row['id']: {'name': row['name'], 'layout': {'fatos': row['pads']}} for row in now['vertiports']}

    def _layout(self, vertiport_id):
        return self._vertiports[vertiport_id]['layout']


def run(case):
    from solutions.aam.integrated_operations.mission import operations_analysis
    schedule, now = case
    if hasattr(operations_analysis, '_native'):
        from foundation.native import load
        source = load('operations_capture').captured(schedule, now)
    else:
        source = operations_analysis.capture(StandInEngine(now), schedule, now['scenario_id'], now['name'], now['state'])
    return source, json.dumps(source)
