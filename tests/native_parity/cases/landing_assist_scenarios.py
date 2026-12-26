"""engine/simulation/landing_assist/scenarios.py: a scenario made into its scene and its approach."""


def cases(rng, count):
    named = ('clear', 'crew_on_pad', 'debris', 'cart_incursion', 'parked_close', 'dust', 'left_fault', 'latency', 'fog', 'link_lost')
    yield from (('named', name, 0) for name in named)
    yield 'named', 'nowhere', 0
    while True:
        if rng.random() < .4:
            yield 'random', rng.choice((rng.randrange(0, 1000), rng.randrange(0, 2**32), rng.randrange(0, 2**62))), rng.choice((9., 16., rng.uniform(6, 30)))
            continue
        yield 'made', [hazard(rng) for _ in range(rng.choice((0, 1, 1, 2, 4)))], (rng.choice((0., rng.uniform(-90, 90))), rng.choice((0, 3., rng.uniform(0, 9))), rng.randrange(0, 5000))


def hazard(rng):
    kind = rng.choice(('person', 'vehicle', 'aircraft', 'debris', 'drone', 'person', 'debris') if rng.random() < .96 else ('whale', 'structure', ''))
    item = {'kind': kind}
    if kind in ('person', 'vehicle', 'drone'):
        item['path'] = [[rng.choice((0, 5.5, rng.uniform(0, 60))), rng.uniform(-20, 20), rng.uniform(-20, 20), rng.choice((0, 4.)), rng.choice((0, 90, 33.3))]
                        for _ in range(rng.randrange(1, 4))]
    else:
        item.update(x=rng.choice((3, rng.uniform(-20, 20))), y=rng.uniform(-20, 20))
        if rng.random() < .5:
            item['yaw'] = rng.choice((0, 90, rng.uniform(0, 360)))
        if rng.random() < .4:
            item['size'] = [rng.uniform(.1, 1), rng.choice((1, .3)), rng.uniform(.1, 1)]
    for name in ('appear_s', 'vanish_s'):
        if rng.random() < .3:
            item[name] = rng.choice((10, rng.uniform(0, 60)))
    if rng.random() < .03 and len(item) > 1:
        del item[rng.choice([name for name in item if name != 'size' and name[-2:] != '_s'])]
    return item


def run(case):
    from engine.simulation.landing_assist import scenarios as module
    from engine.simulation.landing_assist.site import default_site, site_from_vertiport
    kind, first, second = case
    site = default_site()
    if kind == 'named':
        spec = module.scenario(first)
    elif kind == 'random':
        site = site_from_vertiport({'latitude': 37.5, 'longitude': 127., 'vehicle_d_m': second})
        spec = module.random_scenario(first, site)
    else:
        course, wind, seed = second
        spec = module.ScenarioSpec('made', '이름', '설명', hazards=tuple(first), course_deg=course, wind_mps=wind, seed=seed)
    built = module.build(spec, site)
    approach = built.approach
    return (spec.describe(), built.spec is spec, built.conditions is spec.conditions, approach.wind_phase, approach.course_deg, approach.wind_mps,
            approach.duration_s, approach.pose(41.5),
            [(item.id, item.klass, item.label, [(part.kind, tuple(part.offset), tuple(part.size)) for part in item.parts], [tuple(row) for row in item.path],
              item.appear_s, item.vanish_s, item.known, item.source) for item in built.scene.objects])
