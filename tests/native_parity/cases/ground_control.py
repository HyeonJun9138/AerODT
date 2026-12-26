"""solutions/aam/integrated_operations/mission/ground_control.py: who may roll how far on a deck.

An answer depends on all earlier calls, so a case is a whole scene. `deck` lets aircraft taxi between the stands and pads of a
made-up deck, or of two alike, each step decided by the answer before; `crossing` does the same on loose paths registered
beforehand; `rungs` are crossings so close together that a stop line falls between two of them; `script` is single calls one after
the other with everything that is refused, some a hair inside a tolerance, and one question asked again after each of them;
`flown` is what a day engine asked from its start on, when somebody recorded it (`captured/ground_control.pickle.gz`: a list of
[(method, arguments, names), ...]); it takes a quarter of a minute, so only long comparisons ask it. The claims are compared too:
a wrong tie shows there long before it shows in a stop line.
"""
import math

COMPARE_INPUTS = False  # layouts and paths are read, never written


def cases(rng, count):
    if count >= 1000:
        for calls in captured():  # noqa: F821  (compare.py gives it)
            yield 'flown', calls
    while True:
        yield rng.choice((deck, deck, deck, crossing, crossing, rungs, script, script))(rng)


# ---- decks -----------------------------------------------------------------------------------------------------------------

def graph(rng):
    """Stands along one or two lanes, pads at their ends, seldom something strange."""
    heading, bays = math.radians(rng.choice((0., 90., rng.uniform(0., 360.)))), rng.choice((1, 2, 3, 4))
    place = lambda x, y: [x*math.cos(heading) - y*math.sin(heading), x*math.sin(heading) + y*math.cos(heading)]  # noqa: E731
    lanes, step = rng.choice((1, 1, 2)), rng.choice((18., 24.5, rng.uniform(12., 40.)))
    nodes, edges, gates, fatos = [], [], [], []
    for lane in range(lanes):
        for bay in range(bays+2):
            nodes.append({'id': f'T{lane}{bay}', 'position_m': place(bay*step, lane*30.)})
            if bay:
                edges.append({'from': f'T{lane}{bay-1}', 'to': f'T{lane}{bay}'})
    if lanes == 2:
        edges += [{'from': 'T00', 'to': 'T10'}, {'from': f'T0{bays+1}', 'to': f'T1{bays+1}'}]
    for lane in range(lanes):
        for bay in range(1, bays+1):
            name = f'G{len(gates)+1}'
            nodes.append({'id': name, 'position_m': place(bay*step, (lane*2-1)*rng.choice((20., 26.)) + lane*30.)})
            edges.append({'from': name, 'to': f'T{lane}{bay}'})
            gates.append({'id': name})
    for number, end in enumerate(((0, -1), (bays+1, 1))[:rng.choice((1, 2, 2))], 1):
        nodes.append({'id': f'F{number}', 'position_m': place(end[0]*step + end[1]*30., 0.)})
        edges.append({'from': f'T0{end[0]}', 'to': f'F{number}'})
        fatos.append({'id': f'F{number}'})
    where = {node['id']: node['position_m'] for node in nodes}
    for edge in edges:
        if rng.random() < .7:
            edge['length_m'] = math.dist(where[edge['from']], where[edge['to']]) * rng.choice((1., 1., 1.05))
        if rng.random() < .04:
            edge['direction'] = 'forward'
        elif rng.random() < .3:
            edge['direction'] = 'both'
    change = rng.random()
    if change < .05:
        edges.append(dict(edges[0]))
    elif change < .07:
        edges.append({'from': 'T00', 'to': 'T01', 'length_m': .5})
    elif change < .1:
        edges += [{'from': 'T00', 'to': 'nowhere'}, {'to': 'T00'}, {'from': 'T00', 'to': 'T01', 'length_m': rng.choice((0., None, 5))}]
    elif change < .15:
        nodes += [{'id': '', 'position_m': [0., 0.]}, {'position_m': [0., 0.]}, {'id': 'X1'}, {'id': 'X2', 'position_m': [1., 2., 3.]}]
        gates += [{'id': 'X1'}, {'id': 'G1'}, {'id': None}, {}]
    elif change < .2:
        nodes.append({'id': 'G1', 'position_m': place(0., 55.)})
    elif change < .26:  # two nodes on one spot, and two routes of the same length over one or both of them
        edges[0]['length_m'] = step
        nodes.append({'id': 'A0', 'position_m': where['T00']})
        edges += [{'from': 'T00', 'to': 'A0'}, {'from': 'A0', 'to': 'T01', 'length_m': step}]
    return {'nodes': nodes, 'edges': edges, 'gates': gates, 'fatos': fatos}


