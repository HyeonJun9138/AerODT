"""The parts of the landing perception by themselves: groups of cells and their shape, the grid, the tracker, the maps, the judgement of the pad."""
COMPARE_INPUTS = False
KINDS = ('groups', 'grid', 'tracker', 'groups', 'pad', 'maps', 'rules', 'quality')
CLASSES = ('person', 'vehicle', 'aircraft', 'debris', 'structure')


def cases(rng, count):
    for index in range(count):
        yield KINDS[index % len(KINDS)], rng.randrange(0, 2**31), index


def exact(value):
    """An array as its bytes, everything else as it is."""
    import hashlib
    import numpy as np
    if isinstance(value, np.ndarray):
        return str(value.dtype), value.shape, hashlib.sha256(value.tobytes()).hexdigest()[:16]
    if isinstance(value, (list, tuple)):
        return [exact(item) for item in value]
    if isinstance(value, dict):
        return {name: exact(value[name]) for name in sorted(value)}
    # The old calculation let some of its numbers out as numpy's.
    return float(value) if isinstance(value, np.floating) else value


def structures_of(rng):
    """As a site describes them, with some at the round distances where a comparison turns."""
    items = []
    for _ in range(rng.integers(0, 6)):
        x, y = (float(v) for v in (rng.integers(-24, 24, 2) if rng.random() < .4 else rng.uniform(-28, 28, 2)))
        base = {'x': x, 'y': y, 'yaw_deg': float(rng.choice([0., 90., rng.uniform(-180, 180)])), 'base_z': float(rng.choice([0., .4]))}
        if rng.random() < .6:
            size = [float(v) for v in (rng.integers(1, 9, 3) if rng.random() < .4 else rng.uniform(.1, 14, 3))]
            items.append({'kind': 'box', 'size': size, **base})
        else:
            items.append({'kind': 'cylinder', 'size': [float(rng.choice([1., rng.uniform(.2, 4)])), float(rng.uniform(.2, 6))], **base})
    for item in items:
        if rng.random() < .2:
            item.pop('yaw_deg'); item.pop('base_z')
    return items


def groups(rng, index):
    import numpy as np
    from intelligence.prediction.uam.landing_assist.objects import clusters, measure
    from intelligence.prediction.uam.landing_assist.observation_grid import GridSpec
    size = 64
    shape = index % 5
    if shape == 0:
        mask = rng.random((size, size)) < rng.choice([.01, .05, .15, .3, .6])
    elif shape == 1:  # a few boxes, whole or with holes
        mask = np.zeros((size, size), bool)
        for _ in range(rng.integers(1, 9)):
            y, x = rng.integers(0, size - 2, 2); h, w = rng.integers(1, 14, 2)
            mask[y:y + h, x:x + w] = rng.random(mask[y:y + h, x:x + w].shape) < rng.choice([.5, .9, 1.])
    elif shape == 2:  # lines, straight and slanted
        mask = np.zeros((size, size), bool)
        for _ in range(rng.integers(1, 6)):
            y, x = rng.integers(0, size, 2); dy, dx = rng.integers(-1, 2, 2)
            for k in range(rng.integers(1, 40)):
                if 0 <= y + k * dy < size and 0 <= x + k * dx < size:
                    mask[y + k * dy, x + k * dx] = True
    elif shape == 3:  # one great thing
        yy, xx = np.mgrid[0:size, 0:size] - rng.uniform(20, 44, (2, 1, 1))
        angle = rng.uniform(0, np.pi)
        u, v = np.cos(angle) * xx + np.sin(angle) * yy, -np.sin(angle) * xx + np.cos(angle) * yy
        mask = (np.abs(u) < rng.uniform(2, 34)) & (np.abs(v) < rng.uniform(1, 30))
    else:
        mask = rng.random((size, size)) < .02
        mask |= np.roll(mask, 1, int(rng.integers(0, 2)))
    if index % 97 == 0:
        mask[:] = index % 2 == 0
    if index % 7 == 0:  # up to the edges of the grid, on both sides of a row's end
        mask[rng.integers(0, size, 9), rng.choice([0, size - 1], 9)] = True
        mask[rng.choice([0, size - 1], 9), rng.integers(0, size, 9)] = True
    found = clusters(mask.ravel(), size)
    # Cells of a metre as they are flown with, and in every fourth case others whose middles are exact numbers too.
    cell = float(rng.choice([.5, .25, 2.])) if index % 4 == 1 else 1.
    centers, structures = GridSpec(cell_m=cell).centers, structures_of(rng)
    heights = np.where(rng.random(size * size) < .2, 0, rng.normal(1.5, 1.5, size * size)).astype(np.float32)
    if index % 3 == 0:
        heights = np.round(heights, 1)
    fresh = rng.random(size * size) < rng.uniform(0, 1.2)
    small = clusters(mask[:9, :9].ravel(), 9)
    return found, small, [exact(measure(group, centers, heights, fresh, cell, structures)) for group in found]


