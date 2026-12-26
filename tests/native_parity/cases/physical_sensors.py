"""engine/simulation/physical_sensors.py: what the sensors of an aircraft read, step after step."""
import math

MODEL = {'model_id': 'physical_uam_sensors_v1', 'version': 1, 'description': 'Synthetic measurement model',
         'gnss': {'hz': 5, 'position_sigma_m': [0.8, 0.8, 1.8], 'velocity_sigma_mps': 0.12, 'bias_sigma_m': 0.4, 'dropout': 0.005},
         'ahrs': {'hz': 20, 'sigma_deg': 0.25, 'dropout': 0.002},
         'barometer': {'hz': 20, 'sigma_m': 0.6, 'bias_sigma_m': 0.8, 'dropout': 0.002},
         'imu': {'hz': 50, 'accel_sigma_mps2': 0.04, 'gyro_sigma_radps': 0.0014, 'dropout': 0.002},
         'vehicle': {'hz': 10, 'dropout': 0.0}}


def cases(rng, count):
    while True:
        if rng.random() < .15:
            yield 'body', (tuple(rng.gauss(0, 9) for _ in range(3)), rng.uniform(-60, 60), rng.uniform(-60, 60), rng.choice((0, 90, rng.uniform(0, 360))))
            continue
        model = {name: dict(value) if isinstance(value, dict) else value for name, value in MODEL.items()}
        if rng.random() < .6:
            model['sensor_profile'] = rng.choice(('stochastic', 'known_bias_v1'))
        if rng.random() < .3:
            for name in ('gnss', 'ahrs', 'barometer', 'imu', 'vehicle'):
                model[name]['dropout'] = rng.choice((0, 0., .3, 1.))
                model[name]['hz'] = rng.choice((1, 3, 7., 25, 100, .3, 2.5))
            model['gnss'].update(position_sigma_m=rng.choice(([0, 0, 0], [1, 2, 3], [.5, .7, 1.1])), bias_sigma_m=rng.choice((0, 1, .3)),
                                 velocity_sigma_mps=rng.choice((0, .7)))
            model['barometer'].update(sigma_m=rng.choice((0, .7, 2)), bias_sigma_m=rng.choice((0, .3)))
            model['ahrs']['sigma_deg'] = rng.choice((0, .3, 1))
            model['imu'].update(accel_sigma_mps2=rng.choice((0, .3)), gyro_sigma_radps=rng.choice((0, .003)))
        if rng.random() < .03:
            model['sensor_profile'] = rng.choice(('unknown', None, '\ud800'))
        yield 'flight', (model, rng.choice((42, 0, rng.randrange(2**32), 42 + 0xffffffff, -7, 2**62 + 5)), list(steps(rng)))


def steps(rng):
    elapsed, utc = rng.choice((0., 0, 12.5)), rng.choice((1000., 1.7981e9))
    state = {'latitude_deg': rng.choice((37.55, rng.uniform(-80, 80))), 'longitude_deg': rng.choice((127., 0.)),
             'altitude_m': rng.choice((200, 200., rng.uniform(0, 900), rng.uniform(-1000, 30000))), 'heading_deg': rng.choice((0., 359.9, rng.uniform(0, 360))),
             'pitch_deg': 0., 'roll_deg': 0., 'velocity_ned_mps': rng.choice(((20., 0., 0.), [0, 0, 0])),
             'tilt_deg': rng.choice((0, 80.)), 'rotor_radps': rng.choice((0., 230.)), 'grounded': rng.random() < .3, 'route_target_index': rng.randrange(4)}
    interval = rng.choice((.01, .01, .02, .05, .2, 1.))
    phase = rng.choice(('cruise', 'parked', 'landing'))
    for _ in range(rng.randrange(1, 60)):
        action = rng.random()
        if action < .02:
            yield 'outage', elapsed + rng.choice((0, .5, 10))
        elif action < .04:
            yield 'profile', rng.choice(('stochastic', 'known_bias_v1', 'known_bias_v1', 'unknown' if rng.random() < .1 else 'stochastic'))
        elif action < .08:
            yield 'random', None
        state = dict(state)
        if rng.random() < .8:
            state.update(latitude_deg=state['latitude_deg'] + rng.gauss(0, 1e-6), altitude_m=state['altitude_m'] + rng.gauss(0, .05),
                         velocity_ned_mps=type(state['velocity_ned_mps'])(v + rng.gauss(0, .1) for v in state['velocity_ned_mps']),
                         heading_deg=(state['heading_deg'] + rng.choice((0., rng.gauss(0, 1), 3.))) % 360, pitch_deg=rng.gauss(0, 3), roll_deg=rng.gauss(0, 5))
        if rng.random() < .05:
            state.update(tilt_deg=rng.uniform(0, 90), grounded=not state['grounded'], route_target_index=state['route_target_index'] + 1)
            state['actuator_observation'] = rng.choice((None, {'schema_version': 1, 'tilts': [state['tilt_deg']]}))
            phase = rng.choice(('cruise', 'descent', 'landing', None))
        missing = rng.choice(('heading_deg', 'pitch_deg', 'roll_deg')) if rng.random() < .002 else None
        yield 'sample', ({name: value for name, value in state.items() if name != missing}, elapsed, utc + elapsed, phase)
        elapsed += interval if rng.random() < .95 else rng.choice((0, 1.5, interval*1.0000001, -.01, math.floor(elapsed) + 1 - 1e-7 - elapsed))


def run(case):
    from engine.simulation.physical_sensors import PhysicalSensors, body_from_ned
    kind, arguments = case
    if kind == 'body':
        return body_from_ned(*arguments)
    model, seed, actions = arguments
    sensors = PhysicalSensors(model) if seed == 42 else PhysicalSensors(model, seed)
    answers = [sensors.gnss_bias, sensors.gnss_outage_until]
    for action, value in actions:
        try:
            if action == 'outage':
                sensors.gnss_outage_until = value
                answers.append(sensors.gnss_outage_until)
            elif action == 'profile':
                model['sensor_profile'] = value  # the console writes it into the model all samplers share
            elif action == 'random':
                answers.append((sensors.random.random(), sensors.random.gauss(.08, .025), sensors.random.gauss(.08, .025)))
            else:
                held = sensors.latest
                output = sensors.sample(*value)
                answers.append((output, [item is sensors.latest[item['sensor_id']] for item in output], sensors.latest is held, dict(sensors.sequence)))
        except Exception as error:
            answers.append((type(error).__name__, str(error)))
    return answers, sensors.latest, sensors.sequence
