"""The end of the operator's day, from 20:00: ports fill up for the night while others still have to pass through.

The last aircraft that stays at such a port waits on its stand until everybody has passed (closing_too_soon of rotation_parking.py,
scenario_engine.py 1556-1558). Every aircraft begins where its first flight after 20:00 leaves from. The three that still pass
through VP005 begin 45 minutes late, when the others who stay there for the night are nearly all home.

In one case the two programs are not meant to agree, and it does not come up here: the Python program keeps who is ready during a pass
and asks again only for the aircraft that left (`_dispatch_ready_again`), though its departure can forbid another one its last flight
to such a port. This program asks everybody again. Should a day differ for that reason, this program is right.
"""
SCHEDULE = 'real'
PHYSICAL = False
MINUTES = 80
FROM_S = 20*3600.
PORT, LATER_S = 'VP005', 2700
TIMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s')


def given(arguments):
    schedule = arguments['schedule']
    rows = {f['flight_id']: f for f in schedule['flights'] if f['off_block_s'] >= FROM_S}
    layouts = {port['id']: port.get('layout') or {} for port in arguments['vertiports']}
    fleet, taken = [], set()
    for aircraft in schedule['aircraft']:
        own = [rows[name] for name in aircraft['flights'] if name in rows]
        if not own:
            continue
        if any(flight['destination'] == PORT for flight in own[:-1]):
            own = [dict(flight, **{name: flight[name]+LATER_S for name in TIMES}) for flight in own]
            rows.update((flight['flight_id'], flight) for flight in own)
        home, stand = own[0]['origin'], own[0]['departure_stand']
        free = [gate['id'] for gate in layouts[home].get('gates', ()) if (home, gate['id']) not in taken]
        stand = stand if stand in free or not free else free[0]
        taken.add((home, stand))
        fleet.append(dict(aircraft, home=home, stand=stand, first_off_block_s=own[0]['off_block_s'], flights=[f['flight_id'] for f in own]))
        rows[own[0]['flight_id']] = dict(own[0], departure_stand=stand)
    arguments['schedule'] = dict(schedule, aircraft=fleet, flights=[rows[f['flight_id']] for f in schedule['flights'] if f['flight_id'] in rows],
                                 window=dict(schedule['window'], start_s=int(FROM_S), end_s=schedule['window']['end_s']+LATER_S))
    return arguments
