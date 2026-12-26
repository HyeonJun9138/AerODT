"""engine/simulation/facade_reflection.py: single reflections of a selected link on the walls of buildings."""
import copy
import math

STRICT_NUMBERS = True  # the answer is written as JSON for the page

WRONG = (None, True, 'x', (), [], [1, 2], {}, float('nan'), float('inf'), 10**400, 1e9, 0, -1, 2500, 2500.5, 5)


def cases(rng, count):
    for kind in range(4):
        for over in (0, 1):
            yield limits(rng, kind, over)
    yield from along_a_wall()
    while True:
        kind = rng.random()
        if kind < .45:
            yield town(rng)
        elif kind < .7:
            yield lattice(rng)
        elif kind < .82:
            yield many_walls(rng)
        elif kind < .825:
            yield limits(rng, rng.randrange(4), rng.randrange(2))
        else:
            yield refused(rng)


def run(case):
    from engine.simulation.facade_reflection import reflected_paths
    return reflected_paths(*case)


def ground(rng, bounds, rows, cols, outlines, terrain, gaps):
    """The area with its roofs drawn into the grid, as the import of a district does."""
    west, south, east, north = bounds
    roofs = [0.]*(rows*cols)
    for outline in outlines if rng.random() < .8 else ():
        ring, tall = outline['rings'][0], outline['height_m']
        left, right = min(p[0] for p in ring), max(p[0] for p in ring)
        bottom, top = min(p[1] for p in ring), max(p[1] for p in ring)
        for row in range(rows):
            for col in range(cols):
                x, y = west+(east-west)*col/(cols-1), north-(north-south)*row/(rows-1)
                if left <= x <= right and bottom <= y <= top and roofs[row*cols+col] is not None:
                    roofs[row*cols+col] = None if tall is None else max(roofs[row*cols+col], float(tall))
    if gaps:
        rng.choice((terrain, roofs))[rng.randrange(rows*cols)] = None
    return {'bounds': list(bounds), 'rows': rows, 'cols': cols, 'terrain_m': terrain, 'building_m': roofs, 'outlines': outlines}


def station(rng, lon, lat):
    service = rng.choice(('lte', 'nr', 'vhf', 'adsb'))
    made = {'id': 'S', rng.choice(('service', 'preset')): service, 'lon': lon, 'lat': lat, 'height_m': rng.choice((rng.uniform(20, 140), 40, 5)),
            'frequency_mhz': 1090, 'bandwidth_mhz': 10, 'eirp_dbm': rng.choice((50, 43.5))}
    if rng.random() < .7:
        made.update(azimuth_deg=rng.choice((0, 90, 360, rng.uniform(0, 360))), tilt_deg=rng.uniform(-10, 10), h_beam_deg=rng.choice((360, 65)),
                    v_beam_deg=rng.choice((180, 10)))
    return made


def conditions(rng, site):
    settings = {'service': site.get('service', site.get('preset'))}
    for key, values in (('altitude_m', (60, 120, 0, rng.uniform(20, 200))), ('reflection_loss_db', (10, 3.5, 0, 60)), ('aircraft_eirp_dbm', (51, 40.25))):
        if rng.random() < .85:
            settings[key] = rng.choice(values)
    return settings


