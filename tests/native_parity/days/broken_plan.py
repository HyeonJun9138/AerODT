"""A plan with faults the engine has to live with: flights that cannot be flown are dropped by name, and the aircraft waits for its next one.

No flight models. Seven aircraft that leave early get, in turn: a path over places that do not exist, a plan row the reader had
already refused (it leaves an empty path beside its text), a flight number nobody knows, a first leg that is missing (the aircraft stands
at the wrong port), a port with no way out of it, that port once more without a path of its own, and a row whose pad is not the one its
path begins at, while a later row has the same path and the right pad.
"""
from copy import deepcopy

SCHEDULE = 'real'
MINUTES = 20


def given(arguments):
    schedule, network = deepcopy(arguments['schedule']), deepcopy(arguments['network'])
    rows = {row['flight_id']: row for row in schedule['flights']}
    leaving = [tail for tail in sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id'])) if len(tail['flights']) > 1]
    nowhere, refused, unknown, stranded, shut, shut_too = leaving[:6]
    rows[nowhere['flights'][0]]['route_path'] = ['no such place', 'nor this one']
    rows[refused['flights'][0]].update(route_error='refused by the reader of the plan', route_path=[])
    unknown['flights'].insert(0, 'no such flight')
    first = rows[stranded['flights'].pop(0)]
    rows[stranded['flights'][0]]['off_block_s'] = first['off_block_s']
    port = rows[shut['flights'][0]]['origin']
    network['links'] = [link for link in network['links'] if not str(link.get('from')).startswith((port, f'fato:{port}:'))]
    rows[shut['flights'][0]]['route_path'] = None
    rows[shut_too['flights'][0]].update(route_path=None)
    # The engine keeps a resolved path under its names alone: the later row resolves it, the first one keeps its refusal.
    place = {row['flight_id']: number for number, row in enumerate(schedule['flights'])}
    layouts = {port['id']: port['layout'] for port in arguments['vertiports'] if port.get('id')}
    for tail in leaving[6:]:
        early = rows[tail['flights'][0]]
        pads = [pad['id'] for pad in layouts[early['origin']]['fatos'] if pad['role'] in ('takeoff', 'both') and pad['id'] != early['departure_fato']]
        if pads and early['route_path'] and early['origin'] != port and any(
                row['route_path'] == early['route_path'] and place[row['flight_id']] > place[early['flight_id']] for row in schedule['flights']):
            early['departure_fato'] = pads[0]
            break
    else:
        raise AssertionError('no two rows of this plan fly the same path')
    arguments.update(schedule=schedule, network=network)
    return arguments
