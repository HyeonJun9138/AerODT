"""engine/simulation/holding_queue.py: waiting bays around a landing pad and who may fly to them.

A reservation lists the names that were written later in one fixed order now, not in the order of writing: `written`
leaves the order out. Every claim here has the eight names `reserve` gives it, as every claim in a flown day.
"""
import math


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 1500 --seconds 20 --keep 400
    #     --call engine.simulation.holding_queue:HoldingQueue.transfer_clear engine.simulation.holding_queue:HoldingQueue.conflicts
    yield from captured()
    yield from edges()
    kinds = (geometry, bays, heights, survey, paused, passing, passing, screen, screen, screen, script, script)
    exact = (limits, limits, limits, leaving, turns, corners, moves, moves, skyline)
    while True:
        yield rng.choice(rng.choice((kinds, exact)))(rng)


# ---- inputs -----------------------------------------------------------------------------------------------------------

ANCHOR = (37.5640822, 126.7911739, 42.)


def offset(origin, north, east, up=0.):
    return (origin[0] + north/111320., origin[1] + east/(111320.*math.cos(math.radians(origin[0]))), origin[2] + up)


def near(rng, spread, origin=ANCHOR, heights=80.):
    up = rng.choice((0., 0., rng.uniform(-heights, heights)))
    if rng.random() < .15:  # whole metres and equal coordinates, where comparisons tie
        return offset(origin, rng.choice((-240, -120, 0, 0, 120, 240)), rng.choice((-240, -120, 0, 0, 120, 240)), rng.choice((-45, 0, 0, 45)))
    return offset(origin, rng.uniform(-spread, spread), rng.uniform(-spread, spread), up)


def separation(rng):
    return rng.choice(((120., 45.), (120, 45), (150., 30.), (30., 20.), (120., 45.)))


def velocity(rng):
    return rng.choice(((0., 0., 0.), (0, 0, 0), (.5, -.4, .1), (.99, 0., .29), (1.2, 0., 0.), (0., 0., .4),
                       tuple(rng.uniform(-30, 30) for _ in range(2)) + (rng.uniform(-3, 3),)))


def geometry(rng):
    a, b = near(rng, 400.), near(rng, 400.)
    if rng.random() < .1:
        b = a
    local = [tuple(rng.choice((0., rng.uniform(-200, 200), 45., -45.)) for _ in range(3)) for _ in range(2)]
    low = rng.choice((rng.uniform(-100, 100), local[0][2], local[1][2]))
    return 'geometry', a, b, near(rng, 300.), separation(rng), local, low, low + rng.choice((0., 90., rng.uniform(-20, 150)))


def bays(rng):
    anchor = near(rng, 3000.)
    inbound = rng.choice((anchor, near(rng, 2000.), near(rng, .4, anchor), offset(anchor, 0., 1000.), offset(anchor, -500., 0.)))
    horizontal, vertical = rng.choice((separation(rng), (rng.uniform(100., 400.), rng.uniform(20., 90.))))
    rank = rng.choice((1, 1, 2, 3, 6, 7, 11, 0, -2, True, False, 2.0, 1.9, .5, '3', 'x', None))
    return 'bays', anchor, inbound, horizontal, vertical, rank


def ground(rng, origin=ANCHOR):
    """A small city: a slope, some towers, and places nobody surveyed."""
    towers = [(near(rng, 500., origin)[:2], rng.uniform(10., 150.), rng.uniform(20., 260.)) for _ in range(rng.choice((0, 0, 1, 3, 8)))]
    holes = [(near(rng, 600., origin)[:2], rng.uniform(20., 200.)) for _ in range(rng.choice((0, 0, 0, 1)))]
    return dict(base=origin[2] - rng.choice((0., 10., 30., 120.)), slope=rng.choice((0., rng.uniform(-.02, .02))), towers=towers, holes=holes)


def floor_of(city, asked):
    def floor(latitude, longitude, radius, **options):
        asked.append((latitude, longitude, radius, options))
        def apart(place):
            return math.hypot((latitude-place[0])*111320., (longitude-place[1])*111320.*math.cos(math.radians(latitude)))
        if any(apart(place) < width for place, width in city['holes']):
            return math.inf
        height = city['base'] + (latitude-ANCHOR[0])*111320.*city['slope'] + options.get('open_ground_margin_m', 0.)
        return max([height] + [city['base']+top for place, width, top in city['towers'] if apart(place) < width+radius])
    return floor


def heights(rng):
    fixed = near(rng, 1200., heights=300.)
    bay = rng.choice((fixed, near(rng, 1200.), near(rng, 30., fixed), offset(fixed, 50., 0.), offset(fixed, 0., 100., 40.)))
    return 'heights', fixed, bay, ground(rng, fixed), rng.choice((15., 30, 60.))


def survey(rng):
    anchor = near(rng, 3000.)
    entry, rejoin = near(rng, 1800., anchor, 260.), near(rng, 700., anchor, 160.)
    if rng.random() < .2:
        entry = rejoin = anchor
    inner = rng.choice((120., 180., 240, rng.uniform(100., 400.)))
    outer = rng.choice((inner, 360., rng.uniform(200., 600.)))
    return ('survey', anchor, entry, rejoin, inner, outer, rng.choice((15., 30., 60)), ground(rng, anchor),
            [rng.choice((1, 1, 2, 3, 6, 7, 12)) for _ in range(3)])