def town(rng):
    """Up to 25 houses, some with courtyards, some without a known height, some at the edge of the area."""
    rows, cols = rng.randrange(6, 40), rng.randrange(6, 40)
    west, south = 126.9+rng.random()*.05, 37.5+rng.random()*.05
    width, height = rng.uniform(.002, .02), rng.uniform(.002, .02)
    outlines = []
    for index in range(rng.randrange(1, 26)):
        left, bottom = west+rng.uniform(0, width*.9), south+rng.uniform(0, height*.9)
        right, top = min(west+width, left+rng.uniform(.0001, width/4)), min(south+height, bottom+rng.uniform(.0001, height/4))
        if rng.random() < .1:
            left = west
        tilt = rng.choice((0, 0, rng.uniform(-.2, .2)))*(right-left)
        tall = rng.choice((None, rng.randrange(3, 90), rng.uniform(3, 120))) if rng.random() < .2 else rng.uniform(3, 120)
        rings = [[[left, bottom], [right, min(south+height, max(south, bottom+tilt))], [right, top], [left, min(south+height, max(south, top+tilt))], [left, bottom]]]
        if rng.random() < .2:
            a, b, c, d = left+(right-left)*.3, left+(right-left)*.7, bottom+(top-bottom)*.3, bottom+(top-bottom)*.7
            rings.append([[a, c], [a, d], [b, d], [b, c], [a, c]])
        outlines.append({'id': rng.choice((f'B{index}', index)), 'rings': rings, 'height_m': tall})
        if rng.random() < .1:  # the same house twice, and one that shares a wall
            outlines.append(dict(copy.deepcopy(outlines[-1]), id=rng.choice(('A', 'Z', 7)), height_m=rng.choice((tall, 80))))
    terrain = [rng.uniform(20, 32) for _ in range(rows*cols)]
    area = ground(rng, (west, south, west+width, south+height), rows, cols, outlines, terrain, rng.random() < .3)
    site = station(rng, west+width*rng.random(), south+height*rng.random())
    probe = {'lon': west+width*rng.random(), 'lat': south+height*rng.random(), 'rx_dbm': rng.choice((-71.2345, -90, -30.5))}
    if rng.random() < .04:
        probe['rx_dbm'] = None
    if rng.random() < .03:
        area['outlines'] = rng.choice(([], (), None))
    return area, site, conditions(rng, site), probe


def lattice(rng):
    """Corners, site and aircraft on one lattice: rays through corners, along walls, and walls that share a line."""
    n = 16
    unit = rng.choice((1/16384, 1/8192))
    west, south = rng.choice((0., 127.)), rng.choice((0., 37.))
    outlines = []
    for index in range(rng.randrange(2, 9)):
        left, bottom = rng.randrange(0, n), rng.randrange(0, n)
        right, top = rng.randrange(left+1, n+1), rng.randrange(bottom+1, n+1)
        shape = rng.choice(('box', 'box', 'box', 'diamond', 'step'))
        corners = {'box': [(left, bottom), (right, bottom), (right, top), (left, top)],
                   'diamond': [((left+right)/2, bottom), (right, (bottom+top)/2), ((left+right)/2, top), (left, (bottom+top)/2)],
                   'step': [(left, bottom), (right, bottom), (right, (bottom+top)/2), ((left+right)/2, (bottom+top)/2), ((left+right)/2, top), (left, top)]}[shape]
        if rng.random() < .3:
            corners.reverse()
        if rng.random() < .1:
            corners.insert(1, corners[0])  # an edge without length
        ring = [[west+unit*x, south+unit*y] for x, y in (*corners, corners[0])]
        outlines.append({'id': rng.choice(('B', 'C', 'A'))+str(index % 3), 'rings': [ring], 'height_m': rng.choice((30, 60, 60., 100, 100, 0, None) if index else (100, 60))})
    rows, cols = rng.choice((5, 9, 17)), rng.choice((5, 9, 17))
    level = rng.choice((0., 10.))
    terrain = [level if rng.random() < .97 else 45. for _ in range(rows*cols)]
    area = ground(rng, (west, south, west+unit*n, south+unit*n), rows, cols, outlines, terrain, rng.random() < .1)
    if rng.random() < .5:
        area['building_m'] = [0.]*(rows*cols)
    x, y = rng.randrange(0, 2*n+1)/2, rng.randrange(0, 2*n+1)/2
    site = station(rng, west+unit*x, south+unit*y)
    site['height_m'] = rng.choice((30, 40, 50))
    if rng.random() < .4:
        x2, y2 = rng.choice(((x, rng.randrange(0, n+1)), (rng.randrange(0, n+1), y)))
    else:
        x2, y2 = rng.randrange(0, 2*n+1)/2, rng.randrange(0, 2*n+1)/2
    settings = conditions(rng, site)
    settings['altitude_m'] = rng.choice((site['height_m'], 40, 50))
    return area, site, settings, {'lon': west+unit*x2, 'lat': south+unit*y2, 'rx_dbm': -60.5}


