"""engine/simulation/landing_assist/scene.py: where the things on the deck are, their shapes and the truth about each cell."""
import math

KINDS = ('person', 'vehicle', 'aircraft', 'debris', 'drone', 'structure', 'object')


def cases(rng, count):
    yield [('person', [], {})], [0.], None   # nobody knows where someone without a path is
    yield [('person', [], {})], [0.], (4, 1., -2.)
    yield [('person', [[0., 1., 2., 0., 0.], [9., 3., 4., 0., 50.], [20., 5., 6., 0., 67.]], {})], [math.nan], (4, 1., -2.)  # no moment at all: the last place
    yield [('person', [[0., 1., 2., 0., 0.], [10., 3., 4., 0., 50.], [10.0000000005, 3.5, 4., 0., 60.]], {})], [10.0000000001, 10.0000000003], None  # a jump
    while True:
        things = [thing(rng) for _ in range(rng.choice((0, 1, 1, 2, 5)))]
        grid = rng.choice((None, (12, 1., -6.), (16, .5, -4.), (9, .7, -3.)))
        if rng.random() < .04:
            grid = (64, 1., -32.)
        yield things, [rng.choice((0., 5, rng.uniform(-5, 70), rng.choice((10., 20., 30.)))) for _ in range(3)], grid


def place(rng, round_numbers):
    return rng.choice((-3., -1.5, -.5, 0., .5, 1., 2., 3)) if round_numbers else rng.uniform(-7, 7)


def path(rng, round_numbers):
    moments = sorted(rng.choice((0, 10., 20., 20., 30., rng.uniform(0, 60))) for _ in range(rng.choice((1, 1, 2, 3, 5))))
    if rng.random() < .05:
        rng.shuffle(moments)
    return [[t, place(rng, round_numbers), place(rng, round_numbers), rng.choice((0, 0., 0., .5, .49, 3.)),
             rng.choice((0, 90, -90., 180., 270., 360., rng.uniform(-400, 400)))] for t in moments]


def when(rng):
    named = {}
    if rng.random() < .3:
        named['appear_s'] = rng.choice((10., 20., rng.uniform(0, 60)))
    if rng.random() < .3:
        named['vanish_s'] = rng.choice((20., 30., rng.uniform(0, 60)))
    return named


def thing(rng):
    kind, exact = rng.choice(KINDS), rng.random() < .5
    if kind in ('person', 'vehicle', 'drone'):
        named = when(rng)
        if kind == 'person' and rng.random() < .3:
            named['height'] = rng.uniform(.4, 2.2)
        return kind, path(rng, exact), named
    if kind == 'aircraft':
        return kind, (place(rng, exact), place(rng, exact), rng.choice((0., 90., rng.uniform(0, 360)))), {}
    if kind == 'debris':
        named = {key: value for key, value in when(rng).items() if key == 'appear_s'}
        if rng.random() < .6:
            named['size'] = rng.choice(((1., 2., .2), (1., 1., .19999999999999998), (.7, .5, .4), (rng.uniform(.1, 3), rng.uniform(.1, 3), rng.uniform(.1, .5))))
        if rng.random() < .6:
            named['yaw_deg'] = rng.choice((0., 90., rng.uniform(0, 180)))
        return kind, (place(rng, exact), place(rng, exact)), named
    if kind == 'structure':
        shape = rng.choice((('box', (rng.uniform(.1, 9), rng.uniform(.1, 9), rng.uniform(.1, 4))), ('box', (2., 4., 1.2)), ('cylinder', (rng.uniform(.1, 2), 3.)),
                            ('cylinder', (1., .2))))
        return kind, ('id', '이름', *shape), (place(rng, exact), place(rng, exact), rng.choice((0., rng.uniform(0, 90))), rng.choice((0., .3)))
    parts = [(rng.choice(('box', 'cylinder', 'sphere')), (place(rng, exact) / 2, place(rng, exact) / 2, rng.choice((0., .1, 1., -9.))),
              (rng.choice((1., 2., rng.uniform(.1, 5))), rng.choice((1., rng.uniform(.1, 5))), rng.choice((.2, .1, rng.uniform(.1, 5)))))
             for _ in range(rng.randrange(1, 4))]
    return kind, (rng.choice(('person', 'vehicle', 'aircraft', 'debris', 'structure', 'drone')), '물체', parts, path(rng, exact)), (when(rng), rng.random() < .5, rng.choice(('', 'pavilion')))


def made(module, identifier, kind, first, second):
    if kind == 'person':
        return module.person(identifier, first, **second)
    if kind == 'vehicle':
        return module.ground_vehicle(identifier, first, **second)
    if kind == 'drone':
        return module.drone(identifier, first, **second)
    if kind == 'aircraft':
        return module.parked_aircraft(identifier, *first)
    if kind == 'debris':
        return module.debris(identifier, *first, **second)
    if kind == 'structure':
        from engine.simulation.landing_assist.site import Structure
        name, label, shape, size = first
        x, y, yaw, base = second
        return module.structure_object(identifier, Structure(name, label, shape, x, y, size, yaw, base))
    klass, label, parts, rows = first
    times, known, source = second
    needed = {'box': 3, 'cylinder': 2, 'sphere': 1}
    return module.SceneObject(identifier, klass, label, tuple(module.Part(shape, offset, size[:needed[shape]]) for shape, offset, size in parts),
                              tuple(tuple(row) for row in rows), known=known, source=source, **times)


def refuses(item, name):
    """Whether a value stays as it was made."""
    try:
        setattr(item, name, None)
    except AttributeError:
        return True
    return False


def facts(item):
    return (item.id, item.klass, item.label, [(part.kind, tuple(part.offset), tuple(part.size)) for part in item.parts], [tuple(row) for row in item.path],
            item.appear_s, item.vanish_s, item.known, item.source, refuses(item, 'appear_s'), refuses(item.parts[0], 'size'))


ARRAYS = ('box_center', 'box_half', 'box_cos', 'box_sin', 'box_id', 'cyl_xy', 'cyl_z', 'cyl_r', 'cyl_id', 'sph_center', 'sph_r', 'sph_id')


def run(case):
    from types import SimpleNamespace
    import numpy as np
    from engine.simulation.landing_assist import scene as module
    from engine.simulation.landing_assist.site import default_site
    things, moments, grid = case
    site = default_site()
    objects = [made(module, 1 + index, *item) for index, item in enumerate(things)]
    scene = module.DeckScene(site, objects)
    answers = [[facts(item) for item in scene.objects], list(scene.by_id), [item.id for item in scene.by_id.values()], scene.site.id, dict(module.LABELS),
               module.OBSTACLE_M, module.ON_DECK_M]
    if grid is not None:
        size, cell_m, origin_m = grid
        middle = origin_m + cell_m * (np.arange(size) + .5)
        x, y = np.meshgrid(middle, middle)
        grid = SimpleNamespace(centers=np.stack([x.ravel(), y.ravel()], axis=1), cell_m=cell_m)
    for t in moments:
        shapes = scene.shapes(t)
        answers.append([getattr(shapes, name) for name in ARRAYS])
        answers.append([(item.present(t), item.pose(t), item.extent(), item.on_deck) for item in scene.objects])
        answers.append(scene.truth_objects(t))
        if grid is not None:
            answers.append(tuple(scene.truth_grid(t, grid)))
    return answers