def pose_of(rng):
    return {'t': 0., 'x': float(rng.uniform(-20, 20)), 'y': float(rng.uniform(-20, 20)), 'z': float(rng.choice([1.4, rng.uniform(-1, 40)])), 'vx': 0., 'vy': 0.,
            'vz': 0., 'yaw_deg': 0., 'pitch_deg': 0., 'roll_deg': 0., 'phase': 'approach', 'grounded': False}


def grid(rng, index):
    import numpy as np
    from engine.contracts.landing_assist import SensorSweep
    from intelligence.prediction.uam.landing_assist.cell_models import RuleCellModel
    from intelligence.prediction.uam.landing_assist.observation_grid import GridSpec, ObservationGrid
    if index % 4 == 0:
        watched = ObservationGrid()
    else:
        bounds = tuple(float(v) for v in (-rng.uniform(5, 34), rng.uniform(5, 34), -rng.uniform(5, 34), rng.uniform(5, 34)))
        if index % 3 == 0:  # through the middles of cells
            bounds = tuple(float(np.floor(v)) + .5 for v in bounds)
        watched = ObservationGrid(GridSpec(), frames=int(rng.integers(1, 12)), deck_bounds=bounds)
    said = []
    t = float(rng.uniform(0, 5))
    for frame in range(int(rng.integers(1, 15))):
        watched.advance(t)
        for sensor in rng.choice(['nose_down', 'belly', 'left', 'right', 'vertiport_lidar', 'other'], rng.integers(0, 4)):
            count = int(rng.choice([0, 1, 40, 900]))
            points = np.column_stack([rng.normal(0, rng.choice([2, 12, 25]), (count, 2)), rng.choice([0., .12, .25, .3, 8., -3., -30., 1.7], count)])
            points[:, 2] += rng.normal(0, .05, count) * (rng.random(count) < .7)
            if frame % 3 == 0:
                points[:, :2] = np.round(points[:, :2] * 2) / 2
            origin = tuple(float(v) for v in rng.uniform(-30, 40, 3))
            sweep = SensorSweep(str(sensor), t - float(rng.choice([0., rng.uniform(0, .7)])), t, origin, points.astype(np.float32), None)
            if rng.random() < .5 and count:  # some returns at the edges of the vehicle's own space
                pose, reach = pose_of(rng), float(rng.choice([6.2, rng.uniform(2, 9)]))
                own = rng.random(count) < .4
                angle, far = rng.uniform(0, 2 * np.pi, count), reach * rng.choice([.5, .999, 1., 1.001], count)
                points[own, 0], points[own, 1] = (pose['x'] + far * np.cos(angle))[own], (pose['y'] + far * np.sin(angle))[own]
                points[own, 2] = (pose['z'] + rng.choice([.2999, .3, .3001, 2., 3.3999, 3.4, 3.4001], count))[own]
                sweep = SensorSweep(str(sensor), sweep.measured_s, t, origin, points.astype(np.float32), None)
                watched.add(sweep, pose, *([] if reach == 6.2 else [reach]))
            else:
                watched.add(sweep)
        if frame % 4 == 3 or frame < 2:
            features = watched.features(pose_of(rng) if rng.random() < .9 else None)
            rule = RuleCellModel() if index % 2 else RuleCellModel(float(rng.uniform(.1, .6)), int(rng.integers(1, 5)), int(rng.integers(1, 5)))
            said.append(exact([features, rule.predict(features), watched.age(), watched.age(t + 1.), watched.fresh(), watched.seen(), watched.recent_elevated(),
                               watched.recent_elevated(int(rng.integers(0, 14))), watched.dense(), watched.dense(int(rng.integers(0, 14)), int(rng.integers(1, 6))),
                               watched.returns_now(), watched.measured(), watched.heights(), np.array(watched.sources), np.array(watched.last_seen)]))
        t += float(rng.choice([.2, 2., rng.uniform(.01, 3)]))
    x, y = rng.uniform(-31.9, 31.9, (2, 200))
    places = [np.asarray(part) for part in GridSpec().index(x, y)] + [np.asarray(part) for part in GridSpec().index(x.astype(np.float32), y.astype(np.float32))]
    _, inside = GridSpec().index(x * 1.4, np.round(y * 1.4))
    return said, exact(places), exact(inside), exact(watched.centers), exact(watched.deck), watched.spec.count


def tracker(rng, index):
    from intelligence.prediction.uam.landing_assist.objects import ObjectTracker
    keeps = ObjectTracker() if index % 3 else ObjectTracker(float(rng.uniform(0, 6)))
    things = [[float(v) for v in rng.uniform(-15, 15, 2)] + [float(v) for v in rng.normal(0, 1.2, 2)] for _ in range(rng.integers(0, 9))]
    said, t = [], 0.
    for _ in range(int(rng.integers(2, 25))):
        found = []
        for thing in things:
            thing[0] += thing[2] * .2; thing[1] += thing[3] * .2
            if rng.random() < .85:
                x, y = (thing[0], thing[1]) if index % 2 else (round(thing[0]), round(thing[1]))
                if rng.random() < .1:  # as far from the last one as an object of this length may have come
                    x, y = float(rng.integers(-3, 4)), 0.
                found.append({'x': float(x), 'y': float(y), 'length_m': float(rng.choice([.5, 1.5, rng.uniform(.5, 12)])), 'class': str(rng.choice(CLASSES[:int(rng.integers(1, 6))])),
                              'confidence': float(rng.choice([.5, .8, rng.uniform(0, 1)])), 'label': 'kept'})
        said.append(exact(keeps.update(t, found)))
        t += float(rng.choice([.2, .2, 0., 1.]))
    return said



