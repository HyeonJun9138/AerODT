"""engine/simulation/radio_coverage.py: received power, its quality and coverage over an area, along a route and at one point."""
import copy
import math

STRICT_NUMBERS = True  # the answer is written as JSON for the page

SERVICES = ('vhf', 'lte', 'nr', 'adsb')
WRONG = (None, True, False, 'x', '12', '', (), [], [1, 2], [1, 2, 3, 4], {}, {'lon': 1}, float('nan'), float('inf'), -float('inf'),
         10**400, -10**400, 1e9, -1e9, 2**70, 0, -1, 1.5, 3.0, 5, 128, 129, 1000, b'x', {1, 2})


def cases(rng, count):
    yield from at_the_limits()
    while True:
        kind = rng.random()
        if kind < .22:
            yield refused(rng)
        elif kind < .47:
            yield round_numbers(rng)
        elif kind < .475:
            yield study(rng, rng.randrange(60, 129), rng.randrange(60, 129))
        elif kind < .5:
            yield long_route(rng)
        else:
            yield study(rng, rng.randrange(2, 22), rng.randrange(2, 22))


def run(case):
    from engine.simulation import radio_coverage
    what, area, sites, settings, view = case
    if what == 'validate':
        return radio_coverage.validate_inputs(area, sites, settings)
    if view == 'none given':
        return radio_coverage.analyze(area, sites, settings)
    return radio_coverage.analyze(area, sites, settings, view_bounds=view)


def at_the_limits():
    """Every number of an input at the ends of what is allowed and just past them."""
    area = {'bounds': [127., 37.5, 127.02, 37.52], 'rows': 3, 'cols': 4, 'terrain_m': [20.]*12, 'building_m': [0.]*12}
    mast = {'id': 'S', 'service': 'lte', 'lon': 127.01, 'lat': 37.51, 'height_m': 30, 'frequency_mhz': 1800., 'bandwidth_mhz': 10., 'eirp_dbm': 43}

    def ends(low, high):
        return low, math.nextafter(low, -math.inf), high, math.nextafter(high, math.inf)
    for key, low, high in (('height_m', .1, 1000.), ('frequency_mhz', 30., 100000.), ('bandwidth_mhz', .001, 1000.), ('eirp_dbm', -100., 100.),
                           ('azimuth_deg', 0., 360.), ('tilt_deg', -90., 90.), ('h_beam_deg', 1., 360.), ('v_beam_deg', 1., 180.)):
        for value in (*ends(low, high), None, 'x'):
            yield 'validate', area, [dict(mast, **{key: value})], {'service': 'lte'}, None
    for key, low, high in (('altitude_m', 0., 10000.), ('sensitivity_dbm', -200., 0.), ('min_sinr_db', -40., 100.), ('noise_figure_db', 0., 40.),
                           ('aircraft_eirp_dbm', -100., 100.)):
        for value in (*ends(low, high), None, 'x'):
            yield 'validate', area, [mast], {'service': 'lte', key: value}, None
    for name in ('', ' ', 'x', 'x'*80, 'x'*81, ' '+'x'*80, ' '+'x'*81, '\ud55c'*80, '\ud55c'*81):
        yield 'validate', area, [dict(mast, id=name)], {'service': 'lte'}, None
    for service, frequency, band in (('lte', 40., 80.), ('lte', 40., math.nextafter(80., 0.)), ('lte', 40., 81.), ('adsb', 1090, 2.), ('adsb', 1091., 2.),
                                     ('adsb', 1090., 1000.), ('5g', 40., 1.)):
        yield 'validate', area, [dict(mast, service=service, frequency_mhz=frequency, bandwidth_mhz=band)], {'service': 'lte'}, None
    for sites in ([mast]*2, ['mast'], [dict(mast, id=f'S{i}') for i in range(16)], [dict(mast, id=f'S{i}') for i in range(17)]):
        yield 'validate', area, sites, {'service': 'lte'}, None
    for points in (128, 129):
        yield 'validate', area, [mast], {'service': 'lte', 'route': [[127. + .0001*i, 37.51] for i in range(points)]}, None
    for bounds in ((179.98, 0., 180., .01), (179.98, 0., 180.0001, .01), (0., 84.99, .01, 85.), (0., 84.99, .01, 85.0001), (0., 0., .8983, .01), (0., 0., .8984, .01),
                   (0., 0., .01, .8983), (0., 0., .01, .8984), (0., 0., 8.98e-6, .01), (0., 0., 8.99e-6, .01), (0., 0., .01, 8.98e-6), (0., 0., .01, 8.99e-6),
                   (0., 0., 0., .01), (0., 0., .01, 0.), (.01, 0., 0., .01), (0., 0., 2.1, .01), (0., 84.9, 2., 85.), (0., 84.9, 2.1, 85.)):
        yield 'validate', dict(area, bounds=list(bounds)), [], {'service': 'lte'}, None


