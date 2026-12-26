"""engine/contracts/landing_assist.py: the pad and a sensor's sweep give back what they were made of."""


def cases(rng, count):
    while True:
        if rng.random() < .3:
            yield 'pad', [rng.uniform(1, 20) for _ in range(3)], tuple(rng.uniform(-60, 60) for _ in range(4)), rng.uniform(5, 60), rng.choice((16, 9.7)), rng.random() < .5
            continue
        many = rng.choice((0, 1, 2, rng.randrange(40)))
        points = [[rng.uniform(-50, 50) for _ in range(3)] for _ in range(many)]
        ids = rng.choice((None, [rng.randrange(-2, 120) for _ in range(many)]))
        origin = tuple(rng.choice((0, rng.uniform(-400, 400))) for _ in range(3))
        yield 'sweep', rng.choice(('belly', 'vertiport_lidar')), rng.choice((0, rng.uniform(0, 80))), rng.uniform(0, 80), origin, points, ids, rng.random() < .5


def refuses(item, name):
    """Whether a value stays as it was made."""
    try:
        setattr(item, name, None)
    except AttributeError:
        return True
    return False


def run(case):
    import numpy as np
    from engine.contracts.landing_assist import PadGeometry, SensorSweep
    if case[0] == 'pad':
        radii, bounds, height, size, named = case[1:]
        names = ('tlof_radius_m', 'fato_radius_m', 'safety_radius_m', 'deck_bounds_m', 'deck_height_m', 'vehicle_d_m')
        values = (*radii, bounds, height, size)
        pad = PadGeometry(**dict(zip(names, values))) if named else PadGeometry(*values)
        return [getattr(pad, name) for name in names], refuses(pad, names[0])
    sensor, measured, delivered, origin, points, ids, named = case[1:]
    points = np.asarray(points, np.float32).reshape(-1, 3)
    ids = None if ids is None else np.asarray(ids, np.int32)
    if named:
        sweep = SensorSweep(sensor_id=sensor, measured_s=measured, delivered_s=delivered, origin=origin, points=points, truth_ids=ids)
    else:
        sweep = SensorSweep(sensor, measured, delivered, origin, points, *(() if ids is None else (ids,)))
    return (sweep.sensor_id, sweep.measured_s, sweep.delivered_s, tuple(sweep.origin), sweep.points, sweep.truth_ids, len(sweep.points),
            refuses(sweep, 'measured_s'))
