"""engine/simulation/terminal_reservations.py: who has spoken for the airspace around a landing pad."""
import copy
import math


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 1500 --seconds 20 --keep 200
    #     --call engine.simulation.terminal_reservations:TerminalReservations.{blockers,overlap,acquire,release}
    yield from captured()
    yield from routeless()
    while True:
        yield book(rng) if rng.random() < .8 else remembered(rng)


PAD = (37.5640822, 126.7911739, 42.)


def place(rng, spread, height=None, origin=PAD):
    north, east = rng.uniform(-spread, spread), rng.uniform(-spread, spread)
    if rng.random() < .2:
        north, east = rng.choice((0, 0, 120, 60, -45)), rng.choice((0, 0, 120, 60, -45))
    return (origin[0] + north/111320., origin[1] + east/(111320.*math.cos(math.radians(origin[0]))),
            origin[2] if height is None else rng.choice((height, origin[2] + 45., 87)))


def flown(rng):
    """The phases of a route: out of one pad, into another, or only one of the two."""
    pad, other = place(rng, 250.), place(rng, 250., origin=PAD if rng.random() < .7 else (37.51, 127.04, 60.))
    top, entry = place(rng, 900., rng.uniform(80., 260.), pad), place(rng, 900., rng.uniform(80., 260.), other)
    phases = [('gate_out', [pad, pad]),
              ('takeoff', [pad, (*pad[:2], pad[2] + 30.)]),
              ('climb', [(*pad[:2], pad[2] + 30.), top]),
              ('cruise', [top, entry]),
              ('descent', [entry, place(rng, 200., 90., other), (*other[:2], other[2] + 30.)]),
              ('landing', [(*other[:2], other[2] + 30.), other])]
    if rng.random() < .15:
        dropped = rng.choice((('takeoff', 'climb'), ('descent', 'landing'), ('climb',), ('landing',)))
        phases = [phase for phase in phases if phase[0] not in dropped]
    if rng.random() < .1:
        phases = [(stage, points[:1]) if stage in ('climb', 'descent') else (stage, points) for stage, points in phases]
    return phases


def named(rng, index):
    """A route key as the engine builds them: texts, numbers and keys. Some of these are the same key written differently."""
    base = ('kp2a', 'VP001', 'VP002', 'G1', None, 4, ('fato:VP001:F1', 'WP020'), 'F1', f'R{index}')
    return rng.choice((f'R{index}', base, (base, 'terminal-authority'), (base, 'final-guard', rng.choice((150, 150., 90.5))),
                       (base, 'entry', 150., rng.choice((None, (37.5, 127., 120.)))), ('g', rng.choice((1, 1.))),
                       ('g', rng.choice((0, 0., -0.))), ('g', '1'), ('g', ('1',))))


def book(rng):
    routes = [(named(rng, index), flown(rng)) for index in range(rng.randrange(2, 10))]
    if rng.random() < .3:  # the engine rebuilds a route under its old key
        routes.append((routes[0][0], flown(rng)))
    flights = [dict(flight_id=f'F{index}', origin=rng.choice(('VP001', 'VP001', 'VP002')), destination=rng.choice(('VP001', 'VP002', 'VP002')),
                    departure_fato=rng.choice(('F1', 'F2')), arrival_fato=rng.choice(('F1', 'F2', None)))
               for index in range(rng.randrange(1, 9))]
    if rng.random() < .03:
        del flights[0][rng.choice(sorted(flights[0]))]
    kinds, steps, dispatching = ('departure', 'departure', 'arrival'), [], False
    limits = rng.choice(((4096, 8192), (4096, 8192), (2, 3), (1, 1), (5, 2)))
    for _ in range(rng.randrange(4, 40)):
        flight, route, kind = rng.randrange(len(flights)), rng.randrange(len(routes)), rng.choice(kinds)
        if rng.random() < .7:
            route = flight % len(routes)
        step = rng.choice((
            ('blockers', flight, route, kind), ('blockers', flight, route, kind), ('edited', flight, route, kind),
            ('acquire', flight, route, kind), ('acquire', flight, route, kind), ('acquire', flight, route, kind),
            ('release', f'F{flight}', kind), ('release', f'F{flight}', kind),
            ('overlap', route, kind, rng.randrange(len(routes)), rng.choice(kinds)),
            ('begin',), ('confirm', f'F{flight}', kind), ('confirm', f'F{flight}', kind), ('end',),
            ('set', rng.choice(('enabled', 'assume_mixed_separated', 'assume_distinct_fatos_separated')), rng.random() < .6),
            ('claim', f'F{flight}', kind), ('put', f'X{flight}', kind, route, 'VP001', rng.choice(('F1', 'F2')))))
        # Nobody but acquire, confirm and release touches the claims while departures are dispatched.
        dispatching = step[0] == 'begin' or dispatching and step[0] != 'end'
        if step[0] != 'put' or not dispatching:
            steps.append(step)
    flags = dict(assume_mixed_separated=rng.random() < .4, assume_distinct_fatos_separated=rng.choice((0, 1, False, True)))
    flags = {name: value for name, value in flags.items() if rng.random() < .8}
    return ('book', rng.choice(((120., 45.), (120, 45), (30, 20), (300., 60.))), rng.choice(((), (True,), (1,), (False,))), flags, limits,
            routes, flights, steps)


