"""engine/simulation/rotation_parking.py: does every aircraft find a stand at the end of the day, and which last flights to omit if not.

A case is one day (rows as the reader makes them, with the members these functions read and one they do not) and the ports.
Mostly a few aircraft too many end at one port; in a `tangled` day hardly a stand is free anywhere, so that the flight left out
first decides what has to follow. No flight number occurs twice: the reader refuses that. `connections`,
`balance_parking` and the three questions of the running engine are still Python and not asked here.
"""

NAMES = ('VP001', 'VP002', 'VP003', 'VP010', '여의도')


def cases(rng, count):
    for schedule, ports in captured():  # noqa: F821  (compare.py gives it: the real day)
        yield schedule, ports
        for index, port in enumerate(ports):  # one deck with one to four stands less
            gates = port['layout']['gates']
            smaller = dict(port, layout=dict(gates=gates[:max(0, len(gates)-index % 4-1)]))
            yield schedule, [smaller if other is port else other for other in ports]
    while True:
        yield rng.choice((day, day, day, tangled))(rng)


def day(rng):
    names = rng.sample(NAMES, rng.choice((2, 3, 3, 4, 5)))
    rows, fleet, ending = [], [], {}
    for index in range(rng.choice((1, 2, 4, 6, 9, 14))):
        here = home = rng.choice(names)
        legs, clock = [], rng.choice((23400, 23400, 23400.5, rng.randrange(21600, 40000)))
        for _ in range(rng.choice((0, 1, 1, 2, 2, 3, 5))):
            there = rng.choice([name for name in names if name != here] if rng.random() < .97 else names)
            identifier = f'FPL{len(rows)+1:06d}'
            rows.append(dict(flight_id=identifier, aircraft_id=f'UAM{index:04d}', origin=here if rng.random() < .97 else rng.choice(names),
                             destination=there, resolved=rng.random() < .8, off_block_s=clock, note=rng.random()))
            legs.append(identifier)
            here, clock = there, clock+rng.choice((0, 600, 1800, 1800, rng.uniform(500., 4000.)))
        fleet.append(dict(aircraft_id=f'UAM{index:04d}', home=home, seats=4, flights=legs))
        ending[here] = ending.get(here, 0)+1
    order = rng.random()
    if order < .5:
        rows.sort(key=lambda row: (row['off_block_s'], row['flight_id']))
    if rng.random() < .1:
        rng.shuffle(fleet)
    schedule = dict(schedule_id='S1', flights=rows, aircraft=fleet, window=dict(start_s=0.))
    if rng.random() < .1:
        schedule['planning_exclusions'] = [dict(code='earlier')]
    ports = []
    short = rng.choice((0, 0, 1, 1, 1, 2, 2, 3, 4))
    for name in names if rng.random() < .97 else names[1:]:
        room = max(0, ending.get(name, 0)+rng.choice((0, 0, 1, 1, 2, 5)))
        while short and room > ending.get(name, 0)-3 and room and rng.random() < .8:
            taken = min(short, max(1, room-ending.get(name, 0)+1), room)
            room, short = room-taken, short-1
        ports.append(dict(id=name, name=name+' 포트', layout={'gates': [{'id': f'G{stand}'} for stand in range(room)], 'fatos': []}))
    change = rng.random()
    if change < .03:
        ports.append(rng.choice((dict(id='VP777'), dict(id='VP778', layout=None), dict(id='VP779', layout={}), dict(id='VP780', layout={'gates': None}),
                                 dict(id='VP781', layout={'gates': []}))))
    elif change < .05 and ports:
        ports[0] = rng.choice((dict(id=ports[0]['id']), dict(id=ports[0]['id'], layout={'gates': None}), dict(ports[0], layout=dict(gates=[]))))
    elif change < .07 and fleet:
        rng.choice(fleet)['flights'].append('FPL999999')
    elif change < .08 and ports:
        ports.append(dict(ports[0], layout={'gates': [{'id': 'G1'}]}))
    return schedule, ports


def tangled(rng):
    names = rng.sample(NAMES, rng.choice((3, 4, 4, 5)))
    rows, fleet, ending = [], [], dict.fromkeys(names, 0)
    for index in range(rng.choice((5, 7, 9, 12))):
        here = home = rng.choice(names)
        legs = []
        for _ in range(rng.choice((0, 1, 1, 1, 2, 2))):
            there = rng.choice([name for name in names if name != here])
            legs.append(f'FPL{len(rows)+1:06d}')
            rows.append(dict(flight_id=legs[-1], aircraft_id=f'UAM{index:04d}', origin=here if rng.random() < .9 else rng.choice(names),
                             destination=there, resolved=rng.random() < .5, off_block_s=rng.choice((25200, 25200, 27000)), note=0.))
            here = there
        fleet.append(dict(aircraft_id=f'UAM{index:04d}', home=home, seats=4, flights=legs))
        ending[here] += 1
    rng.shuffle(fleet)
    busy = [name for name in names if ending[name]]
    room = dict(ending)
    for name in rng.sample(busy, min(len(busy), rng.choice((1, 1, 2, 2, 3)))):
        room[name] -= 1
    for name in rng.sample(names, rng.choice((1, 1, 2))):
        room[name] += rng.choice((1, 1, 2))
    ports = [dict(id=name, name=name, layout={'gates': [{'id': f'G{stand}'} for stand in range(room[name])]}) for name in names]
    return dict(schedule_id='S1', flights=rows, aircraft=fleet, window=dict(start_s=0.)), ports


def run(case):
    from engine.simulation import rotation_parking
    schedule, ports = case
    answers = []
    try:
        plan = rotation_parking.fit_parking(schedule, ports)
    except Exception as error:
        answers.append((type(error).__name__, str(error)))
    else:
        if plan is schedule:
            answers.append('fits')
        else:
            own = {id(row): index for index, row in enumerate(schedule['flights'])}
            answers.append((list(plan), type(plan['flights']).__name__, [own.get(id(row)) for row in plan['flights']], plan['aircraft'],
                            [row is before for row, before in zip(plan['aircraft'], schedule['aircraft'])], plan['planning_exclusions'],
                            [plan[name] is value for name, value in schedule.items()]))
    try:
        answers.append(rotation_parking.require_parking(schedule, ports))
    except Exception as error:
        answers.append((type(error).__name__, str(error)))
    return answers
