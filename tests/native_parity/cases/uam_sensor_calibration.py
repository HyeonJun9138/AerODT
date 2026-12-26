"""engine/live_twin/domains/uam/sensor_calibration.py: the known error of the demonstration taken off again."""

KNOWN_BIAS = 'known_bias_v1'


def cases(rng, count):
    while True:
        tagged = rng.choice((1., 1., .7, 0.))
        sensors = {}
        for name in rng.choice((('gnss', 'ahrs', 'barometer', 'imu', 'vehicle'), ('gnss', 'ahrs', 'barometer', 'imu', 'vehicle'),
                                ('vehicle', 'ahrs', 'gnss'), ('barometer', 'imu'), ('gnss',), ())):
            sensors[name] = sensor(rng, name)
            if rng.random() < tagged:
                sensors[name]['calibration_profile'] = KNOWN_BIAS if rng.random() < .97 else rng.choice(('unknown_v2', None, '', 1, [KNOWN_BIAS], {}, '\ud800'))
        record = {'packet': {'sensors': sensors, 'sequence': rng.randrange(99)}, 'received_time': 1000.1, 'continuity': 3}
        if rng.random() < .4:
            record['aligned_sensors'] = dict(sensors)
            record['packet']['sensors'] = {}
        if rng.random() < .5:
            record['clock_offset_s'] = rng.choice((0, 0., rng.uniform(-4, 4)))
        trouble = rng.random()
        if trouble < .03:
            record['calibration_applied'] = rng.choice((True, False))
        elif trouble < .05:
            record['packet'].pop('sensors')
        elif trouble < .07 and 'gnss' in sensors:
            sensors['gnss'] = rng.choice(({}, None)) if rng.random() < .2 else {}
        elif trouble < .11 and sensors:
            broken = sensors[rng.choice(tuple(sensors))]
            broken.pop(rng.choice(('values', 'uncertainty', 'sample_time', 'sequence')), None)
        yield record


def sensor(rng, name):
    values = {'gnss': {'latitude_deg': rng.choice((37.5 + rng.gauss(0, .1), rng.uniform(-89, 89))), 'longitude_deg': rng.choice((0., 127 + rng.gauss(0, .2))),
                       'altitude_ellipsoid_m': rng.choice((204, 204., rng.uniform(-50, 900), rng.uniform(-1000, 30000))), 'velocity_ned_mps': [20., 0., 1.],
                       'fix_type': 3},
              'ahrs': {'heading_deg': rng.choice((0., 1., 1, 2., 361., rng.uniform(0, 360))), 'pitch_deg': rng.uniform(-9, 9), 'roll_deg': rng.uniform(-9, 9)},
              'barometer': {'altitude_ellipsoid_m': rng.choice((204, 4., rng.uniform(-50, 900), rng.uniform(-1000, 30000))), 'pressure_pa': 99000.,
                            'altitude_method': 'demonstration'},
              'imu': {'specific_force_mps2': [0., 0., -9.8], 'angular_rate_radps': [0., 0., .01]},
              'vehicle': {'flight_phase': 'cruise', 'tilt_deg': 80, 'grounded': False, 'actuator_observation': {'tilts': [1., 2.]}}}[name]
    uncertainty = {'gnss': {'position_variance_ned_m2': [9., 4., 16.], 'velocity_variance_m2ps2': [1e-6]*3},
                   'ahrs': {'attitude_variance_deg2': [4., 1., .25]}, 'barometer': {'altitude_variance_m2': 16.}}.get(name, {})
    return {'sensor_id': name, 'sequence': rng.randrange(1, 9999), 'sample_time': rng.choice((1000, 1.79e9 + rng.uniform(0, 1e5))), 'values': values,
            'uncertainty': uncertainty, 'nominal_hz': 5}


def run(record):
    from engine.live_twin.domains.uam import sensor_calibration
    answers = []
    for function in (sensor_calibration.calibrate_record, sensor_calibration.calibration_detail):
        try:
            answers.append(function(record))
        except Exception as error:
            answers.append((type(error).__name__, str(error)))
    fixed = answers[0]
    if isinstance(fixed, dict):
        # Which parts are the very objects of the record: raw values are never written over, untagged sensors never copied.
        given = record.get('aligned_sensors', record['packet']['sensors'])
        after = fixed.get('aligned_sensors', fixed['packet']['sensors'])
        answers += [fixed is record, fixed['packet'] is record['packet'], [after[name] is given[name] for name in given]]
    return answers
