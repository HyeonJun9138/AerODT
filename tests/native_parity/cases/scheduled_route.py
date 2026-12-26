"""models/scheduled_route.py: the waypoint names of a schedule as a flown way, and the cruise in the right-hand half of its corridor.

Real calls of a flown day: captured/scheduled_route, {'world': {'records', 'network'}, 'calls': [(name, args, kwargs)]}, the network kept once.
Where it is, made schedules walk over it too.
"""
import math

STRICT_NUMBERS = True

REAL = {}
NAMES = ('여의도', '한강', '지점 20', '지점 21', "O'Hare", 'say "hi"', 'both \' and "', 'tab\there', 'WP2', '', '\u200b', '\\')


def cases(rng, count):
    stored = captured()
    if stored:
        REAL.update(stored['world'])
        yield from (('real', *call) for call in stored['calls'])
    yield 'constants', ('RIGHT_OFFSET_M', 'MERGE_LENGTH_M'), {}
    kinds = {named_way: 6, lane: 4}
    if stored:
        kinds.update({real_way: 6, real_lane: 3})
    while True:
        yield rng.choices(list(kinds), list(kinds.values()))[0](rng)


# ------------------------------------------------------------------------------------------- names to waypoints

def network_of(rng):
    even = rng.random() < .3
    nodes = []
    for index in range(rng.choice((1, 2, 3, 5, 8, 12))):
        spot = (37.5 + rng.randrange(-3, 4) / 64, 127. + rng.randrange(-3, 4) / 64) if even else (rng.uniform(37.4, 37.6), rng.uniform(126.8, 127.2))
        nodes.append({'id': f'WP{index + 1}', 'name': rng.choice(NAMES) if rng.random() < .3 else f'점{index + 1}', 'latitude': spot[0], 'longitude': spot[1],
                      'altitude_m': rng.choice((304.8, 304.8, 457.2, 300, None)), 'altitude_reference': rng.choice(('agl', 'agl', 'agl', 'msl'))})
        if rng.random() < .05:
            nodes[-1].pop('name')
    if len(nodes) > 1 and rng.random() < .2:  # as good as one place, and just not
        nodes[1].update(latitude=nodes[0]['latitude'] + rng.choice((0., .05, .09995, .10005, .3)) / 111194.92664455874, longitude=nodes[0]['longitude'])
    fatos = [{'id': f'fato:{port}:{pad}', 'kind': 'fato', 'name': rng.choice((f'{port} {pad}', f'{port} {pad}', '한강')), 'vertiport': port, 'fato': pad,
              'latitude': rng.uniform(37.4, 37.6), 'longitude': rng.uniform(126.8, 127.2), 'hover_m': rng.choice((30., 45, None))}
             for port in ('VP1', 'VP2') for pad in ('F1', 'F2')]
    everything = [item['id'] for item in (*nodes, *fatos)]
    links = [{'id': f'L{k}', 'name': '', 'from': rng.choice(everything), 'to': rng.choice(everything), 'segment': rng.choice('CFG'),
              'width_m': rng.choice((300., 150, 0, None, 420.5))} for k in range(rng.randrange(0, 40))]
    for link in links:
        if rng.random() < .1:
            link.pop(rng.choice(('id', 'width_m')))
        if rng.random() < .01:
            link.update(rng.choice(({'from': None}, {'to': 5}, {'id': 7}, {'id': None}, {'segment': None}, {'segment': 7})))
    if links and rng.random() < .02:  # a link that does not say where it leads
        rng.choice(links).pop(rng.choice(('from', 'to')))
    network = {'nodes': nodes, 'fatos': fatos, 'links': links}
    if rng.random() < .02:
        network.pop(rng.choice(('links', 'nodes', 'fatos')))
    return network


def called(rng, item):
    """What a schedule writes for a waypoint: mostly its id, or its name when it has one."""
    return item['id'] if rng.random() < .5 or not item.get('name') else item['name']


def named_way(rng):
    network = network_of(rng)
    nodes, fatos = network.get('nodes') or [], network.get('fatos') or [{'id': 'fato:VP1:F1'}]
    start, end = rng.choice(fatos), rng.choice(fatos)
    if start is end and rng.random() < .8:
        start, end = fatos[0], fatos[-1]
    middle = nodes[:2] if rng.random() < .15 else rng.sample(nodes, min(len(nodes), rng.choice((0, 1, 2, 3, 4))))
    names = [start['id'] if rng.random() < .7 else called(rng, start), *(called(rng, item) for item in middle),
             end['id'] if rng.random() < .7 else called(rng, end)]
    provisional = ()
    if rng.random() < .35 and len(names) > 1:  # a name the map does not have, between two that it has
        names.insert(rng.randrange(1, len(names)), rng.choice(('지점 20', '지점 99', "l'abri")))
        provisional = rng.choice((('지점 20',), ('지점 20', "l'abri"), ['지점 99'], {'지점 20'}))
        if rng.random() < .3:  # one that the map does have
            provisional = (*provisional, *names[:3])
    odd = rng.randrange(40)
    if odd == 0:
        names.insert(rng.randrange(len(names) + 1), rng.choice(('gone', "it's", "it's \"it\"", '없는 곳\n')))
    elif odd == 1:
        names = names[:rng.choice((0, 1))]
    elif odd == 2:
        names.insert(1, rng.choice(fatos)['id'])
    elif odd == 3 and len(names) > 2:
        names.insert(1, names[1])
    elif odd == 4:
        names.reverse()
    elif odd == 5 and provisional:
        names.insert(1, names[-2])
    elif odd == 6:
        names.insert(1, '')
    elif odd == 7:
        names[rng.choice((0, -1))], provisional = '지점 20', ('지점 20',)
    elif odd == 8 and rng.random() < .3:
        network = None
    ends = (start['id'], end['id'])
    return 'resolve', (network, rng.choice((list, tuple))(names), *ends), {'provisional_names': provisional} if provisional or rng.random() < .1 else {}


