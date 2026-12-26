"""One order of arrivals for the whole port, and the charge decides: a departure leaves only behind the traffic that flies already.

With the rules as delivered every arrival pad has an order of its own, and nobody comes to the lines that keep a departure behind
an aircraft in the air (scenario_engine.py 2841-2849 and 2879-2881). The aircraft of three ports leave one minute apart, so
some stand, some taxi and some fly to the same port when the next one asks.
"""
SCHEDULE = 'example'
PHYSICAL = True
POLICY = {'psu': {'entry_per_fato': False, 'arrival_sequence_policy': 'reserve', 'entry_spacing_s': 60., 'fato_landing_separation_s': 60.}}
MINUTES = 16
PORTS = ('VP015', 'VP009', 'VP011')
TIMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s')


def given(arguments):
    schedule, first = arguments['schedule'], {}
    for flight in schedule['flights']:
        first.setdefault(flight['aircraft_id'], flight)
    opens, moved = min(f['off_block_s'] for f in first.values()), {}
    for port in PORTS:
        for turn, flight in enumerate(f for f in first.values() if f['destination'] == port):
            earlier = flight['off_block_s']-(opens+60*turn)
            moved[flight['flight_id']] = dict(flight, **{name: flight[name]-earlier for name in TIMES})
    kept = {flight['aircraft_id'] for flight in moved.values()}
    arguments['schedule'] = dict(schedule, flights=[moved.get(f['flight_id'], f) for f in schedule['flights'] if f['aircraft_id'] in kept],
                                 aircraft=[a for a in schedule['aircraft'] if a['aircraft_id'] in kept])
    return arguments