def claim(rng, owner, origin=ANCHOR, spread=400.):
    """A claim as the engine leaves it somewhere on the way into or out of a bay."""
    state = rng.choice(('assigned', 'enroute', 'holding', 'moving', 'moving', 'returning', 'returning', 'blocked', 'rejoined'))
    given = dict(owner=owner, port='VP001', slot=f'VP001/F1/{owner}', target=near(rng, spread, origin), rejoin=near(rng, spread, origin),
                 state=state, assigned_s=rng.choice((0., 24000, rng.uniform(0., 600.))), move_start=None)
    if rng.random() < .5:
        given['move_start'] = near(rng, spread, origin)
    if rng.random() < .4:
        given['movement_target'] = rng.choice((given['rejoin'], given['target'], near(rng, 300., origin)))
    if state in ('moving', 'returning') and rng.random() < .6:
        given['return_hold'] = near(rng, 300., origin)
    if rng.random() < .3:
        given.update(planned_route=True, direct=rng.random() < .5)
    if rng.random() < .2:
        given['settled_target'] = near(rng, 20., given['target'])
    if rng.random() < .2:
        given.update(via=near(rng, 200., origin), retry_s=rng.uniform(0., 900.))
    if rng.random() < .3:
        given['final_gate'] = rng.random() < .5
    return given


def seen(rng, owner, claims, spread=400.):
    held = claims.get(owner, {})
    place = near(rng, rng.choice((150., spread, spread, 3000., 20000.)))
    if rng.random() < .5 and (held.get('return_hold') or held.get('target')):
        # Where a paused return stands: at its stop, a few metres beside it or still braking past it.
        place = near(rng, rng.choice((.1, 3., 7.9, 30.)), held.get('return_hold') or held['target'], 2.9)
    row = dict(owner=owner, position=place, velocity=velocity(rng))
    if rng.random() < .1:
        del row['velocity']
    return row


def standing(rng):
    return rng.choice(((0., 0., 0.), (0, 0, 0), (.5, -.4, .1), velocity(rng)))


def paused(rng):
    """Two claims on a common entry; one of them stands still on its way back."""
    entry = near(rng, 60.)
    first, second = claim(rng, 'A', entry), claim(rng, 'B', entry)
    stop = near(rng, 420., entry, 40.)
    first.update(state='returning', return_hold=stop, rejoin=entry)
    second['rejoin'] = rng.choice((entry, entry, near(rng, 100., entry)))
    second['state'] = rng.choice(('returning', 'returning', 'returning', 'blocked', 'holding', 'enroute'))
    if rng.random() < .5:
        second['assigned_s'] = first['assigned_s']
    leader = dict(owner='A', position=near(rng, rng.choice((.1, .1, 3., 12.)), stop, 2.9), velocity=standing(rng))
    # Beside the way the leader still has to fly, or anywhere.
    along, side, exit_m = rng.uniform(-.2, 1.2), rng.uniform(-130., 130.), rng.uniform(100., 200.)
    north, east = (entry[0]-stop[0])*111320., (entry[1]-stop[1])*111320.*math.cos(math.radians(stop[0]))
    length = math.hypot(north, east) or 1.
    beside = offset(stop, north*along - east/length*side, east*along + north/length*side, rng.choice((0., rng.uniform(-30, 30))))
    follower = dict(owner='B', position=rng.choice((beside, beside, beside, leader['position'], near(rng, 260., entry, 40.))), velocity=standing(rng))
    position = rng.choice((follower['position'], follower['position'], near(rng, 7., follower['position'], 2.9), near(rng, 200., entry)))
    away = math.copysign(exit_m, side)
    target = rng.choice((offset(position, -east/length*away, north/length*away, rng.choice((0., 0., .9, 1.1))),
                         near(rng, rng.choice((60., 180., 400.)), position, rng.choice((.9, 60.)))))
    if rng.random() < .04:
        del first['return_hold']
    if rng.random() < .04:
        del leader['velocity']
    return ('paused', rng.choice((second, second, second, second, None, {})), rng.choice((follower, follower, follower, None)), first, leader,
            position, target, *separation(rng))


def passing(rng):
    """The follower's transfer past the leader that stands still on its way back."""
    _, own, own_seen, first, leader, position, target, horizontal, vertical = paused(rng)
    claims, traffic = {'A': first}, [leader]
    if own:
        claims['B'] = own
    if own_seen:
        traffic.append(own_seen)
    if rng.random() < .3:
        claims['C'] = claim(rng, 'C', spread=800.)
        traffic.append(seen(rng, 'C', claims, 800.))
    rng.shuffle(traffic)
    if own and rng.random() < .3:
        target = own.get('rejoin', target)
    return 'screen', 'B', claims, position, target, traffic, horizontal, vertical, rng.choice((35., 10.))


def screen(rng):
    """A transfer among claims and observed traffic."""
    owners = ['own', *(f'F{index}' for index in range(rng.randrange(0, 9)))]
    spread = rng.choice((200., 400., 800.))
    claims = {owner: claim(rng, owner, spread=spread) for owner in owners if rng.random() < .6}
    traffic = [seen(rng, owner, claims, spread) for owner in owners if rng.random() < .8]
    rng.shuffle(traffic)
    position = near(rng, 200.)
    own = next((row for row in traffic if row['owner'] == 'own'), None)
    if own and rng.random() < .7:
        position = rng.choice((own['position'], near(rng, 7., own['position'], 2.9)))
    target = near(rng, rng.choice((60., 180., 300., 1200.)), position, rng.choice((.9, 60.)))
    if 'own' in claims and rng.random() < .3:
        target = claims['own'].get('rejoin', target)
    if traffic and rng.random() < .03:
        traffic = [dict(owner='F99', velocity=(0., 0., 0.))] if rng.random() < .5 else [dict(position=position)]
    return 'screen', 'own', claims, position, target, traffic, *separation(rng), rng.choice((35., 10., 0, 30.))