def study(rng, rows, cols):
    """An area with rolling ground, roofs, perhaps gaps, and up to seven sites anywhere on it."""
    area = heights(rng, rows, cols)
    west, south, east, north = area['bounds']
    across, along = (east-west)/(cols-1), (north-south)/(rows-1)
    sites = [site(rng, f'S{index}', area) for index in range(rng.choice((0, 1, 1, 2, 2, 3, 4, 7)))]
    if sites and rng.random() < .3:  # the same again: only the id decides
        sites.append(dict(rng.choice(sites), id=rng.choice(('A-same', 'S0-', 'Z', 'a'))))
    rng.shuffle(sites)
    asked = rng.choice(sites) if sites and rng.random() < .85 else {}  # mostly a service that is there
    settings = {'service': asked.get('service', asked.get('preset', rng.choice(SERVICES)))}
    for key, values in (('altitude_m', (0, 30, 120, 60.5, 300, rng.uniform(5, 300))), ('sensitivity_dbm', (-100, -70, -55, -90.5)),
                        ('min_sinr_db', (6, 20, 45, -3, 0.5)), ('noise_figure_db', (7, 0, rng.uniform(0, 12))),
                        ('aircraft_eirp_dbm', (51, 40.5, -100))):
        if rng.random() < .75:
            settings[key] = rng.choice(values)
    if rng.random() < .85:
        settings['probe'] = probe(rng, area, sites)
    if rng.random() < .5:
        points = [place(rng, area) for _ in range(rng.randrange(1, 6))]
        if rng.random() < .4:  # node to node, and one point twice
            points += [[west+across*rng.randrange(cols), south+along*rng.randrange(rows)] for _ in range(3)]
            points.insert(1, list(points[0]))
        settings['route'] = rng.choice((points, tuple(map(tuple, points)), []))
    view = rng.choice(('none given', None, None, None, box(rng, area), box(rng, area), tuple(area['bounds'])))
    for _ in range(3 if rng.random() < .1 else 0):
        settings[rng.choice(('note', 'reflection_loss_db'))] = rng.random()  # members nobody asks for
    return ('study', area, sites, settings, view)


def heights(rng, rows, cols):
    n = rows*cols
    rough = rng.choice((0., 1., 12., 60.))
    ground = [rng.uniform(20, 20+rough) for _ in range(n)]
    roofs = [0. if rng.random() < .85 else rng.uniform(5, 90) for _ in range(n)]
    if rng.random() < .3:  # one ridge or one row of houses across the area
        line = rng.randrange(cols)
        for row in range(rows):
            rng.choice((ground, roofs))[row*cols+line] = rng.uniform(30, 160)
    if rng.random() < .35:
        for _ in range(max(1, n//rng.choice((8, 40, 200)))):
            rng.choice((ground, roofs))[rng.randrange(n)] = None
    if rng.random() < .2:
        ground = [value if value is None else round(value) for value in ground]
    west, south = rng.choice((126.9, -73.2, 0., 179.5))+rng.random()*.05, rng.choice((37.5, -33.1, 0., 84.8))+rng.random()*.05
    return {'bounds': [west, south, west+rng.choice((.0005, .004, rng.uniform(.005, .06))), south+rng.choice((.0005, .004, rng.uniform(.005, .05)))],
            'rows': rows, 'cols': cols, 'terrain_m': ground, 'building_m': roofs, 'outlines': [], 'name': 'an area'}


def place(rng, area):
    west, south, east, north = area['bounds']
    return [rng.uniform(west, east), rng.uniform(south, north)]


def box(rng, area):
    a, b = place(rng, area), place(rng, area)
    return [min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])]