def pad(rng, index):
    import numpy as np
    from engine.contracts.landing_assist import PadGeometry
    from intelligence.prediction.uam.landing_assist.guidance import PadAreas, PadStatusFilter, advice, pad_status
    from intelligence.prediction.uam.landing_assist.observation_grid import GridSpec
    centers = GridSpec().centers
    tlof = float(rng.choice([6.6, .1, rng.uniform(1, 20)]))
    areas = PadAreas(centers, PadGeometry(tlof, tlof * 1.8, tlof * 2.4, (-30., 30., -30., 30.), 30., 16.))
    said = [exact(areas.tlof), exact(areas.fato)]
    for _ in range(12):
        n = len(centers)
        there = rng.choice([0., .001, .02, .3])
        probability = np.where(rng.random(n) < there, rng.choice([.5, .9]), rng.choice([0., .49])).astype(np.float32)
        fresh, seen = rng.random(n) < rng.choice([.5, .95, .96, 1.1]), rng.random(n) < rng.choice([.9, 1.1])
        how = {}
        if rng.random() < .6:
            how['strong'] = rng.random(n) < rng.choice([0., .5, 1.1])
        if rng.random() < .6:
            how['age'] = rng.choice([0., 4.9, 5., 5.1, np.inf], n, p=[.2] * 5) if rng.random() < .5 else np.full(n, rng.choice([1., 9.]))
        if rng.random() < .3:
            how['threshold'] = .9
        said.append(pad_status(areas, probability, fresh, seen, **how))
    steady = PadStatusFilter() if index % 2 else PadStatusFilter(*(int(v) for v in rng.integers(1, 5, 3)))
    said.append([steady.update(str(rng.choice(['clear', 'occupied', 'unconfirmed'], p=[.4, .4, .2]))) for _ in range(60)])
    said.append([advice(phase, status) for phase in ('approach', 'reposition', 'decision', 'descent', 'landed') for status in ('clear', 'occupied', 'unconfirmed')])
    return said


def maps(rng, index):
    from intelligence.prediction.uam.landing_assist.objects import known_cell_mask, structure_height_map
    from intelligence.prediction.uam.landing_assist.observation_grid import GridSpec
    centers, structures = GridSpec().centers, structures_of(rng)
    return exact([known_cell_mask(centers, structures), known_cell_mask(centers, structures, float(rng.choice([0., .5, 1., rng.uniform(0, 3)]))), structure_height_map(centers, structures),
                  structure_height_map(centers, structures, 2.)])


def rules(rng, index):
    import numpy as np
    from intelligence.prediction.uam.landing_assist.objects import RuleObjectModel
    rows = rng.uniform(0, 1, (200, 10)) * [5, 9, 6, 3, 3, 1, 1, 4, 1, .4]
    rows[::3, 1] = rng.choice([1.6, 4.6, 5.5], len(rows[::3])); rows[1::3, 3] = rng.choice([.75, 1.1], len(rows[1::3])); rows[2::7, 9] = .1
    return exact(RuleObjectModel().predict(rows.astype(np.float32)))


def quality(rng, index):
    import numpy as np
    from intelligence.prediction.uam.landing_assist.guidance import sensing, strong_evidence
    from intelligence.prediction.uam.landing_assist.observation_grid import GridSpec
    centers = GridSpec().centers
    n = len(centers)
    measured, known, confirmed = (rng.random(n) < share for share in (rng.choice([0., .4, 1.1]), .1, .2))
    persistence = rng.choice([0., .3, .6, .8, 1.], n).astype(np.float32)
    raised = (rng.random(n) < rng.choice([.05, .1, .4])).astype(np.float32)
    returns = rng.choice([1., 3.9, 4., 9.], n).astype(np.float32)
    pose = {name: float(value) for name, value in zip('xyz', rng.uniform(-20, 20, 3))}
    return sensing(centers, pose, measured, known, persistence, raised), exact(strong_evidence(measured, returns, persistence, rng.choice([.2, .3, .5], n).astype(np.float32), confirmed))


def run(case):
    import numpy as np
    kind, seed, index = case
    parts = {'groups': groups, 'grid': grid, 'tracker': tracker, 'pad': pad, 'maps': maps, 'rules': rules, 'quality': quality}
    # Which round of the kinds it is: the number of the case itself is always even for one kind and always odd for another.
    return parts[kind](np.random.default_rng(seed), index // len(KINDS))