def aircraft(rng, index, begin):
    return dict(name=f'UAM{index:04d}', port='V', begin=begin, wait=rng.choice((0, 0, 2, 9)), radius=rng.choice((7., 7., 7, 5., 6.5)),
                speed=rng.choice((4., 4., 2.5, 1)), arrival=rng.random() < .4, asked=rng.choice((0., 0., begin*.5, rng.uniform(-90., 60.), 5)),
                leaves=rng.random() < .9, lost=rng.choice((None, None, None, None, rng.randrange(2, 30))), shift=rng.choice((0., 0., rng.uniform(-.17, .17))))


def deck(rng):
    layout, craft = graph(rng), []
    ends = [[item['id'] for item in layout[kind] if item.get('id') and item['id'][0] in 'GF'] for kind in ('gates', 'fatos')]
    for index in range(rng.choice((1, 2, 3, 4, 6, 9))):
        one = aircraft(rng, index, rng.choice((0, 0, 3, rng.randrange(0, 40))))
        gate, fato = rng.choice(ends[0]), rng.choice(ends[1])
        one.update(ends=(fato, gate) if one['arrival'] else (gate, fato), choice=rng.choice((0, 0, 1)))
        craft.append(one)
    ports = rng.choice((('V',), ('V',), ('V', 'W')))
    for one in craft:
        one['port'] = rng.choice(ports)
    parked = [(f'PARKED{index}', rng.choice(layout['nodes']).get('position_m', [0., 0.])[:2], rng.choice((7., 7., 9.))) for index in range(rng.choice((0, 0, 1, 2)))]
    robots = [dict(name=f'ROBOT{index}', path=[(rng.uniform(-30., 90.), rng.uniform(-40., 60.)) for _ in range(rng.choice((1, 2, 4)))], radius=rng.choice((2., 3.)),
                   part=sorted((rng.uniform(0., 90.), rng.uniform(0., 90.)))) for index in range(rng.choice((0, 0, 0, 1)))]
    return 'deck', dict(layout=layout, ports=ports, craft=craft, parked=parked, robots=robots, ticks=rng.choice((20, 60, 160)), step=rng.choice((.2, .5, 2.)),
                        scale=rng.choice((1., 111194.92664455873/111320.)), plain=rng.random() < .3, radius=rng.choice((7., 7., 7., 9)), alternatives=rng.choice((2, 2, 2, 1, 3, 4)))


def crossing(rng):
    """Loose paths, one of them also driven the other way, one with more points on the same line."""
    paths = []
    for _ in range(rng.choice((1, 2, 3, 4))):
        start, points = (rng.uniform(-60., 60.), rng.uniform(-60., 60.)), []
        for _ in range(rng.choice((2, 2, 3, 5))):
            points.append(start)
            start = (start[0]+rng.choice((0., rng.uniform(-60., 60.), 50.)), start[1]+rng.choice((0., rng.uniform(-60., 60.), -40.)))
        paths.append(points)
    registered = [list(path) for path in paths if rng.random() < .8]
    if registered and rng.random() < .5:
        registered += [registered[0][::-1], [*registered[0][:1], tuple((a+b)/2 for a, b in zip(*registered[0][:2])), *registered[0][1:]]]
    if rng.random() < .1:
        registered.append([paths[0][0]])
    craft = []
    for index in range(rng.choice((1, 2, 3, 5))):
        one = aircraft(rng, index, rng.choice((0, 0, 0, 5)))
        path = rng.choice(paths)
        one.update(path=path[::-1] if rng.random() < .3 else path)
        craft.append(one)
    parked = [(f'PARKED{index}', [rng.uniform(-60., 60.), rng.uniform(-60., 60.)], rng.choice((7., 3., 12.))) for index in range(rng.choice((0, 1, 1, 2)))]
    radius, plain, again = rng.choice((7., 7., 7.5)), rng.random() < .5, None
    if rng.random() < .3:  # registered once more while somebody is on the way: only the very same routes and radius are let in
        routes = [path[::-1] if rng.random() < .5 else path for path in registered]
        rng.shuffle(routes)
        change = rng.random()
        if change < .2:
            routes = routes[1:]
        again = rng.randrange(0, 15), routes, {'radius_m': 8. if change > .8 else 7. if plain else radius}
    return 'crossing', dict(registered=registered if rng.random() < .8 else None, craft=craft, parked=parked, robots=[], ticks=rng.choice((20, 60, 120)),
                            step=rng.choice((.5, 1., 2.)), radius=radius, plain=plain, again=again)