def site(rng, key, area):
    west, south, east, north = area['bounds']
    service = rng.choice(('vhf', 'lte', 'lte', 'nr', 'nr', 'adsb'))
    node = [west+(east-west)/(area['cols']-1)*rng.randrange(area['cols']), south+(north-south)/(area['rows']-1)*rng.randrange(area['rows'])]
    lon, lat = rng.choice((place(rng, area), place(rng, area), [min(east, node[0]), min(north, node[1])], [west, north], [east, south]))
    made = {'id': key, rng.choice(('service', 'preset')): service, 'lon': lon, 'lat': lat, 'height_m': rng.choice((1, .1, 30, rng.uniform(1, 90))),
            'frequency_mhz': 1090 if service == 'adsb' else rng.choice((30, 125., 800., 1800., 1805., 1810., 3500, 1090.)),
            'bandwidth_mhz': rng.choice((1, 10., 20., .025, 59)), 'eirp_dbm': rng.choice((rng.uniform(20, 60), 43, -100, 100))}
    if rng.random() < .7:
        made.update(azimuth_deg=rng.choice((0, 360, 90, rng.uniform(0, 360))), tilt_deg=rng.choice((0, rng.uniform(-10, 10))),
                    h_beam_deg=rng.choice((360, 360., 65, 120.)), v_beam_deg=rng.choice((180, 10., 6)))
    if service == 'adsb' and rng.random() < .3:
        made['eirp_dbm'] = rng.choice((None, 'none', 1e9))  # nobody asks a receiver
    if rng.random() < .1:
        made.update(service=service, preset='another')
    return made


def probe(rng, area, sites):
    kind = rng.random()
    if kind < .1:
        return None
    if sites and kind < .4:  # over a site, or a hair beside it
        chosen = rng.choice(sites)
        lon, lat = chosen['lon'], chosen['lat']
        beside = rng.choice((0., 1e-13, 3e-12, 9e-12, 2e-11, 1e-10, 1e-8, 1e-5))
        return [min(area['bounds'][2], lon+rng.choice((beside, 0.))), min(area['bounds'][3], lat+beside)]
    return rng.choice((place(rng, area), tuple(place(rng, area)), [area['bounds'][0], area['bounds'][1]]))