def script(rng):
    """The life of a queue: claims come, move with their rank, are written to by the engine, and go."""
    steps, owners = [], [f'F{index}' for index in range(rng.randrange(1, 7))]
    horizontal, vertical = separation(rng)
    for _ in range(rng.randrange(3, 22)):
        owner = rng.choice(owners)
        refused = [rng.random() < .3 for _ in range(4)]
        candidates = [(f'VP001/F1/Q{rng.randrange(1, 4)}-S{index}', near(rng, 700.)) for index in range(rng.randrange(0, 6))]
        if rng.random() < .3:
            candidates = [(name, list(point)) for name, point in candidates]
        rejoin, now = near(rng, 60.), rng.choice((24000, rng.uniform(20000., 30000.)))
        steps.append(rng.choice((
            ('reserve', owner, 'VP001', candidates, rejoin, now, horizontal, vertical, refused),
            ('reserve', owner, 'VP002', candidates, list(rejoin), now, horizontal, vertical, refused),
            ('retarget', owner, 'VP001', candidates, rejoin, now, horizontal, vertical, refused),
            ('retarget again', owner, rejoin, now, horizontal, vertical, refused),
            ('reserve_free', owner, 'VP001', f'VP001/F2/{owner}', list(near(rng, 700.)), rejoin, now),
            ('conflicts', near(rng, 700.), list(rejoin), horizontal, vertical, rng.sample([*owners, 'absent'], rng.randrange(0, len(owners)+1))),
            ('unblocked', candidates, rejoin, horizontal, vertical, rng.sample([*owners, 'absent'], rng.randrange(0, len(owners)+1))),
            ('release', owner),
            ('write', owner, 'state', rng.choice(('enroute', 'holding', 'moving', 'returning', 'blocked', 'rejoined'))),
            ('write', owner, rng.choice(('direct', 'final_gate')), rng.random() < .7),
            ('write', owner, rng.choice(('planned_route', 'manual', 'bay_passed')), True),
            ('write', owner, rng.choice(('movement_target', 'settled_target', 'return_hold', 'via', 'move_start')), near(rng, 300.)),
            ('write', owner, 'retry_s', now + 2.),
            ('drop', owner, rng.choice(('return_hold', 'settled_target', 'via', 'movement_target', 'direct', 'manual'))),
            ('setdefault', owner, 'return_hold', near(rng, 300.)),
            ('put', owner, claim(rng, owner)),
            ('screen', owner, near(rng, 300.), near(rng, 300.), [seen(rng, other, {}) for other in owners], horizontal, vertical, 35.),
            ('read', owner),
        )))
    return 'script', steps


# ---- exact numbers: on a limit, just before it and just behind it --------------------------------------------------------

def exactly(metres):
    """The degrees that are so many metres to the last bit, where there are such (not for 30, 60 and 110)."""
    first = metres/111320.
    return next((degrees for degrees in (first, math.nextafter(first, math.inf), math.nextafter(first, -math.inf))
                 if degrees*111320. == metres), first)


def at(north, east, up=0.):
    """A place seen from (0, 0, 0): there the flat projection rounds nothing."""
    return exactly(north), exactly(east), up


VIEWS = tuple((swapped, first, second) for swapped in (False, True) for first in (1., -1.) for second in (1., -1.))


def turned(view):
    """(metres, place) of a scene that looks north, east, south or west: how far across, how far ahead, how far up."""
    swapped, first, second = view

    def metres(across, ahead, up=0.):
        north, east = (ahead, across) if swapped else (across, ahead)
        return north*first, east*second, up
    return metres, lambda across, ahead, up=0.: at(*metres(across, ahead, up))


ACROSS = (0., 0., 50., -100., 100., 110., 130., -150., 181.)
AHEAD = (-200., -110., -100., -50., -40., -20., -20., -10., 0., 0., 3., 4.6, 12., 50., 100., 150., 300.)
HEIGHTS = (0., 0., 0., 0., 1., -20., 20., 44., -44., 45., -45., 46., -46., 50., -50., 90., -90.)
CLIMBS = (0., 0., 0., 0., .5, 1., -1., 1.01, -1.01, 20., -20., 45., -45., 90.)
DRIFTS = ((0., 0., 0.), (0., 0., 0.), (0., 0., 0.), None, (1., 0., 0.), (0., 1., 0.), (.6, .8, 0.), (1.01, 0., 0.), (0., 1.5, 0.), (0., 0., .3),
          (0., 0., -.3), (0., 0., .31), (0., 0., .3001), (0., -.005, 0.), (0., -.0050025, 0.), (0., -.03, 0.), (0., 0., 4.6), (0., 0., -4.6),
          (0., 0., 4.5), (0., 0., -4.5), (0., -20., 0.), (0., 20., 0.), (20., 0., 0.), (-20., -5., .3))


def bay(owner, target, rejoin, state='holding', **more):
    return dict(owner=owner, port='VP001', slot=owner, target=target, rejoin=rejoin, state=state, assigned_s=0., move_start=None, **more)


def limits(rng):
    """Transfers from (0, 0, 0) past one other aircraft or bay, everything on a grid whose steps are the limits of the screen."""
    return 'screens', [limit(rng) for _ in range(16)]


