"""The civil drones inside the extension against the library aerodt_drone_runtime that the old program calls: whole flights of
every model with wind, cruise, camera readings and commands they refuse. Every report is compared, member by member."""
COMPARE_INPUTS = False

MODELS = ('camera', 'compact', 'utility', 'hex_pro', 'vtol_pusher', 'kp2_mini')
BAD = float('nan'), float('inf'), 1e9


def cases(rng, count):
    yield dict(model='camera', start={}, orders=[('step', (0., 0., 1., 0., .04))]*3 + [('close', ()), ('observe', ()), ('close', ())])
    yield dict(model='biplane', start={}, orders=[])
    for start in (dict(home=(1., 2.)), dict(wind_ned_mps=(1., 2.)), dict(heading_deg=float('nan')), dict(home=(90., 0., 0.)),
                  dict(home=(0., 181., 0.)), dict(wind_ned_mps=(float('inf'), 0., 0.)), dict(home=(0, 180, 0), heading_deg=10)):
        yield dict(model=rng.choice(MODELS), start=start, orders=[('observe', ())])
    for index in range(max(0, count - 9)):
        model = MODELS[index % len(MODELS)]
        winged = model in ('vtol_pusher', 'kp2_mini')
        start = dict(heading_deg=rng.choice([0., 35, rng.uniform(-400, 400)]))
        if rng.random() < .7:
            start['home'] = rng.uniform(-80, 80), rng.uniform(-179, 179), rng.uniform(-10, 900)
        if rng.random() < .7:
            start['wind_ned_mps'] = rng.uniform(-9, 9), rng.uniform(-9, 9), rng.choice([0., rng.uniform(-1, 1)])
        orders = [('model_info', ()), ('observe', ())]
        dt = rng.choice([.04, .04, .05, .1, .0333])
        up = rng.randint(20, 60)
        orders += [('step', (0., 0., rng.uniform(.4, 2.5), 0., dt))] * up
        for _ in range(rng.randint(2, 7)):
            kind = rng.random()
            command = (rng.uniform(-14, 14), rng.uniform(-14, 14), rng.choice([0., 0., rng.uniform(-3, 3)]), rng.uniform(-100, 100))
            if winged and kind < .35:
                orders.append(('set_cruise', (rng.random() < .7,)))
            elif kind < .45:
                orders.append(('set_wind', ((rng.uniform(-9, 9), rng.uniform(-9, 9), 0.),)))
            elif kind < .55:
                orders.append(('step_camera_imu', (command, rng.choice([.04, .0405, 0., .001, .0031]))))
            elif kind < .62:
                orders.append(rng.choice([('step', (*command, rng.choice([-.1, 31., *BAD]))), ('step', (rng.choice(BAD), *command[1:], dt)),
                                          ('step', (*command[:3], 721., dt)), ('set_cruise', (rng.choice([1, None, 'on']),)),
                                          ('step_camera_imu', (command, rng.choice([-.01, 30.5, *BAD]))),
                                          ('step_camera_imu', ((101., 0., 0., 0.), .04)), ('set_cruise', (True,)),
                                          ('set_wind', ((rng.choice(BAD[:2]), 0., 0.),))]))
            orders += [('step', (*command, dt))] * rng.randint(5, 40)
        if rng.random() < .3:
            orders += [('step', (0., 0., -1.2, 0., dt))] * 60
        yield dict(model=model, start=start, orders=orders)


def runtime_class():
    try:
        from foundation.native import load
    except ImportError:
        from communication.python.drone_runtime import DroneRuntime
        return DroneRuntime
    return load('drone_runtime').DroneRuntime


def run(case):
    drone = runtime_class()(case['model'], **case['start'])
    answers = [bool(drone.live_wind), drone.wind_ned_mps]
    for name, arguments in case['orders']:
        try:
            answers.append(getattr(drone, name)(*arguments))
        except (ValueError, RuntimeError) as error:
            answers.append((type(error).__name__, str(error)))
        if name == 'set_wind':
            answers.append(drone.wind_ned_mps)
    with drone as same:
        answers.append(same is drone)
    try:
        drone.observe()
    except RuntimeError as error:
        answers.append(str(error))
    return answers