def round_numbers(rng):
    """Heights, distances and thresholds that meet exactly: a roof as high as the antenna, two equal sites, points on nodes."""
    rows, cols = rng.randrange(2, 9), rng.randrange(2, 9)
    step = rng.choice((1/1024, 1/4096, 1/65536))
    west, south = rng.choice((0., 127., -8.)), rng.choice((0., 37., -64.))
    levels = rng.choice(((0,), (0, 10), (10, 10., 20)))
    ground = [rng.choice(levels) for _ in range(rows*cols)]
    roofs = [rng.choice((0, 0, 0, 10, 20, 50)) for _ in range(rows*cols)]
    if rng.random() < .2:
        rng.choice((ground, roofs))[rng.randrange(rows*cols)] = None
    area = {'bounds': [west, south, west+step*(cols-1), south+step*(rows-1)], 'rows': rows, 'cols': cols, 'terrain_m': ground, 'building_m': roofs}

    def node():
        return [west+step*rng.randrange(0, 2*cols-1)/2, south+step*rng.randrange(0, 2*rows-1)/2]
    service = rng.choice(('vhf', 'lte', 'lte', 'nr', 'adsb'))
    sites = []
    for index in range(rng.choice((0, 1, 2, 2, 3, 4))):
        lon, lat = node()
        sites.append({'id': rng.choice('CBA')+str(index), 'service': service if rng.random() < .7 else rng.choice(SERVICES), 'lon': lon, 'lat': lat,
                      'height_m': rng.choice((10, 20, 50)), 'frequency_mhz': 1090, 'bandwidth_mhz': rng.choice((10, 10, 20)),
                      'eirp_dbm': rng.choice((30, 40)), 'azimuth_deg': rng.choice((0, 90, 180, 270)), 'tilt_deg': rng.choice((0, 0, 45, -45)),
                      'h_beam_deg': rng.choice((360, 90, 180)), 'v_beam_deg': rng.choice((180, 90))})
        if rng.random() < .3:  # its band starts where the other one ends
            sites[-1]['frequency_mhz'] = 1090 if sites[-1]['service'] == 'adsb' else rng.choice((1100, 1080, 1095))
    if len(sites) > 1 and rng.random() < .5:
        sites[0].update(lon=sites[1]['lon'], lat=sites[1]['lat'])
    over = rng.choice(sites) if sites and rng.random() < .5 else None
    settings = {'service': service, 'altitude_m': rng.choice((0, 10, 20, 50, 100)), 'noise_figure_db': 0, 'sensitivity_dbm': rng.choice((-200, -90, 0)),
                'min_sinr_db': rng.choice((-40, 0, 10)), 'aircraft_eirp_dbm': rng.choice((30, 40)), 'probe': node()}
    if over:  # exactly one metre apart, or less than one wave
        settings.update(probe=[over['lon'], over['lat']], altitude_m=over['height_m']+rng.choice((-1, 0, 1, 2, .5)))
        if over['service'] != 'adsb' and rng.random() < .4:
            over['frequency_mhz'] = rng.choice((150, 299.792458, 149.896229, 30))
    if rng.random() < .5:
        settings['route'] = [node() for _ in range(rng.randrange(1, 5))]
    view = None
    if rng.random() < .2:
        a, b = node(), node()
        view = [min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])]
    return ('study', area, sites, settings, view)


def long_route(rng):
    """A route about as long as the longest one that is answered."""
    cols = 128
    west, step = 126., 1/8192
    area = {'bounds': [west, 37., west+step*(cols-1), 37.01], 'rows': 2, 'cols': cols, 'terrain_m': [5.]*2*cols, 'building_m': [0.]*2*cols}
    legs, left = [], rng.choice((2046, 2047, 2048, 2049, 2050, rng.randrange(1, 4000)))-1
    while left > 0 and len(legs) < 127:
        legs.append(min(left, 127))
        left -= legs[-1]
    at, forward, route = 0, True, [[west, 37.]]
    for leg in legs:
        at = leg if forward and at == 0 else at-leg if at-leg >= 0 else at+leg
        forward = not forward
        route.append([west+step*max(0, min(cols-1, at)), 37.])
    if rng.random() < .3:
        route += [[west, 37.+1e-3*rng.random()]]*rng.randrange(1, 4)
    sites = [site(rng, 'S', area)] if rng.random() < .5 else []
    return (rng.choice(('validate', 'validate', 'validate', 'study')), area, sites, {'service': 'lte', 'route': route}, 'none given')


def refused(rng):
    """An ordinary study with one to three things wrong: the first of them has to be named."""
    area = heights(rng, rng.randrange(2, 6), rng.randrange(2, 6))
    sites = [site(rng, f'S{index}', area) for index in range(rng.randrange(1, 4))]
    settings = {'service': rng.choice(SERVICES), 'altitude_m': 50, 'sensitivity_dbm': -90, 'min_sinr_db': 3, 'noise_figure_db': 5, 'aircraft_eirp_dbm': 40,
                'probe': place(rng, area), 'route': [place(rng, area) for _ in range(3)]}
    view = rng.choice((None, box(rng, area), place(rng, area), [1, 2, 3, 4], 'x', []))
    whole = {'area': area, 'sites': sites, 'settings': settings}
    for _ in range(rng.choice((1, 1, 1, 2, 3))):
        spoil(rng, whole)
    return (rng.choice(('validate', 'study')), whole['area'], whole['sites'], whole['settings'], view)