def limit(rng):
    metres, place = turned(rng.choice(VIEWS))
    horizontal, vertical = rng.choice(((100., 45.), (100., 45.), (100, 45), (80., 30.)))
    other = place(0., rng.choice((20., 50., 80., 80., 90., 90., 99.95, 100., 100., 100.05, 130., 150., 200., 200.1, 250.)), rng.choice(HEIGHTS))
    target = place(rng.choice(ACROSS), rng.choice(AHEAD), rng.choice(CLIMBS))

    def anywhere():
        return place(rng.choice(ACROSS), rng.choice((*AHEAD, 80., 80., 200.)), rng.choice(HEIGHTS))
    claims, traffic, seen_too = {}, [], rng.random()
    if seen_too < .7:
        traffic.append(dict(owner='B', position=other))
        drift = rng.choice(DRIFTS)
        if drift:
            traffic[0]['velocity'] = metres(*drift)
    if seen_too > .4:
        state = rng.choice(('holding', 'moving', 'moving', 'returning', 'returning', 'blocked'))
        far = place(0., 2000.)
        claims['B'] = bay('B', other if seen_too >= .7 else rng.choice((far, far, anywhere())), rng.choice((far, anywhere())), state)
        if rng.random() < .3:
            claims['B']['movement_target'] = anywhere()
        if rng.random() < .3:
            claims['B']['return_hold'] = rng.choice((other, anywhere()))
    if rng.random() < .3:
        claims['A'] = bay('A', target, anywhere(), rng.choice(('holding', 'returning')))
    if rng.random() < .3:
        traffic.insert(rng.randrange(len(traffic)+1), dict(owner='A', position=(0., 0., 0.), velocity=(0., 0., 0.)))
    return 'A', claims, (0., 0., 0.), target, traffic, horizontal, vertical, 10.


# A follower stands at (0, 0, 0), a leader stands on its way back, and the way it still has to fly passes beside the follower. It may go.
MAY_GO = dict(spacing=(100., 45.), beside=66., leg=(0., 40.), away=(0., -100.), climb=0., stop=(0., 0., 0.), speed=(0., 0., 0.), off=(0., 0., 0.),
              state='returning', entry=(0., 0., 0.), names='AB', claimed=(0., 0.), known=True)
SHIFTS = ((8., 0., 0.), (-7.99, 0., 0.), (8.2, 0., 0.), (0., 8.004, 0.), (0., 0., 3.), (0., 0., -3.), (0., 0., 2.99), (0., 0., 3.2), (0., 0., -3.002))
OTHERWISE = dict(
    spacing=((150., 45.), (100, 45), (120., 30.)), beside=(100., 99.5, 100.5, 0., 32., -66.),
    leg=((0., 1.), (0., 1.2), (0., .9), (0., 0.), (-32., 32.), (20., 40.), (-40., -20.), (40., 20.), (-20., -40.), (-100., 100.), (100., -20.)),
    away=((0., -181.), (0., -181.5), (0., -180.5), (0., -181.0005), (0., -226.), (0., -226.2), (0., -225.5), (150., 0.), (-150., 0.), (150., .01),
          (-150., -.01), (150., -10.), (-150., -10.), (0., -44.), (0., -43.5), (0., -44.5), (0., 100.), (0., 0.), (128., 128.)),
    climb=(1., -1., 1.01, -1.01, .5, -1.6), stop=SHIFTS, off=SHIFTS,
    speed=(None, (1., 0., 0.), (.6, .8, 0.), (.99, 0., .29), (0., 0., .3), (0., 0., -.3), (0., 0., .31), (0., 0., .3002), (1.01, 0., 0.),
           (0., -1.5, 0.)),
    state=('blocked', 'moving', 'holding', 'assigned', 'enroute', 'rejoined'), names=('BA', 'AA'),
    claimed=((1., 0.), (0., 1.), (None, 0.), (5., None)),
    entry=((100., 0., 0.), (99.5, 0., 0.), (0., 0., 45.), (0., 0., -44.9), (0., 300., 0.)), known=(False,))
# Two that only count together: how far a follower may go when aircraft keep more than 120 m, and that a metre of climb is no part of it; the way
# back ends before it passes the follower, or begins behind it; the follower is nearer to its entry, which is not the leader's.
TOGETHER = ([dict(spacing=(150., 45.), away=(0., -metres)) for metres in (226., 226.0005, 226.2, 225.5, 230.)] +
            [dict(away=(0., -181.), climb=1.), dict(away=(0., -181.), climb=-1.), dict(spacing=(150., 45.), away=(0., -226.), climb=1.)] +
            [dict(leg=(20., 40.), away=(150., -10.)), dict(leg=(-40., -20.), away=(-150., -10.)), dict(leg=(40., 20.), away=(150., -10.))] +
            [dict(leg=(-150., -50.), beside=50., away=(100., ahead)) for ahead in (100., 100.5, 99.5)] +
            [dict(leg=(50., 150.), beside=50., away=(-100., ahead)) for ahead in (100., 100.5, 99.5)] +
            [dict(leg=(-100., 100.), entry=entry) for entry in ((0., 0., 0.), (-100., -100., 0.), (0., -100.5, 0.), (0., -99.5, 0.),
                                                                (-50., -50., 45.), (-50., -50., -45.), (-50., -50., 44.9))])