def rungs(rng):
    """One long way over several crossing ones, each just behind the zone of the one before."""
    across, at = [], 40.
    for _ in range(rng.choice((2, 2, 3))):
        across.append([(at, -60.), (at, 60.)])
        at += rng.choice((28., 28., 28.002, 28.5, 28.5, 28.502)) + rng.choice((-.02, -.005, 0., .005, .01, .012, .015, .02, .03))
    craft = [dict(aircraft(rng, 0, 0), path=[(0., 0.), (at+40., 0.)], shift=0., lost=None)]
    for index, path in enumerate(across, 1):
        if rng.random() < .8:
            craft.append(dict(aircraft(rng, index, rng.choice((0, 0, 4, 12))), path=path, shift=0., lost=None))
    parked = [('PARKED0', [0., at+rng.choice((0., rng.uniform(-30., 20.)))], 7.)] if rng.random() < .7 else []
    return 'rungs', dict(registered=across if rng.random() < .7 else [], craft=craft, parked=parked, robots=[], ticks=rng.choice((20, 60)),
                         step=rng.choice((.5, 1., 2.)), radius=7., plain=rng.random() < .5)


# ---- one call after the other ----------------------------------------------------------------------------------------------

def script(rng):
    layout, calls = graph(rng), []
    names, ends = ('A', 'B', 'C'), ['G1', 'G1', 'G1', 'F1', 'F1', 'T00', 'T01', 'X9']
    straight, across = ((0., 0.), (100., 0.)), ((50., -50.), (50., 50.))
    registered = [(straight, across), (straight[::-1], across), (across, straight), (straight,), ()]
    if rng.random() < .4:  # what a stand admission does: the same question again and again
        seen = [see(rng, craft) for craft in ('B', 'P') if rng.random() < .5]
        question = 'propose_routes', ('V', 'G1', 'F1'), {'aircraft_id': rng.choice(('A', 'P')), 'observations': seen, 'radius_m': 7.}
    else:
        question = None
    if rng.random() < .8:
        calls.append(configured(rng, layout))
    if rng.random() < .3:
        calls.append(('configure_routes', ('V', rng.choice(registered)), {}))
    for _ in range(rng.choice((4, 10, 25))):
        name = rng.choice(('authorize',)*8 + ('propose_routes',)*5 + ('release',)*2 + ('review_stamp', 'configure_vertiport', 'configure_routes', 'reset'))
        if name == 'authorize':
            asking = [ask(rng, craft, straight if craft != 'B' else across) for craft in names if rng.random() < .7]
            seen = [see(rng, craft) for craft in (*(given['aircraft_id'] for given in asking), 'P', 'Q', 'R') if rng.random() < .6]
            if rng.random() < .04 and asking:
                asking.append(dict(asking[0]))
            if rng.random() < .04 and seen:
                seen.append(dict(seen[0]))
            calls.append((name, (asking, seen, rng.choice((0., 12.2, 5)) if rng.random() < .98 else rng.choice((math.nan, math.inf))), {}))
        elif name == 'propose_routes':
            more = {'aircraft_id': rng.choice((None, 'A', 'P'))} if rng.random() < .8 else {}
            more['observations'] = [see(rng, craft) for craft in (*names, 'P') if rng.random() < .4]
            if rng.random() < .3:
                more['radius_m'] = rng.choice((1., 5, 7., 7., .3, 0., -2., math.nan))
            if rng.random() < .3:
                more['limit'] = rng.choice((1, 1, 2, 3, 9, 0, True, 1.9))
            calls.append((name, ('V' if rng.random() < .95 else rng.choice(('W', 5)), rng.choice(ends), rng.choice(ends)), more))
        elif name == 'release':
            calls.append((name, (rng.choice((*names, 'Z')), *rng.choice(((), ('RA',), ('RB',), (None,)))), {}))
        elif name == 'review_stamp':
            calls.append((name, (rng.choice(('V', 'V', 'W', 5)),), {}))
        elif name == 'configure_vertiport':
            calls.append(configured(rng, layout if rng.random() < .5 else graph(rng)))
        elif name == 'configure_routes':
            bad = rng.choice(((), ((1., math.nan),), ((1., 2., 3.),), ((0., 0.), (math.inf, 1.))))
            paths = rng.choice(registered) if rng.random() < .8 else [straight, bad]
            calls.append((name, (rng.choice(('V', 'V', 'V', '')), paths), {'radius_m': rng.choice((7., 7., 9., .3, 0., math.nan))} if rng.random() < .5 else {}))
        else:
            calls.append((name, (), {}))
        if question:
            calls.append(question)
    return 'script', calls