def along_a_wall():
    """Straight out to a wall and straight back, exactly along the side of another building: a side counts as solid as well."""
    n, unit = 16, 1/16384

    def box(key, tall, left, bottom, right, top, turned):
        corners = [(left, bottom), (right, bottom), (right, top), (left, top), (left, bottom)]
        return {'id': key, 'height_m': tall, 'rings': [[[unit*(y if turned else x), unit*(x if turned else y)] for x, y in corners]]}
    for turned in (False, True):
        for bottom, top in ((8, 10), (6, 8), (6, 10)):
            for left, right in ((11, 13), (3, 5), (1, 3), (9, 12), (12, 14), (3, 13)):
                for tall in (30, 39.99, 40, 100, None):
                    outlines = [box('wall', 100, 14, 2, 15, 14, turned), box('beside', tall, left, bottom, right, top, turned)]
                    area = {'bounds': [0., 0., unit*n, unit*n], 'rows': 17, 'cols': 17, 'terrain_m': [0.]*289, 'building_m': [0.]*289, 'outlines': outlines}
                    mast, aircraft = ((8, 2), (8, 10)) if turned else ((2, 8), (10, 8))
                    site = {'id': 'S', 'service': 'lte', 'lon': unit*mast[0], 'lat': unit*mast[1], 'height_m': 40, 'frequency_mhz': 1800, 'bandwidth_mhz': 10, 'eirp_dbm': 43}
                    yield area, site, {'service': 'lte', 'altitude_m': 40}, {'lon': unit*aircraft[0], 'lat': unit*aircraft[1], 'rx_dbm': -60.5}


def many_walls(rng):
    """Rows of walls that all could reflect, open to the link or hidden behind a higher one."""
    west, south, width, height = 127., 37.5, .012, .012
    outlines = []
    rows = rng.randrange(20, 60)
    for index in range(rows):
        left = west+width*rng.uniform(.05, .3)
        bottom = south+height*(.45+.5*index/rows)
        outlines.append({'id': f'W{rng.randrange(rows)}', 'height_m': rng.choice((80, 120, 120.5)),
                         'rings': [[[left, bottom], [west+width*.95, bottom], [west+width*.95, bottom+height*.002], [left, bottom+height*.002], [left, bottom]]]})
    if rng.random() < .6:
        outlines.append({'id': 'screen', 'height_m': rng.choice((300, None)),
                         'rings': [[[west+width*.02, south+height*.4], [west+width*.98, south+height*.4], [west+width*.98, south+height*.41],
                                    [west+width*.02, south+height*.41], [west+width*.02, south+height*.4]]]})
    if rng.random() < .3:
        outlines = [dict(outline, rings=copy.deepcopy(outline['rings'])) for outline in outlines for _ in range(2)]
    rng.shuffle(outlines)
    n = rng.randrange(8, 24)
    area = {'bounds': [west, south, west+width, south+height], 'rows': n, 'cols': n, 'terrain_m': [rng.uniform(10, 14) for _ in range(n*n)],
            'building_m': [0.]*(n*n), 'outlines': outlines}
    site = station(rng, west+width*rng.uniform(.3, .5), south+height*rng.uniform(.05, .3))
    site['height_m'] = rng.uniform(20, 60)
    settings = conditions(rng, site)
    settings['altitude_m'] = rng.uniform(30, 70)
    return area, site, settings, {'lon': west+width*rng.uniform(.5, .7), 'lat': south+height*rng.uniform(.05, .3), 'rx_dbm': -80.125}


