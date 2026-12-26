"""engine/simulation/landing_assist/site.py: the deck laid out from a vertiport record."""


def cases(rng, count):
    yield None, {}
    yield {'latitude': 37.5}, {}
    yield {'longitude': 127.}, {}
    while True:
        record = {'latitude': rng.uniform(33, 39), 'longitude': rng.choice((127, rng.uniform(124, 131)))}
        for name, choices in {'id': ('VP001', '', None, 7, 7.5, 'site'), 'name': ('여의도', '', None, 12), 'heading_deg': (0, None, 53., rng.uniform(-10, 370)),
                              'vehicle_d_m': (0, None, 16, 16., rng.uniform(5, 30)), 'platform_height_m': (0, 0., None, 30, rng.uniform(1, 90)),
                              'landing_height_m': (0, None, 12.5, rng.uniform(1, 90))}.items():
            if rng.random() < .6:
                record[name] = rng.choice(choices)
        if rng.random() < .05:
            del record[rng.choice(('latitude', 'longitude'))]
        yield record, {name: rng.uniform(.5, 3) for name in ('tlof', 'fato', 'safety') if rng.random() < .15}


def refuses(item, name):
    """Whether a value stays as it was made."""
    try:
        setattr(item, name, None)
    except AttributeError:
        return True
    return False


def run(case):
    from engine.simulation.landing_assist import site as module
    record, sizes = case
    site = module.default_site() if record is None else module.site_from_vertiport(record, **sizes)
    pad = site.pad
    return (site.describe(), (site.id, site.name, site.latitude, site.longitude, site.heading_deg), site.neighbour_pads, site.stands,
            (pad.tlof_radius_m, pad.fato_radius_m, pad.safety_radius_m, tuple(pad.deck_bounds_m), pad.deck_height_m, pad.vehicle_d_m),
            [(item.id, item.label, item.kind, item.x, item.y, tuple(item.size), item.yaw_deg, item.base_z) for item in site.structures],
            dict(module.DEFAULT_VERTIPORT), refuses(site, 'pad'), refuses(site.structures[0], 'x'))
