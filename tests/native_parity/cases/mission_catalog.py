"""mission/catalog.py: the pilot's modes, the wind a pilot sets and the angles of the KP2C's panels."""
STRICT_NUMBERS = True
BAD = None, True, '3', [], {}, float('nan'), float('inf'), -float('inf')


def cases(rng, count):
    yield 'modes',
    for wind in (True, False, None, 1, 0, 'north', [], (1, 2), {}, {'speed_mps': 3}, {'from_deg': 90}, {'speed_mps': 0, 'from_deg': 90},
                 {'speed_mps': 0., 'from_deg': 90}, {'speed_mps': 0, 'from_deg': 200, 'profile': 'gust'}, {'speed_mps': -0., 'from_deg': 200}):
        yield 'wind_ned', wind
    yield 'kp2c_runway_panels', {'aileron_deg': 1., 'elevator_deg': 2.}
    yield 'kp2c_field_panels', {'WingL': 1., 'WingR': 2.}, 10., 20.
    while True:
        kind = rng.random()
        if kind < .4:
            speed = rng.choice([0, 15, 15.000001, -.0001, rng.uniform(0, 15), rng.uniform(-2, 18), rng.choice(BAD)])
            origin = rng.choice([0, 360, -360, 720, 720.5, -361, rng.uniform(-360, 720), rng.uniform(-360, 720), rng.choice(BAD)])
            yield 'wind_ned', {'speed_mps': speed, 'from_deg': origin}
        elif kind < .7:
            yield 'kp2c_runway_panels', {name: angle(rng) for name in ('aileron_deg', 'elevator_deg', 'rudder_deg')}
        else:
            surfaces = {name: angle(rng) for name in ('WingL', 'WingR', 'Elevator')}
            wing = rng.uniform(5., 25.)
            yield 'kp2c_field_panels', surfaces, rng.choice([0., wing, rng.uniform(0, wing), rng.uniform(0, 40)]), wing


def angle(rng):
    return rng.choice([0., -0., 20., -20., 23., -23., rng.uniform(-35., 35.), rng.uniform(-35., 35.)])


def run(case):
    from solutions.aam.flight_simulation.mission import catalog
    name, *arguments = case
    if name == 'modes':
        return catalog.MODES, catalog.KP2C_PANEL_STOPS_DEG
    return getattr(catalog, name)(*arguments)