def remembered(rng):
    """Few questions, asked again and again while claims are written past `acquire`: whoever starts over at another moment
    answers one of them anew too early or too late."""
    routes = [(f'R{index}', flown(rng)) for index in range(rng.randrange(2, 5))]
    routes += [(name, flown(rng)) for name, _ in routes[:2]]
    flights = [dict(flight_id=f'F{index}', origin='VP001', destination='VP002', departure_fato='F1', arrival_fato='F2') for index in range(4)]
    steps = []
    for _ in range(rng.randrange(20, 50)):
        steps.append(rng.choice((
            ('blockers', rng.randrange(4), rng.randrange(len(routes)), 'departure'), ('blockers', rng.randrange(4), 0, 'departure'),
            ('blockers', 0, rng.randrange(len(routes)), 'arrival'), ('blockers', 0, 0, 'departure'),
            ('overlap', rng.randrange(len(routes)), 'departure', rng.randrange(len(routes)), 'departure'),
            ('put', f'X{rng.randrange(6)}', rng.choice(('departure', 'arrival')), rng.randrange(len(routes)), 'VP001', 'F1'))))
    limits = rng.choice(((1, 8192), (2, 8192), (3, 8192), (4, 8192), (4096, 1), (4096, 2), (4096, 3), (3, 4)))
    return 'book', (120., 45.), (), {}, limits, routes, flights, steps


def routeless():
    """A claim somebody wrote without a route: an error, but only when somebody would have to look at its route."""
    for mixed, distinct in ((False, False), (True, False), (False, True), (True, True)):
        for kind, other_kind in (('departure', 'departure'), ('departure', 'arrival'), ('arrival', 'departure'), ('arrival', 'arrival')):
            for port, fato in (('VP001', 'F1'), ('VP001', 'F2'), ('VP002', 'F1')):
                yield 'routeless', dict(assume_mixed_separated=mixed, assume_distinct_fatos_separated=distinct), kind, other_kind, port, fato


def run(case):
    from engine.simulation import mission_phases
    from engine.simulation.terminal_reservations import TerminalReservations

    def phase_of(given):
        return mission_phases.Phase(given['stage'], given['label'], given['points'], given['duration_s'], given['speed_mps'], given['detail'])

    def route_of(given):
        return mission_phases.Route(given['key'], given['phases'], given['arrival'], given['departure'], given.get('flight_model'))

    def answer(call, *arguments, **named):
        try:
            return call(*arguments, **named)
        except Exception as error:
            return 'raised', type(error).__name__, str(error)

    def standing(terminal):
        return [(key, claim['vertiport'], claim['fato'], claim['route'].key) for key, claim in terminal.claims.items()]

    if case[0] == 'routeless':
        _, flags, kind, other_kind, port, fato = case
        terminal = TerminalReservations(120., 45., **flags)
        terminal.claims[('X', other_kind)] = {'vertiport': port, 'fato': fato}
        up = mission_phases.Phase('climb', 'climb', [PAD, (*PAD[:2], PAD[2] + 60.)], 10., 5.)
        flight = dict(flight_id='F', origin='VP001', destination='VP001', departure_fato='F1', arrival_fato='F1')
        return answer(terminal.blockers, flight, mission_phases.Route('R', [up], {}, {}), kind)

    if case[0] != 'book':
        def terminal_of(given):
            terminal = TerminalReservations(*(given[name] for name in ('horizontal_m', 'vertical_m', 'enabled')),
                                            **{name: given[name] for name in ('assume_mixed_separated', 'assume_distinct_fatos_separated')})
            for key, claim in given['claims'].items():
                terminal.claims[key] = claim
            return terminal
        name, arguments, named_ = case
        (terminal, *arguments), named_ = rebuild((arguments, named_), TerminalReservations=terminal_of, Route=route_of, Phase=phase_of)
        return answer(getattr(terminal, name.rpartition('.')[2]), *arguments, **named_), standing(terminal)

    _, distances, enabled, flags, limits, routes, flights, steps = case
    terminal = TerminalReservations(*distances, *enabled, **flags)
    told = [(terminal.blockers_limit, terminal.geometry_limit)]
    terminal.blockers_limit, terminal.geometry_limit = limits
    routes = [mission_phases.Route(key, [mission_phases.Phase(stage, stage, points, 10., 5.) for stage, points in phases], {}, {})
              for key, phases in routes]
    for step, *given in steps:
        if step in ('blockers', 'acquire', 'edited'):
            flight, route, kind = given
            found = answer(getattr(terminal, 'blockers' if step == 'edited' else step), flights[flight], routes[route], kind)
            if step == 'edited' and isinstance(found, list):
                first = copy.deepcopy(found)
                for row in found:
                    row['fato'] = 'edited'
                    row.pop('reason')
                found = first, answer(terminal.blockers, flights[flight], routes[route], kind)
        elif step == 'overlap':
            found = answer(terminal.overlap, routes[given[0]], given[1], routes[given[2]], given[3])
        elif step == 'release':
            found = terminal.release(*given)
        elif step in ('begin', 'confirm', 'end'):
            # While departures were dispatched the reference kept part of each answer. That saved time and changed no answer.
            found = None
            if hasattr(terminal, 'begin_pass'):
                {'begin': terminal.begin_pass, 'confirm': terminal.confirm, 'end': terminal.end_pass}[step](*given)
        elif step == 'set':
            setattr(terminal, *given)
            found = getattr(terminal, given[0])
        elif step == 'put':
            owner, kind, route, port, fato = given
            terminal.claims[(owner, kind)] = {'route': routes[route], 'vertiport': port, 'fato': fato}
            found = len(terminal.claims)
        else:
            held = terminal.claims.get(tuple(given))
            found = held is not None and (held['route'] is terminal.claims[tuple(given)]['route'], held['vertiport'], held['fato'], list(held))
        told.append((step, found, tuple(given) in terminal.claims if step in ('claim', 'release') else None, standing(terminal)))
    return told, (terminal.horizontal_m, terminal.vertical_m, terminal.enabled, terminal.assume_mixed_separated,
                  terminal.assume_distinct_fatos_separated), bool(terminal.claims)