def exit_of(view, changes):
    """The follower's exit with some things changed."""
    metres, place = turned(view)
    now = {**MAY_GO, **changes}
    (first, last), beside, (leader, follower) = now['leg'], now['beside'], now['names']
    stands, entry = place(first, beside), place(last, beside)
    given = bay(leader, place(0., 2000.), entry, 'returning', return_hold=place(first + now['stop'][0], beside + now['stop'][1], now['stop'][2]))
    own = bay(follower, place(0., -2000.), place(last + now['entry'][0], beside + now['entry'][1], now['entry'][2]), now['state'])
    for held, since in zip((given, own), now['claimed']):
        held['assigned_s'] = since
        if since is None:
            del held['assigned_s']
    seen_leader = dict(owner=leader, position=stands, velocity=metres(*(now['speed'] or (0., 0., 0.))))
    if now['speed'] is None:
        del seen_leader['velocity']
    seen_own = dict(owner=follower, position=place(*now['off']), velocity=(0., 0., 0.)) if now['known'] else None
    return own, seen_own, given, seen_leader, (0., 0., 0.), place(*now['away'], now['climb']), *now['spacing']


def exits():
    """The follower may go, but for one thing that lies on a limit or just past it: all of them, from every side."""
    changes = [{}, *TOGETHER, *({name: value} for name, values in OTHERWISE.items() for value in values)]
    for view in VIEWS:
        for start in range(0, len(changes), 16):
            yield 'pauses', [exit_of(view, change) for change in changes[start:start+16]]


# Another aircraft or a bay is nearer than the separation already: the own one may leave it, and only that.
MAY_LEAVE = dict(ahead=90., up=0., away=(0., -100.), climb=0., speed=(0., 0., 0.))
AT_THE_EDGE = dict(
    ahead=(100., 99.95, 100.05, 20., 0., 200., 200.001, 200.002), up=(1., 44., -44., 44.9995, -44.9995, 45., -45., 46., -46.),
    away=((0., -20.), (0., -19.5), (0., -20.5), (0., 0.), (50., 0.), (100., 0.), (200., 1.), (200., 20.), (0., 200.), (0., 100.),
          # A way across that comes 5 cm nearer to the last bit, 5.0025 cm, 4.95 cm and 30 cm.
          (200., 6.669445924167), (200., 6.671114468), (200., 6.63598723916), (200., 16.370887)),
    climb=(1., -1., 1.01, -1.01, 1.4, 20., -20.), speed=(*DRIFTS, (1.0005, 0., 0.), (0., 0., .30015), (0., 0., -.30015)))
MEETING = [dict(ahead=100., away=(100., 0.), speed=None), dict(up=-45., away=(50., 0.), speed=None), dict(up=-45., away=(50., 0.)),
           dict(up=45., away=(50., 0.), speed=None), dict(up=-44.9995, away=(50., 0.)), dict(up=44.9995, away=(50., 0.)),
           dict(ahead=100., away=(100., 0.)), dict(ahead=100., away=(200., 1.)), dict(ahead=100., away=(200., 20.)), dict(up=-44.9995, climb=20.),
           dict(up=44.9995, climb=-20.), dict(up=45., climb=.5), dict(up=-45., climb=-.5), dict(up=45., climb=20.), dict(up=46., climb=20.),
           dict(up=90., climb=45.), dict(up=90., climb=44.9), dict(up=-90., climb=-45.), dict(up=50., climb=20., away=(0., -200.)),
           dict(up=90., speed=(0., 0., -4.5)), dict(up=90., speed=(0., 0., -4.6)), dict(up=-90., speed=(0., 0., 4.6)), dict(ahead=20., up=20.),
           dict(ahead=99.95, up=20.), dict(ahead=250., speed=(0., -20., 0.)), dict(ahead=250., speed=(0., -5., 0.), away=(0., 0.)),
           dict(ahead=250., speed=(0., -15., 0.), away=(0., 0.)), dict(ahead=150., away=(0., 100.)), dict(ahead=150., away=(0., 50.))]


# The other one is far away now, but its way is not, or the own transfer climbs to it: own transfer, the other now and ten seconds later.
FROM_AFAR = (((0., 50., 0.), (0., -600., 0.), (0., 600., 0.)), ((0., 50., 0.), (0., -600., 0.), (0., 100., 0.)),
             ((0., 50., 0.), (0., -600., 0.), (0., -100., 0.)), ((0., 50., 0.), (0., -600., 0.), (0., -100.5, 0.)),
             ((0., 50., 0.), (99.5, -600., 0.), (99.5, 600., 0.)), ((0., 50., 0.), (100., -600., 0.), (100., 600., 0.)),
             ((100., 0., 0.), (150., 150., 0.), (150., -150., 0.)), ((100., 0., 0.), (200., 200., 0.), (200., -200., 0.)),
             ((0., 50., 300.), (0., 500., 300.), (0., -500., 300.)), ((0., 50., 300.), (0., 500., 400.), (0., -500., 400.)))
ABOVE = (((0., 50., 300.), (0., 100., 300.)), ((0., 50., -300.), (0., 100., -300.)), ((0., 300., 300.), (0., 390., 300.)),
         ((0., 300., -300.), (0., 390., -300.)), ((0., 300., 300.), (0., 0., 200.)), ((0., 300., 300.), (0., 200., 200.)))


def far():
    """All of them from every side; what stands still once as an aircraft and once as a bay."""
    scenes = []
    for view in VIEWS:
        _, place = turned(view)
        for transfer, now, *later in (*FROM_AFAR, *ABOVE):
            there, then = place(*now), place(*(later[0] if later else now))
            speed = tuple((b-a)*scale/10. for a, b, scale in zip(there, then, (111320., 111320., 1.)))
            scenes.append(('A', {}, (0., 0., 0.), place(*transfer), [dict(owner='B', position=there, velocity=speed)], 100., 45., 10.))
            if not later:
                scenes.append(('A', {'B': bay('B', there, place(0., 2000.))}, (0., 0., 0.), place(*transfer), [], 100., 45., 10.))
    for start in range(0, len(scenes), 24):
        yield 'screens', scenes[start:start+24]


