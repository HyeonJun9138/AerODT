"""engine/simulation/landing_assist/sensors.py: the rig, single rays, and whole sweeps with their noise."""
import math


def cases(rng, count):
    yield 'rig', None
    yield 'rig', {'sensors': []}
    yield 'rig', {}
    yield 'rays', [], (0., 0., 20.), [], False, False
    yield from edges()
    for nearest, farthest in ((0, 5), (3, 3), (40, 41)):
        yield 'limits', nearest, farthest
    for name in ('clear', 'crew_on_pad', 'parked_close', 'fog', 'left_fault', 'dust'):  # the program's own rig, at full size
        for t in (12., 34., 51.):
            yield 'sweep', None, name, t, None, None, 7
    for seed in range(4):  # at full size too: a share of the drops or of the dust that is only a little off changes few of so many
        yield 'sweep', None, 'clear', 45. + 3 * seed, None, {'rain': 1., 'dust': 1.}, seed
    while True:
        choice = rng.random()
        if choice < .2:
            yield 'rig', document(rng)
        elif choice < .55:
            yield 'rays', scenery(rng), point(rng), [ray(rng) for _ in range(rng.choice((1, 2, 30, 200)))], rng.random() < .1, rng.random() < .4 and pose(rng)
        else:
            full = rng.random() < .03
            yield ('sweep', None if full else document(rng), rng.choice(('crew_on_pad', 'cart_incursion', 'parked_close', 'fog', scenery(rng))), rng.uniform(0, 70),
                   rng.choice((None, pose(rng))), conditions(rng), rng.randrange(0, 10**6))


def edges():
    """Rays that only just meet something, or two things at the same distance. Every number here is exact."""
    box, wide, cylinder, ball = ('box', 0., 0., 0., (2., 2., 2.)), ('box', 0., 0., 0., (2., 4., 2.)), ('cylinder', 0., 0., 0., (1., 2.)), ('sphere', 0., 0., 1., (1.,))
    half, step, slow = math.sqrt(.5), 1 / 1024, 1000 / 1024  # a step at this speed takes exactly .001, at the next one a last bit more
    slower = step / math.nextafter(.001, 1)
    ahead, down = (1., 0., 0.), (0., 0., -1.)
    around = [((-3., -1., 1.), (half, half, 0.)), ((-3., -1.0000000000000002, 1.), (half, half, 0.)), ((-3., 1., 1.), (half, -half, 0.)),  # a corner
              ((-1 - step, 0., 1.), (slow, 0., 0.)), ((-1 - step, 0., 1.), (slow * .999999, 0., 0.)), ((0., 0., 2 + step), (0., 0., -slow)), ((0., 0., 2 + step), (0., 0., -slow * .999999)),
              *(((-3., y, z), ahead) for y in (-1., 1., 0., .5, 1.0000000000000002, -1.0000000000000002) for z in (0., 1., 2., 2.0000000000000004)),  # along the sides and the ends
              *(((x, y, 5.), down) for x in (-1., 1., 0., 1.0000000000000002, .6) for y in (0., .8, 1.)),
              *(((-3., 0., z), (1., 0., dz)) for z in (1., 3.) for dz in (1e-9, -1e-9, 9.999999999999999e-10, -9.999999999999999e-10, -1.0000000000000001e-09)),
              ((-1 - step, 0., 1.), (slower, 0., 0.)), ((0., 0., 2 + step), (0., 0., -slower)),
              ((0., 0., 5.), (0., 0., -5e-10)), ((0., 0., 5.), (0., 0., -1e-9)), ((0., 0., 5.), (0., 0., -2e-9)), ((0., 0., 5.), (2e-5, 0., -1.)), ((.5, 0., 5.), (4e-5, 0., -1.)),
              *(((0., 0., 1.), direction) for direction in (ahead, down, (0., 1., 0.)))]  # from inside
    for things in ([box], [cylinder], [ball], [box, wide], [wide, box], [cylinder, box], [ball, cylinder], [ball, box, cylinder], [('box', 0., 0., 0., (2., 2., 0.))],
                   [('sphere', 0., 0., -1., (1.,))], [('cylinder', 0., 0., -1., (1., 1.))]):
        yield 'edges', things, around, ()
    yield 'edges', [], around, (((0., 0., 1.), (1., 1., 1.), 1., 0.),)
    yield 'edges', [box], around, (((0., 0., 1.), (1., 1., 1.), 1., 0.), ((0., 0., 1.), (.5, 3., 1.), 0., 1.))
    small = 1 / 2048
    yield 'edges', [('sphere', 0., 0., 0., (small,))], [((-small - .001, 0., 0.), ahead), ((-small - .0011, 0., 0.), ahead)], ()
    deck = [((x, y, z), down) for x in (-32., -32.00000000000001, 72., 72.00000000000001, 0.) for y in (-36., -36.00000000000001, 24., 24.000000000000004, 0.) for z in (.5, 0., -1.)]
    yield 'edges', [], deck + [((0., 0., 5.), (x, 0., dz)) for x in (0., 1.) for dz in (-1e-9, -1.0000000000000001e-09, 1e-9, -2e-9, 0.)], ()