def spoil(rng, whole):
    kind = rng.random()
    if kind < .03:
        whole[rng.choice(('area', 'sites', 'settings'))] = rng.choice((None, 5, 'area', [], (), {}, True))
        return
    area, sites, settings = whole['area'], whole['sites'], whole['settings']
    if kind < .3 and isinstance(area, dict) and area:
        key = rng.choice(('bounds', 'bounds', 'rows', 'cols', 'terrain_m', 'building_m'))
        value = area.get(key)
        if isinstance(value, list) and value and rng.random() < .8:
            index = rng.randrange(len(value))
            near = value[index] if isinstance(value[index], (int, float)) else 0.
            value[index] = rng.choice((*WRONG, -1500, 11000, -1500.1, 11000.1, 2500, 2500.5, -.001, 180, 85, 85.1, 180.1, near+2, near+2.1, near+1e-7, near-1))
            if rng.random() < .1:
                value.append(0.) if rng.random() < .5 else value.pop()
        elif rng.random() < .15:
            area.pop(key, None)
        else:
            area[key] = rng.choice(WRONG)
            if key in ('rows', 'cols') and type(area[key]) is int and 2 <= area[key] <= 128 and rng.random() < .8:
                n = min(area['rows']*area['cols'], 200_000) if type(area.get('rows')) is int and type(area.get('cols')) is int else 4
                area.update(terrain_m=[1.]*n, building_m=[0.]*n)
    elif kind < .65 and isinstance(sites, (list, tuple)) and sites:
        chosen = rng.randrange(len(sites))
        if rng.random() < .05:
            whole['sites'] = rng.choice((tuple(sites), sites*6, [*sites, rng.choice(WRONG)], [*sites, copy.deepcopy(sites[0])]))
            return
        entry = sites[chosen]
        if not isinstance(entry, dict):
            return
        key = rng.choice(('id', 'id', 'service', 'preset', 'lon', 'lat', 'height_m', 'frequency_mhz', 'bandwidth_mhz', 'eirp_dbm', 'azimuth_deg',
                          'tilt_deg', 'h_beam_deg', 'v_beam_deg'))
        if rng.random() < .15:
            entry.pop(key, None)
        elif key == 'id':
            entry[key] = rng.choice((*WRONG, ' ', '\t\n\u3000\x85', '\x1c \x1f', ' a ', 'x'*80, 'x'*81, ' '+'y'*80+'\u2003', '\u2000'+'y'*81, '가'*80, '가'*81,
                                     '\U0001f6e9'*80, 'S0', 'S1', '\ud800', 'z\x00', '\u200b'))
        elif key in ('service', 'preset'):
            entry[key] = rng.choice((*WRONG, *SERVICES, 'VHF', 'lte '))
        elif key == 'frequency_mhz':
            entry[key] = rng.choice((*WRONG, 30, 29.99, 100000, 100000.5, 1090, 1090.0, 1090.1))
            if rng.random() < .3:
                entry['bandwidth_mhz'] = rng.choice((60, 59.99, 200, 1000))
        else:
            entry[key] = rng.choice((*WRONG, .1, .09, .001, .0009, 1000.1, 100, -100, 100.1, -100.1, 360, 360.1, 90, -90, 90.1, -90.1, 180, 180.1, .99, 2000))
    elif isinstance(settings, dict) and settings:
        key = rng.choice(('service', 'altitude_m', 'sensitivity_dbm', 'min_sinr_db', 'noise_figure_db', 'aircraft_eirp_dbm', 'probe', 'route', 'route'))
        value = settings.get(key)
        if rng.random() < .15:
            settings.pop(key, None)
        elif isinstance(value, list) and value and rng.random() < .6:
            index = rng.randrange(len(value))
            if isinstance(value[index], list) and rng.random() < .7:
                value[index][rng.randrange(2)] = rng.choice(WRONG)
            else:
                value[index] = rng.choice(WRONG)
        elif key == 'route':
            settings[key] = rng.choice((*WRONG, value*50 if isinstance(value, list) else value, tuple(value) if isinstance(value, list) else value))
        else:
            settings[key] = rng.choice((*WRONG, *SERVICES, 10000, 10000.1, -.1, 0, -200, -200.1, .1, -40, -40.1, 100, 100.1, 40, 40.1, -100, -100.1, math.pi))