def beside():
    """Everything of AT_THE_EDGE and MEETING once, from every side, with an aircraft there and with a bay."""
    changes = [{}, *MEETING, *({name: value} for name, values in AT_THE_EDGE.items() for value in values)]
    scenes = []
    for view in VIEWS:
        metres, place = turned(view)
        for change in changes:
            now = {**MAY_LEAVE, **change}
            there, target = place(0., now['ahead'], now['up']), place(*now['away'], now['climb'])
            row = dict(owner='B', position=there)
            if now['speed']:
                row['velocity'] = metres(*now['speed'])
            scenes.append(('A', {}, (0., 0., 0.), target, [row], 100., 45., 10.))
            if 'speed' not in change:
                scenes.append(('A', {'B': bay('B', there, place(0., 2000.))}, (0., 0., 0.), target, [], 100., 45., 10.))
    for start in range(0, len(scenes), 24):
        yield 'screens', scenes[start:start+24]


def leaving(rng):
    """Two or three things at once."""
    return 'pauses', [exit_of(rng.choice(VIEWS), {name: rng.choice(OTHERWISE[name]) for name in rng.sample(sorted(OTHERWISE), rng.choice((2, 2, 3)))})
                      for _ in range(12)]


EQUALLY_FAR = ((50., 0., 0.), (0., 50., 0.), (-50., 0., 0.), (30., 40., 0.), (40., -30., 0.), (0., 0., 50.), (30., 0., 40.), (50.0005, 0., 0.))


def turns(rng):
    """Who of two goes first to one entry at (0, 0, 0): the nearer one, then the older claim, then the name."""
    scenes = []
    for _ in range(12):
        here, there, names = at(*rng.choice(EQUALLY_FAR)), at(*rng.choice(EQUALLY_FAR)), rng.choice(('AB', 'BA', 'AB', 'BA', 'AA'))
        own, other = (bay(name, at(0., 2000.), (0., 0., 0.), 'returning', return_hold=stop) for name, stop in zip(names, (here, there)))
        for held in (own, other):
            held['assigned_s'] = rng.choice((0., 0., 100., 100.0005))
            if rng.random() < .15:
                del held['assigned_s']
        still = dict(velocity=(0., 0., 0.))
        scenes.append((own, dict(owner=names[0], position=here, **still), other, dict(owner=names[1], position=there, **still), here,
                       rng.choice(((0., 0., 0.), at(-200., 0.), at(0., 300.))), 100., 45.))
    return 'pauses', scenes


def corners(rng):
    """The small questions of the queue where two numbers meet exactly."""
    return 'corners', [corner(rng) for _ in range(10)]


def corner(rng):
    ends = (0., 0., 50., -50., 80., 100., -100., 130.)
    places = [at(rng.choice(ends), rng.choice(ends), rng.choice(HEIGHTS)) for _ in range(2)]
    if rng.random() < .3:  # anywhere, and the separation is just the distance
        places = [near(rng, 300., (0., 0., 0.)) for _ in range(2)]
    north, east = places[0][0]*111320., places[0][1]*111320.
    spacing = rng.choice(((100., 45.), (100, 45), (50., 45.), (math.hypot(north, east), 45.), (math.hypot(north, east), abs(places[0][2]) or 45.)))
    top = rng.choice((1e-8, 1.0005e-8, -1e-8, .3, 45., 0., -45.))
    low = rng.choice((5e-9, 0., .1, -45., 45., top))
    return ((0., 0., 0.), places[0], places[1], spacing, [(0., 0., 0.), (rng.choice(ends), rng.choice(ends), top)], low,
            low + rng.choice((0., 1., 45., 90.)))


def moves(rng):
    """Claims that are given another bay: the same one, one a neighbour is too close to, one that is not allowed."""
    horizontal, vertical = 120., 45.
    owners, entry = ['F0', 'F1', 'F2'][:rng.choice((1, 2, 3))], near(rng, 60.)
    held = {}
    for index, owner in enumerate(owners):
        held[owner] = dict(claim(rng, owner), target=offset(entry, 400.*index - 400., 600., rng.choice((0., 30., 60.))), rejoin=entry,
                           return_hold=near(rng, 300.), via=near(rng, 300.), settled_target=near(rng, 300.))
    steps = [('put', owner, given) for owner, given in held.items()]
    for _ in range(rng.randrange(3, 9)):
        owner = rng.choice(owners)
        candidates = []
        for index in range(rng.randrange(1, 4)):
            mine, other = held[owner], held[rng.choice(owners)]
            candidates.append((rng.choice((mine['slot'], mine['slot'], f'Q{index}')),
                               rng.choice((mine['target'], mine['target'], near(rng, 70., other['target'], 20.), near(rng, 700., heights=20.)))))
        steps.append(('retarget', owner, rng.choice(('VP001', 'VP002')), candidates, rng.choice((entry, entry, list(entry), near(rng, 100., entry))),
                      rng.choice((24000, 24010.5)), horizontal, vertical, [rng.random() < .25 for _ in range(4)]))
        if rng.random() < .3:
            steps.append(('put', owner, held[owner]))
    return 'script', steps