def configured(rng, layout):
    change, more = rng.random(), {}
    if change < .1:
        more['radius_m'] = rng.choice((0., -1., .3, math.nan, math.inf, 9))
    elif change < .2:
        more['alternatives'] = rng.choice((0, 1, 3, 4, 5, True, 2.7, 4.5))
    elif change < .25:
        layout = dict(layout, edges=[*layout['edges'], {'from': 'T00', 'to': 'T01', 'length_m': rng.choice((-1., math.inf, math.nan))}])
    elif change < .3:
        layout = rng.choice((None, {}, {'nodes': layout['nodes']}, {'nodes': [], 'edges': layout['edges'], 'gates': None}))
    return 'configure_vertiport', ('V' if rng.random() < .97 else rng.choice(('', None, 5)), layout), more


def ask(rng, craft, path):
    distance = rng.choice((0., 0., 10., 30., 60., 100., rng.uniform(0., 100.))) + rng.choice((0., 0., 0., 0., 5e-8, -5e-8, 2e-7))
    given = dict(aircraft_id=craft, flight_id='FPL'+craft, vertiport_id='V' if rng.random() < .93 else 'W', route_id='R'+craft, path_m=path,
                 distance_m=max(0., distance), speed_mps=rng.choice((0., 0., 2., 4)),
                 max_speed_mps=rng.choice((4., 4., 4., 0., 0., .3, 1e-4)), radius_m=rng.choice((7., 7., 5, 8., 12.)) if rng.random() < .2 else 7.,
                 requested_s=rng.choice((0., 5., 5., 4.8, -55., -80.)), arrival=rng.random() < .3)
    change = rng.random()
    if change < .03:
        given['route_id'] = 'another'
    elif change < .06:
        given['path_m'] = path[::-1]
    elif change < .08:
        given['distance_m'] = 100.5
    return given


def see(rng, craft):
    along = rng.choice((0., 0., 10., 30., 60., 100.)) + rng.choice((0., 0., 0., 0., .25, -.25, .26))
    point = {'A': (along, 0.), 'B': (50., along-50.), 'C': (along, 0.)}.get(craft, (rng.uniform(-20., 120.), rng.uniform(-60., 60.)))
    given = dict(aircraft_id=craft, vertiport_id='V' if rng.random() < .94 else 'W', point_m=point, radius_m=rng.choice((7., 7., 7., 3., 8., 12.)))
    if craft in 'QR' and rng.random() < .7:
        given.update(radius_m=3., sweep_m=rng.choice((((40., -30.), (40., 30.)), ((60., 20.), (60., 0.), (0., 0.)), ((70., 1.),))),
                     sweep_start_m=rng.choice((0., 10.)), sweep_end_m=rng.choice((20., 60., 200.)))
    return given


# ---- running ---------------------------------------------------------------------------------------------------------------

def run(case):
    from engine.contracts.ground_operations import GroundObservation, GroundRequest
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
    kind, given = case
    control = VertiportGroundControl()
    if kind in ('script', 'flown'):
        return [answered(control, call, GroundObservation, GroundRequest, kind == 'script' or index % 100 == 0) for index, call in enumerate(given)]
    return scene(control, given, GroundObservation, GroundRequest)


def claims(control):
    return [(name, claim.aircraft_id, claim.vertiport_id, claim.route_id, claim.geometry.points, claim.radius_m, claim.start_m, claim.end_m, claim.sequence, claim.entered)
            for name, claim in control._claims.items()]


