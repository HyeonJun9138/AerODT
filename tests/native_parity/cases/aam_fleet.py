"""models/aam_fleet.py: which airframe fits a deck, who flies what, and who carried how many."""
from math import inf, nextafter

STRICT_NUMBERS = True

EXTENTS = dict(kp2a=10., joby_s4=13.9, x_57=10.987743, amvlab_evtol=15.8, nasa_quadrotor_rpm=22.195507, projectairsim_airtaxi=10.86064)
ASSETS = (*EXTENTS, 'kp2a_skid', 'nasa_lift_cruise', 'nasa_qsmr')
UNKNOWN = ('kp2c', 'nobody', '', None)
PORTS = ('VP001', 'VP002', 'VP003', '여의도')


def cases(rng, count):
    yield 'catalog',
    yield from (('fits', {}, asset) for asset in ASSETS + UNKNOWN)
    for asset in ('kp2a', 'nobody', None):
        yield from (('fits', dict(dimensions=dict(vehicle_d_m=size)), asset) for size in ('wide', '', ' ', '1e3', 'nan', [5], True))
    yield from edges()
    # as many flights and seats: the name decides, not who comes first
    tails = dict(A0='kp2a', A1='joby_s4', A2='nasa_qsmr', A3='amvlab_evtol', A4='x_57')
    yield 'breakdown', tails, []
    yield 'breakdown', tails, [dict(aircraft_id=tail, passengers=2, ground_mode='carrier') for tail in tails], False
    yield 'breakdown', tails, [dict(aircraft_id=tail, passengers=2, ground_mode='carrier') for tail in reversed(tails)]
    while True:
        what = rng.random()
        if what < .55:
            deck = layout(rng)
            named = [item['id'] for group in ('gates', 'fatos') for item in deck.get(group) or ()] or ['G1']
            yield ('fits', deck, rng.choice(ASSETS if rng.random() < .9 else UNKNOWN), rng.choice((None, '', 'G9', *named)),
                   rng.choice((None, 'F9', *named)))
        elif what < .85:
            decks = {port: layout(rng) for port in PORTS if rng.random() < .95}
            gates = [item['id'] for deck in decks.values() for item in deck.get('gates') or ()] or ['G1']
            rows = [dict(aircraft_id=f'A{index}', vertiport=rng.choice(PORTS), seats=rng.choice((2, 4, 4, 6, 6, 8)),
                         stand=rng.choice((None, *gates))) for index in range(rng.choice((0, 1, 5, 25, 90)))]
            links = [(rng.choice(PORTS), rng.choice(PORTS + ('VP404',))) for _ in range(rng.randrange(9))]
            yield 'assign', rows, decks, links if rng.random() < .5 else dict.fromkeys(links, ())
        else:
            inventory = {f'A{index}': rng.choice(ASSETS if rng.random() < .99 else UNKNOWN[:3]) for index in range(rng.choice((0, 1, 6, 30)))}
            flights = [dict({rng.choice(('passenger_count', 'passengers')): rng.randrange(7)}, aircraft_id=rng.choice((*inventory, *inventory, 'A3')),
                            ground_mode=rng.choice(('carrier', 'taxi', None))) for _ in range(rng.randrange(40))]
            if flights and rng.random() < .1:
                flights[0].update(passenger_count=1, passengers=2)
            if flights and rng.random() < .05:
                flights[-1].pop(rng.choice(('aircraft_id', 'ground_mode')))
            yield 'breakdown', inventory, flights, rng.random() < .6


def edges():
    """Decks that take an airframe with nothing to spare, and the next smaller ones."""
    for asset, extent in EXTENTS.items():
        for design in (extent, nextafter(extent, 0), nextafter(extent, inf)):
            yield 'fits', dict(dimensions=dict(vehicle_d_m=design)), asset
            yield 'fits', dict(dimensions={}, vehicle_d_m=design), asset
        for group, field, share in (('gates', 'radius_m', .6), ('fatos', 'radius_m', .75), ('fatos', 'tlof_radius_m', .415)):
            radius = share * extent - .005
            while radius + .005 >= share * extent:
                radius = nextafter(radius, 0)
            for _ in range(3):
                pad = dict(dict(id='P', radius_m=99., tlof_radius_m=99.), **{field: radius})
                yield 'fits', {group: [dict(id='other', radius_m=1.), pad]}, asset, 'P', 'P'
                radius = nextafter(radius, inf)


def layout(rng):
    """The markings of a deck as vertiport_layout writes them; now and then one is missing."""
    scale = rng.choice((8., 11.5, 13.9, 15.8, 15.81, 20., rng.uniform(5, 25)))
    gates = [dict(id=f'G{index}', radius_m=round(rng.choice((.6, .59, .7)) * scale, 2)) for index in range(1, rng.choice((2, 4, 12)))]
    fatos = [dict(id=f'F{index}', radius_m=rng.choice((.75, .7, 1.)) * scale, tlof_radius_m=rng.choice((.415, .4, .5)) * scale)
             for index in range(1, rng.choice((2, 3)))]
    if rng.random() < .1:
        del rng.choice(gates + fatos)['radius_m']
    deck = dict(gates=gates, fatos=fatos)
    if rng.random() < .8:
        deck['dimensions'] = rng.choice((dict(vehicle_d_m=scale), dict(vehicle_d_m=0), {}, None))
    if rng.random() < .3:
        deck['vehicle_d_m'] = rng.choice((scale, 14, 0, None))
    for group in ('gates', 'fatos'):
        if rng.random() < .05:
            deck[group] = rng.choice(([], None))
    if rng.random() < .05:  # numbers that somebody wrote as texts
        for record in (deck, deck.get('dimensions') or {}, *(deck.get('gates') or ()), *(deck.get('fatos') or ())):
            for name, value in record.items():
                if isinstance(value, (int, float)) and value:
                    record[name] = rng.choice((str(value), f' {value} ', repr(float(value))))
    return deck


def run(case):
    from models import aam_fleet
    what, *given = case
    if what == 'breakdown':
        inventory, flights, *reservations = given
        return aam_fleet.breakdown(inventory, iter(flights), **dict(zip(('reservations',), reservations)))
    return getattr(aam_fleet, what)(*given)