def skyline(rng):
    """Places beside the pad with a tower that is as high as a bay may be, or a little lower or higher."""
    anchor = rng.choice(((0., 0., 0.), near(rng, 3000.), (ANCHOR[0], 0., 40.)))
    inner, outer = rng.choice(((180., 360.), (200., 200.), (150., 300.)))
    entry, rejoin = (offset(anchor, rng.choice((-1., 1.))*rng.uniform(200., 700.), rng.uniform(-300., 300.), up)
                     for up in rng.choice(((0., 0.), (50., 100.), (100., 50.), (100., 100.), (-50., 50.), (50., -50.), (-50., -50.))))
    towers = []
    for _ in range(rng.choice((2, 5, 9))):
        angle, radius = math.radians(30.*rng.randrange(12)), rng.choice((inner, outer))
        towers.append((offset(anchor, radius*math.cos(angle), radius*math.sin(angle))[:2], 4.,
                       rng.choice((60., 90., 110., 119., 120., 121., 140., 169., 171., 200.)) + 60.))
    return ('survey', anchor, entry, rejoin, inner, outer, 15., dict(base=anchor[2] - 60., slope=0., towers=towers, holes=[]),
            [rng.choice((1, 2, 3, 7, 0, -3)) for _ in range(3)])


def edges():
    """Numbers that no chance finds, each of them once."""
    ground_zero = (0., 0., 0.)
    for east in (1., 1.5, .9, 0., 1000.):  # from here on a direction counts
        yield 'bays', ground_zero, at(0., east), 230., 70., 1
    for horizontal, vertical in ((100., 40.), (120., 45.), (200., 60.), (240., 61.), (301., 45.)):
        yield 'bays', ground_zero, at(500., 300.), horizontal, vertical, 2
        yield 'bays', (ANCHOR[0], 0., 0.), offset((ANCHOR[0], 0., 0.), -200., 900.), horizontal, vertical, 3
    for rank in (1, 0, -2, True, False, 2.0, 1.9, .5, '3'):  # the first is number one; a yes is no number
        yield 'bays', ANCHOR, offset(ANCHOR, -500., 0.), 120., 45., rank
    for base in (0., 5e-7, 1e-6, 1.0005e-6, .3, 1.):  # roofs at the height of the start, and what still counts as that
        for metres in (0., 20., 50., math.nextafter(50., 60.), 100., 220.):
            yield 'heights', ground_zero, at(metres, 0.), dict(base=base, slope=0., towers=[], holes=[]), 15.
    for height in (89., 90., 90.0005, 90.4):  # four strips; the last one sees a tower of 90 m, so the bay lies at 90 * 4/3 = 120 m, as high as it may
        city = dict(base=-60., slope=0., towers=[(at(180., 0.)[:2], 4., height + 60.)], holes=[])
        yield 'survey', ground_zero, at(370., 0.), at(370., 0.), 180., 180., 15., city, [1, 2, 1]
    # The way in ends where the bay is: no detour to share a descent over.
    yield 'survey', ground_zero, at(180., 0.), at(180., 0.), 180., 360., 15., dict(base=-60., slope=0., towers=[], holes=[]), [1, 2, 9]
    yield 'survey', ground_zero, ground_zero, ground_zero, 180., 360., 15., dict(base=-60., slope=0., towers=[], holes=[]), [1, 2, 9]
    yield from nowhere()
    yield from exits()
    yield from beside()
    yield from far()


def nowhere():
    """A place that is no number, as a flight model that broke down may leave one: an error, or nobody is near."""
    for value in (math.inf, -math.inf, math.nan):
        for index in range(3):
            lost = tuple(value if place == index else number for place, number in enumerate(ANCHOR))
            yield 'nowhere', ANCHOR, offset(ANCHOR, 300., 200., 20.), lost


# ---- answers ----------------------------------------------------------------------------------------------------------

def run(case):
    from engine.simulation import holding_queue as module
    kind, *given = case
    return {'geometry': run_geometry, 'bays': run_bays, 'heights': run_heights, 'survey': run_survey, 'paused': run_paused,
            'screen': run_screen, 'screens': run_screens, 'pauses': run_pauses, 'corners': run_corners, 'script': run_script, 'nowhere': run_nowhere,
            }.get(kind, run_captured)(module, *given, **({'name': kind} if '.' in kind else {}))


def written(record):
    return {name: record[name] for name in sorted(record.keys())}


def queue_of(module, claims):
    queue = module.HoldingQueue()
    for owner, given in claims.items():
        queue.reservations[owner] = given
    return queue


def answer(call, *arguments):
    try:
        return call(*arguments)
    except Exception as error:
        return 'raised', type(error).__name__, str(error)


def run_captured(module, arguments, named, name):
    (queue, *arguments), named = rebuild((arguments, named), HoldingQueue=lambda fields: queue_of(module, fields['reservations']))
    found = getattr(queue, name.rpartition('.')[2])(*arguments, **named)
    return (written(found) if hasattr(found, 'keys') else found), [(key, written(held)) for key, held in queue.reservations.items()]


def run_geometry(module, a, b, c, spacing, local, low, high):
    return (module.relative(a, b), module.relative(list(a), list(b)), module.nearby(a, b, *spacing), module.nearby(a, a, *spacing),
            module.clip_height(*local, low, high), module.blocks_leg(c, a, b, *spacing), module.blocks_leg(a, a, b, *spacing),
            module.BROAD_PHASE_MARGIN_M)


def run_corners(module, questions):
    return [run_geometry(module, *question) for question in questions]


def run_bays(module, anchor, inbound, horizontal, vertical, rank):
    def ranked():
        return list(module.fato_positions(anchor, rank, horizontal))
    return (list(module.positions(anchor, inbound, horizontal, vertical)), list(module.positions(anchor, inbound)),
            list(module.fato_positions(anchor, 2)),
            type(answer(ranked)).__name__, answer(ranked) if rank not in ('x', None) else None)