def limits(rng, kind, over):
    """As many buildings, edges and corners as are looked at, or one more (`over`)."""
    area, site, settings, probe = town(rng)
    area['outlines'] = area['outlines'] or []  # an empty district has none
    west, south, east, north = area['bounds']

    def ring(corners, left, bottom, size):
        points = [[left+size*(1+math.cos(2*math.pi*k/corners))/2, bottom+size*(1+math.sin(2*math.pi*k/corners))/2] for k in range(corners)]
        return [*points, list(points[0])]
    size = min(east-west, north-south)*.01
    if kind == 0:
        small = {'id': 1, 'height_m': 4., 'rings': [ring(3, west, south, size)]}
        area['outlines'] = [small]*(3000 + over)
    elif kind == 1:
        area['outlines'].append({'id': 'round', 'height_m': 30., 'rings': [ring(2048 + over, west+size, south+size, size*30)]})
    elif kind == 2:  # the edges of one building count together
        area['outlines'].append({'id': 'round', 'height_m': 30., 'rings': [ring(1024, west+size, south+size, size*30), ring(1024 + over, west+size, south+size, size*10)]})
    else:
        area['outlines'] = [{'id': k, 'height_m': 30., 'rings': [ring(2000, west+size*4*k, south+size, size*3)]} for k in range(10)]
        if over:
            area['outlines'].append({'id': 'more', 'height_m': 30., 'rings': [ring(3, west, south, size)]})
    settings.setdefault('altitude_m', 50)
    probe['rx_dbm'] = -70.
    return area, site, settings, probe


def refused(rng):
    """One thing wrong with the outlines, the area, the station or the numbers beside them."""
    area, site, settings, probe = lattice(rng)
    kind = rng.random()
    if kind < .7:
        outline = rng.choice(area['outlines'])
        ring = outline['rings'][0]
        what = rng.randrange(12)
        if what == 0:
            outline.pop(rng.choice(('id', 'rings', 'height_m')))
        elif what == 1:
            outline['height_m'] = rng.choice((*WRONG, -.001, 2500.0001, '30', 2.5e3))
        elif what == 2:
            ring[-1] = [ring[0][0], ring[0][1]+1e-12]
        elif what == 3:
            del ring[rng.randrange(0, 3):rng.randrange(2, 5)]
        elif what == 4:
            ring[rng.randrange(len(ring))] = rng.choice((*WRONG, [1, 2, 3], ['a', 'b'], [None, 1]))
        elif what == 5:
            outline['rings'] = rng.choice(([], None, 5, [5], [None], 'ring', [ring, []], [ring, ring], {}, {0: ring}))
        elif what == 6:
            area['outlines'][0] = rng.choice((None, 5, [], [1], 'x', {}))
        elif what == 7:
            area['outlines'] = rng.choice((5, 'outlines', {'a': 1}, True, tuple(area['outlines']), 0, ''))
        elif what == 8:
            ring[1][rng.randrange(2)] = rng.choice((*WRONG, 200., -200.))
        elif what == 9:
            outline['id'] = rng.choice((None, 5, 5.0, ('a', 1), '', 'é가', True))
        elif what == 10:
            ring[1:1] = [list(ring[0])]*rng.randrange(1, 3)
        else:
            outline['rings'] = [tuple(tuple(point) for point in ring)]
    elif kind < .8:
        area[rng.choice(('bounds', 'rows', 'cols', 'terrain_m', 'building_m'))] = rng.choice(WRONG)
    elif kind < .9:
        site[rng.choice(('id', 'service', 'lon', 'lat', 'height_m', 'frequency_mhz', 'bandwidth_mhz', 'eirp_dbm', 'azimuth_deg'))] = rng.choice(WRONG)
    elif kind < .95:
        settings['reflection_loss_db'] = rng.choice((None, 'x', '7.5', True, 5, 61.5, [], float('inf')))
    else:
        probe.pop(rng.choice(('lon', 'lat', 'rx_dbm')))
    return area, site, settings, probe
