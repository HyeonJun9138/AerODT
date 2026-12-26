"""engine/simulation/physical_sensor_bias.py: a sensor reading with the known error of the demonstration."""


def cases(rng, count):
    while True:
        state = {'latitude_deg': rng.choice((37.55, 0, rng.uniform(-89, 89))), 'longitude_deg': rng.choice((0., rng.uniform(-180, 180))),
                 'altitude_m': rng.choice((200, 200., rng.uniform(-20, 900), rng.uniform(-1000, 44000), 44326.)),
                 'heading_deg': rng.choice((0, 357., 358., 359.9, 360., rng.uniform(0, 360))),
                 'pitch_deg': rng.uniform(-9, 9), 'roll_deg': rng.uniform(-9, 9),
                 'velocity_ned_mps': rng.choice(((20., 0., 0.), [rng.uniform(-60, 60) for _ in range(3)], [7.5, 0, 0]))}
        name = rng.choice(('gnss', 'ahrs', 'barometer', 'imu', 'vehicle', 'camera'))
        if rng.random() < .03:
            state.pop(rng.choice(tuple(state)))
        yield name, state, tuple(rng.gauss(0, 5) for _ in range(3)), tuple(rng.gauss(0, .1) for _ in range(3))


def run(case):
    from engine.simulation.physical_sensor_bias import biased_measurement
    return biased_measurement(*case)