def proposed(proposals):
    return [(one.vertiport_id, one.route_id, one.start_id, one.goal_id, one.node_ids, one.path_m, one.distance_m, one.rank, one.clear_distance_m, one.blocked_by, one.clear)
            for one in proposals]


def allowed(authorities):
    return [(name, one.stop_distance_m, one.speed_limit_mps, one.reason, one.blocked_by, one.route_id) for name, one in authorities.items()]


def answered(control, call, observation, request, look):
    name, arguments, more = call
    try:
        if name == 'authorize':
            asking, seen, now = arguments
            answer = allowed(control.authorize([request(**one) for one in asking], [observation(**one) for one in seen], now))
        elif name == 'propose_routes':
            seen = [observation(**one) for one in more.get('observations', ())]
            answer = control.propose_routes(*arguments, **{**more, 'observations': seen})
            answer = type(answer).__name__, proposed(answer)
        else:
            answer = getattr(control, name)(*arguments, **more)
    except Exception as error:
        answer = type(error).__name__, str(error)
    return (answer, claims(control)) if look else answer


def point_at(path, distance):
    for a, b in zip(path, path[1:]):
        length = math.dist(a, b)
        if length and distance <= length:
            return tuple(a[k]+(b[k]-a[k])*distance/length for k in (0, 1))
        distance -= length
    return tuple(path[-1])


def scene(control, given, observation, request):
    answers, craft = [], [dict(one, distance=0., speed_now=0., path=one.get('path'), done=False) for one in given['craft']]
    if 'layout' in given:
        for port in given['ports']:
            control.configure_vertiport(port, given['layout'], **({} if given['plain'] else dict(radius_m=given['radius'], alternatives=given['alternatives'])))
    elif given['registered'] is not None:
        control.configure_routes('V', given['registered'], **({} if given['plain'] else dict(radius_m=given['radius'])))
    parked = [observation(name, 'V', (place[1], place[0]), radius) for name, place, radius in given['parked']]
    parked += [observation(one['name'], 'V', one['path'][0], one['radius'], one['path'], *one['part']) for one in given['robots']]
    for tick in range(given['ticks']):
        rolling = [one for one in craft if one['begin'] <= tick and not one['done']]
        seen = [observation(one['name'], one['port'], shifted(one), one['radius']) for one in rolling if one['path'] and one['lost'] != tick]
        for one in rolling:
            if one['path'] is None:
                offers = control.propose_routes(one['port'], *one['ends'], aircraft_id=one['name'], observations=parked+seen, radius_m=one['radius'])
                answers.append((one['name'], proposed(offers), control.review_stamp(one['port'])))
                if not offers:
                    one['done'] = True
                    continue
                chosen = offers[min(one['choice'], len(offers)-1)]
                one['path'] = tuple((north*given['scale'], east*given['scale']) for north, east in chosen.path_m)
        rolling = [one for one in rolling if one['path']]
        asking = [request(one['name'], 'F'+one['name'], one['port'], 'R'+one['name'], one['path'], one['distance'], one['speed_now'],
                          one['speed'] if tick >= one['begin']+one['wait'] else 0., one['radius'], one['asked'], one['arrival'])
                  for one in rolling if one['lost'] is None or not 0 <= tick-one['lost'] < 5]
        if given.get('again') and tick == given['again'][0]:
            _, routes, more = given['again']
            answers.append(answered(control, ('configure_routes', ('V', routes), more), observation, request, True))
        granted = control.authorize(asking[tick % 3:]+asking[:tick % 3], parked+seen, tick*given['step'])
        answers.append(allowed(granted))
        if tick % 7 == 0:
            answers.append((claims(control), control.review_stamp('V')))
        for one in rolling:
            authority = granted.get(one['name'])
            if authority is None:
                continue
            speed = min(authority.speed_limit_mps, math.sqrt(max(0., 1.2*(authority.stop_distance_m-one['distance']))), one['speed_now']+.6*given['step'])
            one['distance'] = min(one['distance']+speed*given['step'], authority.stop_distance_m)
            one['speed_now'] = speed
            length = sum(math.dist(a, b) for a, b in zip(one['path'], one['path'][1:]))
            if one['distance'] >= length-1e-6:
                one['done'] = True
                if one['leaves']:
                    control.release(one['name'], 'R'+one['name'])
    return answers, claims(control)


def shifted(one):
    north, east = point_at(one['path'], one['distance'])
    return north+one['shift'], east-one['shift']*.6