def point(rng):
    return tuple(rng.choice((rng.uniform(-60, 60), rng.uniform(-9, 9), 0., 1.5)) for _ in range(2)) + (rng.choice((rng.uniform(-3, 80), rng.uniform(0, 6), 0., 1.2)),)


def ray(rng):
    if rng.random() < .15:  # along an axis, or all but
        small = rng.choice((0., -0., 1e-10, -1e-10, 1e-9, -1e-9, 1e-8, 2e-5, 4e-5))
        x, y, z = rng.sample((rng.choice((1., -1.)), small, rng.choice((0., small))), 3)
        return x, y, z
    azimuth, elevation = rng.uniform(0, 2 * math.pi), rng.choice((rng.uniform(-1.57, 1.57), rng.uniform(-1.57, -.1), rng.uniform(-.1, .1)))
    return math.cos(elevation) * math.cos(azimuth), math.cos(elevation) * math.sin(azimuth), math.sin(elevation)


def scenery(rng):
    def spot():
        return rng.choice((0., 2., rng.uniform(-12, 12)))
    hazards = []
    for _ in range(rng.randrange(0, 6)):
        kind = rng.choice(('person', 'person', 'vehicle', 'aircraft', 'debris', 'drone', 'drone'))
        path = [[t, spot(), spot(), rng.choice((0., rng.uniform(2, 20))) if kind == 'drone' else 0., rng.uniform(-180, 180)] for t in sorted((0., rng.uniform(1, 60)))[:rng.randrange(1, 3)]]
        hazards.append({'kind': kind, 'path': path, 'x': spot(), 'y': spot(), 'yaw': rng.choice((0., 90., rng.uniform(-180, 180))),
                        'size': [rng.uniform(.2, 3) for _ in range(3)], **({'appear_s': rng.uniform(0, 60)} if rng.random() < .2 else {})})
    return hazards


def pose(rng):
    return {'t': 0., 'x': rng.uniform(-80, 20), 'y': rng.uniform(-9, 9), 'z': rng.choice((0., 14., 13.999999, rng.uniform(0, 14), rng.uniform(0, 70))),
            'yaw_deg': rng.choice((0., 90., rng.uniform(-180, 180))), 'pitch_deg': rng.choice((0., rng.uniform(-12, 12))), 'roll_deg': rng.choice((0., rng.uniform(-15, 15)))}


def conditions(rng):
    given = {}
    for name, choices in {'fog': (0., .5, 1., rng.random()), 'dust': (0., 1., rng.random()), 'rain': (0., 1., rng.random()), 'latency_s': (0., .6),
                          'link_lost': (True, False), 'faults': ((), ('left',), ('belly', 'nose_down'), ('nothing',), ('vertiport_lidar',))}.items():
        if rng.random() < .5:
            given[name] = rng.choice(choices)
    if rng.random() < .02:
        given.update(fog=1.6, rain=.5)  # no range left: numpy refuses to draw from it
    return given


def document(rng):
    sensors = []
    for name in rng.sample(('nose_down', 'belly', 'left', 'right', 'mast'), rng.randrange(1, 4)):
        mount = [rng.uniform(-4, 4), rng.choice((0., rng.uniform(-2, 2))), rng.uniform(-1, 1)] if rng.random() < .9 else [3, -1, 1]
        rays = [rng.randrange(1, 25), rng.randrange(1, 20)] if rng.random() < .9 else [1, 1]  # numpy turns a single ray as a vector
        sensors.append({'id': name, 'kind': 'depth_camera', 'mount_m': mount, 'rays': rays,
                        'fov_deg': [rng.choice((72, rng.uniform(1, 120))), rng.choice((48, rng.uniform(1, 120)))],
                        'range_m': [rng.choice((1.0, rng.uniform(0, 30))), rng.uniform(40, 260)]})
        if rng.random() < .8:
            sensors[-1].update(yaw_deg=rng.choice((0, 90, -90, rng.uniform(-180, 180))), pitch_deg=rng.choice((-90, -32, rng.uniform(-90, 20))))
    if rng.random() < .6:
        sensors.insert(rng.randrange(0, len(sensors) + 1), {
            'id': 'vertiport_lidar', 'kind': 'site_lidar', 'site_mount_m': [-24., -21.6, 8.2], 'azimuth_deg': rng.choice(([0, 360], [-90., 45.5])),
            'elevation_deg': rng.choice(([-38, 6], [-60., -5.], [3., 3.])), 'rays': [rng.randrange(1, 60), rng.randrange(1, 12)], 'range_m': [.5, 90.]})
    for sensor in sensors:
        for name, value in {'label': '이름', 'noise': rng.choice(({'sigma_m': .03, 'per_m': .0025}, {'sigma_m': 0.}, {'per_m': .01}, {})), 'dropout': rng.choice((0, .02, .5)),
                            'link_latency_s': rng.choice((0, .3))}.items():
            if rng.random() < .7:
                sensor[name] = value
    if rng.random() < .03:
        del sensors[0][rng.choice(('id', 'kind', 'rays', 'range_m'))]
    whole = {'sensors': sensors}
    if rng.random() < .5:
        whole.update(rate_hz=rng.choice((5, 10.)), envelope_radius_m=6.2)
    return whole


