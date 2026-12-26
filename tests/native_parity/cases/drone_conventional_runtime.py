"""The civil runway aircraft inside the extension against the library aerodt_drone_conventional_runtime that the old program
calls: take-off runs, turns, stalls, landings and refused commands of every model, every report member by member."""
COMPARE_INPUTS = False

MODELS = ('kp2_mini', 'high_wing', 'powered_glider')
BAD = float('nan'), float('inf'), 1.01, -1.01


def cases(rng, count):
    yield dict(model='glider', start={}, orders=[])
    for start in (dict(home=(1., 2.)), dict(wind_ned_mps=(1.,)), dict(heading_deg=float('nan')), dict(home=(89.99, 0., 0.)),
                  dict(runway_length_m=0.), dict(runway_width_m=-3.), dict(wind_ned_mps=(0., float('nan'), 0.)), dict(runway_length_m=90, heading_deg=200)):
        yield dict(model=rng.choice(MODELS), start=start, orders=[('observe', ())])
    for index in range(max(0, count - 9)):
        start = dict(heading_deg=rng.choice([0., 263, rng.uniform(-400, 400)]))
        if rng.random() < .6:
            start['home'] = rng.uniform(-80, 80), rng.uniform(-179, 179), rng.uniform(-10, 900)
        if rng.random() < .7:
            start['wind_ned_mps'] = rng.uniform(-8, 8), rng.uniform(-8, 8), 0.
        if rng.random() < .3:
            start.update(runway_length_m=rng.uniform(40, 400), runway_width_m=rng.uniform(5, 50))
        dt = rng.choice([.04, .04, .05, .1])
        orders = [('model_info', ()), ('observe', ())]
        orders += [('step', (1., 0., 0., rng.uniform(-.1, .1), dt))] * rng.randint(20, 120)
        orders += [('step', (1., rng.uniform(.2, .7), 0., 0., dt))] * rng.randint(20, 90)
        for _ in range(rng.randint(1, 6)):
            sticks = (rng.uniform(0, 1), rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1))
            if rng.random() < .25:
                orders.append(('set_wind', ((rng.uniform(-9, 9), rng.uniform(-9, 9), 0.),)))
            if rng.random() < .25:
                broken = list(sticks)
                broken[rng.randrange(4)] = rng.choice(BAD)
                orders.append(rng.choice([('step', (*broken, dt)), ('step', (*sticks, rng.choice([-.1, 30.1, float('nan')]))),
                                          ('set_wind', ((float('nan'), 0., 0.),))]))
            orders += [('step', (*sticks, dt))] * rng.randint(5, 60)
        if rng.random() < .5:
            orders += [('step', (rng.uniform(0, .4), rng.uniform(-.4, .1), 0., 0., dt))] * 150
        yield dict(model=MODELS[index % len(MODELS)], start=start, orders=orders)


def runtime_class():
    try:
        from foundation.native import load
    except ImportError:
        from communication.python.drone_conventional_runtime import ConventionalDroneRuntime
        return ConventionalDroneRuntime
    return load('drone_conventional_runtime').ConventionalDroneRuntime


def run(case):
    plane = runtime_class()(case['model'], **case['start'])
    answers = [bool(plane.live_wind), plane.wind_ned_mps]
    for name, arguments in case['orders']:
        try:
            answers.append(getattr(plane, name)(*arguments))
        except (ValueError, RuntimeError) as error:
            answers.append((type(error).__name__, str(error)))
        if name == 'set_wind':
            answers.append(plane.wind_ned_mps)
    plane.close()
    try:
        plane.step(0., 0., 0., 0., .04)
    except RuntimeError as error:
        answers.append(str(error))
    return answers