# ------------------------------------------------------------------------------------------ the right-hand half

def lane(rng):
    latitude, longitude, points = 37.5, 127., []
    heading = rng.uniform(0, 2 * math.pi)
    for index in range(rng.choice((0, 1, 2, 2, 3, 3, 4, 6, 12, 25))):
        points.append((latitude, longitude, rng.choice((300., 457.2, rng.uniform(200., 500.)))))
        length = rng.choice((rng.uniform(50, 6000), rng.uniform(50, 6000), 300., 75., .02, 12.))
        if rng.random() < .02:
            length = rng.choice((0., .001, .009995, .010005))
        almost_back = math.pi - 2 * math.asin(rng.choice((.09995, .10005, .2)) / 2)
        heading += rng.choice((0., 0., math.pi / 2, math.pi, almost_back, rng.gauss(0., .6), rng.gauss(0., .6), rng.gauss(0., .6)))
        latitude += length * math.cos(heading) / 111320.
        longitude += length * math.sin(heading) / (111320. * math.cos(math.radians(37.5)))
        if rng.random() < .1:
            longitude = points[-1][1]  # straight north, or a repeated place
    offset = rng.choice(((), (75.,), (37.5,), (20,), (0.,), (-5.,), (.5,), (rng.uniform(0., 200.),)))
    if rng.random() < .1:
        points = [list(point) for point in points]
    return 'right_cruise', (points, *offset), {}


# ---------------------------------------------------------------------------------------- over the real network

def walk(rng):
    """From a pad along the drawn links, as they lead or against them, to another pad; every place as the network lists it."""
    if 'ways' not in REAL:
        REAL['places'] = {item['id']: item for part in ('nodes', 'fatos') for item in REAL['network'][part]}
        ways = REAL['ways'] = {}
        for link in REAL['network']['links']:
            ways.setdefault(link['from'], []).append(link['to'])
            ways.setdefault(link['to'], []).append(link['from'])
    way = [rng.choice([pad['id'] for pad in REAL['network']['fatos'] if pad['id'] in REAL['ways']])]
    for _ in range(rng.choice((2, 5, 12, 30))):
        onward = [place for place in REAL['ways'][way[-1]] if place not in way[-2:]]
        if not onward:
            break
        way.append(rng.choice(onward))
        if way[-1].startswith('fato:'):
            break
    return way


def real_way(rng):
    way, places = walk(rng), REAL['places']
    if not way[-1].startswith('fato:') and rng.random() < .9:
        near = [place for place in REAL['ways'][way[-1]] if place.startswith('fato:')]
        way.append(rng.choice(near or [pad['id'] for pad in REAL['network']['fatos']]))
    names = [place if rng.random() < .5 else places[place]['name'] for place in way]
    provisional = ()
    if rng.random() < .3 and len(names) > 2:
        names[rng.randrange(1, len(names) - 1)] = '지점 20'
        provisional = rng.choice((('지점 20',), ('지점 20',), ('지점 21',)))
    if rng.random() < .1:
        del names[rng.randrange(len(names))]
    return 'real', 'resolve', (('world', 'network'), tuple(names), way[0], way[-1], *((provisional,) if provisional else ())), {}


def real_lane(rng):
    points = [(places['latitude'], places['longitude'], rng.choice((304.8, 304.8, 457.2)) + rng.choice((0., rng.uniform(0., 90.))))
              for places in (REAL['places'][place] for place in walk(rng)[1:])]
    return 'real', 'right_cruise', (points, *rng.choice(((), (75.,), (rng.uniform(10., 75.),)))), {}


def run(case):
    from models import scheduled_route
    if case[0] == 'real':
        _, name, given, named = case
        given = [REAL[item[1]] if type(item) is tuple and len(item) == 2 and item[0] == 'world' else rebuild(item) for item in given]
        named = {key: rebuild(value) for key, value in named.items()}
    else:
        name, given, named = case
    if name == 'constants':
        return [getattr(scheduled_route, constant) for constant in given]
    return getattr(scheduled_route, name)(*given, **named)