def run_heights(module, fixed, bay, city, side):
    asked, more = [], []
    return (module.required_bay_height(fixed, bay, floor_of(city, asked), side), asked,
            module.HoldingQueue().required_bay_height(fixed, bay, floor_of(city, more), side), more)


def run_survey(module, anchor, entry, rejoin, inner, outer, side, city, ranks):
    asked, later = [], []
    sites = module.surveyed_sites(anchor, entry, rejoin, inner, outer, side, floor_of(city, asked))
    queue, ordered = module.HoldingQueue(), []
    for rank in ranks:
        ordered.append(list(queue.surveyed_candidates('VP001', 'F1', anchor, entry, rejoin, rank, inner, outer, side, floor_of(city, later))))
    # Another pad asks the ground again, the same one never does.
    ordered.append(next(iter(queue.surveyed_candidates('VP001', 'F2', list(anchor), entry, rejoin, 1, inner, outer, side,
                                                       floor_of(city, later))), None))
    ordered.append(next(iter(queue.surveyed_candidates('VP001', 'F1', anchor, entry, rejoin, 1, inner, outer, side*2, floor_of(city, later))), None))
    return sites, asked, ordered, len(later)


def run_paused(module, own, own_seen, other, other_seen, position, target, horizontal, vertical):
    return (answer(module.settled_return, other, other_seen),
            answer(module.paused_return_yields, own, own_seen, other, other_seen, horizontal, vertical),
            answer(module.vacates_paused_corridor, own, own_seen, other, other_seen, position, target, horizontal))


def run_screen(module, owner, claims, *arguments):
    return queue_of(module, claims).transfer_clear(owner, *arguments)


def run_screens(module, scenes):
    return [answer(run_screen, module, *scene) for scene in scenes]


def run_pauses(module, scenes):
    """What the follower may do, and whether the queue lets it go."""
    told = []
    for own, own_seen, other, other_seen, position, target, horizontal, vertical in scenes:
        claims = {other['owner']: other, own['owner']: own}
        traffic = [other_seen, own_seen] if own_seen else [other_seen]
        told.append((run_paused(module, own, own_seen, other, other_seen, position, target, horizontal, vertical),
                     answer(run_screen, module, own['owner'], claims, position, target, traffic, horizontal, vertical, 10.)))
    return told


def run_nowhere(module, here, there, lost):
    """Every question about three places, one of which is no number."""
    def flat(*_, **__):
        return 10.

    def about(a, b, c):
        queue = queue_of(module, {'B': bay('B', c, b, 'returning', return_hold=b)})
        traffic = [dict(owner='B', position=b, velocity=(0., 0., 0.))]
        return (answer(module.relative, a, b), answer(module.nearby, a, b, 120., 45.), answer(module.blocks_leg, a, b, c, 120., 45.),
                answer(module.required_bay_height, a, b, flat, 15.), answer(module.surveyed_sites, a, b, c, 180., 360., 15., flat),
                answer(lambda: list(queue.surveyed_candidates('VP001', 'F1', a, b, c, 2, 180., 360., 15., flat))),
                answer(lambda: list(module.fato_positions(a, 1))), answer(lambda: list(module.positions(a, b))),
                *(answer(queue.transfer_clear, 'A', a, target, seen, 120., 45., 10.) for target in (b, c) for seen in (traffic, [])),
                answer(queue.conflicts, a, b, 120., 45., ['B']))
    return about(lost, here, there), about(here, lost, there), about(here, there, lost)


def run_script(module, steps):
    queue, told = module.HoldingQueue(), []
    for step, *given in steps:
        told.append((step, answer(run_step, queue, step, given),
                     [(owner, written(held)) for owner, held in queue.reservations.items()]))
    return told


def run_step(queue, step, given):
    owner, before = given[0], queue.reservations.get(given[0]) if isinstance(given[0], str) else None
    if step in ('reserve', 'retarget', 'retarget again'):
        *arguments, refused = given
        if step == 'retarget again':  # exactly where it stands already
            if before is None:
                return None
            rejoin, *rest = arguments[1:]
            arguments = [owner, 'VP001', [(before['slot'], before['target'])], before['rejoin'], *rest]
            step = 'retarget'
        asked, drawn = [], []

        def allowed(point):
            asked.append(tuple(point))  # a place is a tuple now, also when the candidate was a list
            return not refused[len(asked) % len(refused)]

        def draw(candidates):
            for item in candidates:
                drawn.append(item)
                yield item
        arguments[2] = draw(arguments[2])
        found = getattr(queue, step)(*arguments, allowed)
        return found is not None and written(found), found is before, found is queue.reservations.get(owner), asked, drawn
    if step in ('reserve_free', 'release'):
        found = getattr(queue, step)(*given)
        return found is not None and written(found), found is before
    if step == 'conflicts':
        return queue.conflicts(*given)
    if step == 'unblocked':
        return [(name, tuple(point)) for name, point in queue.unblocked(*given)]
    if step == 'put':
        queue.reservations[owner] = dict(given[1])
        return len(queue.reservations), owner in queue.reservations, list(queue.reservations)
    if step == 'screen':
        return queue.transfer_clear(*given)
    if before is None:
        return None
    if step == 'write':
        before[given[1]] = given[2]
    elif step == 'drop':
        return before.pop(given[1], None), given[1] in before
    elif step == 'setdefault':
        return before.setdefault(*given[1:])
    return (before['state'], before.get('direct'), before.get('via', 'none'), len(before), sorted(before), sorted(before.values(), key=str),
            answer(before.__getitem__, 'return_hold'), before == dict(before))
