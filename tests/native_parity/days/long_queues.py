"""Up to four arrivals wait for one pad for minutes: the order that saves the lowest battery, chosen again and again.

The 32 aircraft of the example day whose first flight goes to one of three vertiports leave their stands one minute apart
instead of over half an hour, and all land on the pad of the plan. Their pilots ask for the landing 15 minutes ahead, so
everybody on the way is in the queue; after 13 minutes the time between two landings grows from 60 to 300 s for ten minutes.
Even so never more than four stand in line for a pad: departures to a pad are metered by the same landing gap.
"""
SCHEDULE = 'example'
PHYSICAL = True
POLICY = {'psu': {'arrival_sequence_policy': 'reserve', 'allocate_fatos': False, 'entry_spacing_s': 60., 'fato_landing_separation_s': 60.},
          'pilot': {'arrival_request_lead_s': 900.}}
MINUTES = 26
PORTS = ('VP015', 'VP009', 'VP011')
TIMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s')
FROM_S, FOR_S, SPACING_S = 780., 600., 300.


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
    arguments['pilots'].policy = dict(POLICY['pilot'])  # day.compose makes the pilots without a policy
    arguments['schedule'] = dict(schedule, flights=[moved.get(f['flight_id'], f) for f in schedule['flights'] if f['aircraft_id'] in kept],
                                 aircraft=[a for a in schedule['aircraft'] if a['aircraft_id'] in kept])
    return arguments


def act(engine, now, note):
    tuning = engine.psu.tuning
    wanted = SPACING_S if FROM_S <= now-engine.opens_s < FROM_S+FOR_S else 60.
    if tuning.landing_separation_s != wanted:
        tuning.landing_separation_s = wanted
        note('landing separation', wanted)