def small(array):
    """Large arrays as their digest: a thousand full sweeps would not fit into the memory."""
    import hashlib
    return array if array.size < 3000 else (array.shape, str(array.dtype), hashlib.sha256(array.tobytes()).hexdigest())


def refuses(item, name):
    """Whether a value stays as it was made."""
    try:
        setattr(item, name, None)
    except AttributeError:
        return True
    return False


def run(case):
    import numpy as np
    from engine.simulation.landing_assist import sensors as module
    from engine.simulation.landing_assist.scenarios import ScenarioSpec, build, scenario
    from engine.simulation.landing_assist.scene import DeckScene, Part, SceneObject
    from engine.simulation.landing_assist.site import default_site
    if case[0] == 'edges':
        _, things, rays, vehicle = case
        site = default_site()
        scene = DeckScene(site, [SceneObject(7 + index, 'debris', '', (Part(shape, (0., 0., z), size),), ((0., x, y, 0., 0.),))
                                 for index, (shape, x, y, z, size) in enumerate(things)])
        origins, directions = np.array([ray[0] for ray in rays]), np.array([ray[1] for ray in rays])
        return module.cast(origins, directions, scene.shapes(0.), site.pad, extra_boxes=vehicle)
    if case[0] == 'limits':  # a range that begins and ends exactly where something is
        site = default_site()
        document = {'sensors': [{'id': 'mast', 'kind': 'site_lidar', 'site_mount_m': [-24., -21.6, 8.2], 'azimuth_deg': [0, 360], 'elevation_deg': [-38, 6], 'rays': [40, 5]}]}
        scene, pose = build(scenario('crew_on_pad'), site).scene, {'x': 0., 'y': 0., 'z': 3., 'yaw_deg': 10., 'pitch_deg': 0., 'roll_deg': 0.}
        document['sensors'][0]['range_m'] = [0., 1e9]
        rays = np.array(module.SensorRig(document).sensors[0].directions)
        distance, _ = module.cast(np.broadcast_to([-24., -21.6, 8.2], rays.shape), rays, scene.shapes(5.), site.pad, extra_boxes=module.self_shapes(pose))
        met = np.sort(distance[np.isfinite(distance)])
        document['sensors'][0]['range_m'] = [float(met[case[1]]), float(met[case[2]])]
        rng = np.random.default_rng(1)
        sweeps, states = module.sweep(module.SensorRig(document), scene, pose, 5., rng, module.Conditions(dust=0.), site.pad)
        return [(item.points, item.truth_ids) for item in sweeps], [row[1:] for row in states], rng.bit_generator.state
    if case[0] == 'rays':
        _, hazards, origin, rays, own_origins, vehicle = case
        site = default_site()
        shapes = build(ScenarioSpec('made', '', '', hazards=tuple(hazards)), site).scene.shapes(20.)
        rays = np.asarray(rays, float).reshape(-1, 3)
        origins = np.broadcast_to(np.asarray(origin, float), rays.shape)
        if own_origins:
            origins = origins + np.arange(len(rays))[:, None] * .37
        boxes = module.self_shapes(vehicle) if vehicle else ()
        distance, ids = module.cast(origins, rays, shapes, site.pad, extra_boxes=boxes)
        return boxes, distance, ids
    _, document, *rest = case
    rig = module.SensorRig.load() if document is None else module.SensorRig(document)
    sensors = [(spec.id, spec.label, spec.kind, tuple(spec.mount), small(spec.directions), tuple(spec.range_m), spec.sigma_m, spec.per_m, spec.dropout,
                spec.link_latency_s, tuple(spec.fov_deg), spec.yaw_deg, spec.pitch_deg, spec.onboard, refuses(spec, 'sigma_m')) for spec in rig.sensors]
    if case[0] == 'rig':
        return rig.rate_hz, rig.envelope_radius_m, sensors, rig.describe()
    name, t, given_pose, given_conditions, seed = rest
    site = default_site()
    spec = scenario(name) if isinstance(name, str) else ScenarioSpec('made', '', '', hazards=tuple(name))
    built = build(spec, site)
    pose = given_pose or built.approach.pose(t)
    weather = built.conditions if given_conditions is None else module.Conditions(**given_conditions)
    rng = np.random.default_rng(seed)
    answers = [weather.describe(), [tuple(module.SensorRig.sensor_origin(rig, spec, pose)) for spec in rig.sensors]]
    for _ in range(2):  # the second goes on in the same stream
        sweeps, states = module.sweep(rig, built.scene, pose, t, rng, weather, site.pad)
        answers.append([(item.sensor_id, item.measured_s, item.delivered_s, tuple(map(float, item.origin)), small(item.points), small(item.truth_ids)) for item in sweeps])
        answers.append([(spec.id, spec is next(item for item in rig.sensors if item.id == spec.id), status, latency, returns) for spec, status, latency, returns in states])
    return answers, rng.bit_generator.state
