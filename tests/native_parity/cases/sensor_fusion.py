"""engine/live_twin/domains/uam/sensor_fusion.py: received sensors to the entity the picture shows, and the route for the forecast.

The motion comes from the cases of sensor_alignment.py; here the records also carry what only the entity shows: decks, orders on
the ground, actuators and the route.
"""
import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location('sensor_fusion_motion', Path(__file__).with_name('sensor_alignment.py'))
motion = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(motion)

POLICY = ('max_speed_mps', 'climb_rate_mps', 'descent_rate_mps', 'landing_rate_mps', 'approach_horizontal_speed_mps', 'approach_brake_mps2',
          'hold_speed_mps', 'reverse_speed_mps', 'reverse_transition_s', 'reverse_margin_m', 'wing_recover_mps', 'approach_speed_mps', 'other')


def actuators(rng):
    value = {'schema_version': 1, 'package_id': 'kp2a', 'package_version': '1.2', 'physics_time_s': rng.choice((3, 12.5)),
             'airframe': rng.choice(('vtol-front-tiltrotor', 'vtol-front-tiltrotor', 'multirotor')),
             'rotors': {f'r{i}': {'thrust_n': rng.uniform(0, 5000), 'speed_radps': rng.choice((230, 230.5)), 'tilt_actual_rad': 1.2} for i in range(rng.randrange(4))},
             'tilts': {f't{i}': dict({'rotor_id': f'r{i}', 'command': rng.random(), 'actual_rad': .4}, **rng.choice(({}, {'target_rad': .5, 'rate_radps': 0}, {'target_rad': None})))
                       for i in range(rng.randrange(3))},
             'surfaces': {'elevator': {'actual_rad': -.1}}}
    for name in ('controller_id', 'mass_kg', 'manual_speed_limit_mps', 'manual_operating_speed_mps', 'commanded_speed_mps'):
        if rng.random() < .4:
            value[name] = rng.choice(('c1', None)) if name == 'controller_id' else rng.choice((None, 2192, 41.5))
    return value


def intent(rng, phase='cruise'):
    points = [[37.5 + rng.uniform(-.1, .1), 127 + rng.uniform(-.1, .1), rng.choice((300, 300., rng.uniform(50, 600)))] for _ in range(rng.randrange(1, 6))]
    return {'phase': phase, 'target_index': rng.choice((0, 1, 3, 2.0, 2.7)),
            'waypoints': [{'start': a, 'end': b, 'speed_mps': rng.choice((40, 38.5, 0)), 'phase': rng.choice(('cruise', 'climb', 'descend', 'landing'))}
                          for a, b in zip(points, points[1:])],
            'policy': {name: rng.choice((3, rng.uniform(.5, 60))) for name in POLICY if rng.random() < .6}}


def dress(rng, packet, sensors, checked=False):
    """What a packet says beside the sensors the filter reads; `checked`: after its check, which wants a text as the phase."""
    if rng.random() < .5 and isinstance(packet.get('intent'), dict) and 'phase' in packet['intent']:
        packet['intent'] = intent(rng, packet['intent']['phase'])
        if rng.random() < .15:
            del packet['intent']['policy']
    if rng.random() < .4:
        packet['operations'] = rng.choice((None, {}, {'ground_waiting': rng.choice((True, False, 1)), 'instruction': rng.choice((
            None, {}, {'action': rng.choice(('ground_wait', 'ground_taxi', 'takeoff', None))}, {'reason': 'x'}))}, {'instruction': {'action': 'ground_wait'}}))
    if rng.random() < .3:
        packet['surface_reference'] = rng.choice((None, {}, {'vertiport_id': 'VP001', 'altitude_m': rng.choice((20, 31.5))}))
    vehicle = isinstance(sensors, dict) and sensors.get('vehicle')
    if isinstance(vehicle, dict) and isinstance(vehicle.get('values'), dict) and rng.random() < .5:
        values = vehicle['values'] = dict(vehicle['values'])
        if rng.random() < .8:
            values['actuator_observation'] = rng.choice((None, actuators(rng), actuators(rng), actuators(rng)))
        if rng.random() < .3:
            values.update(rng.choice(({'tilt_deg': 0}, {'tilt_deg': None}, {'rotor_radps': 230}, {'rotor_radps': None}, {} if checked else {'flight_phase': None})))
        if rng.random() < .1:
            values.pop(rng.choice(list(values)))


def cases(rng, count):
    made = motion.cases(rng, count)
    while True:
        steps, clothes = next(made), rng.random() < .8
        seen = set()
        for record, _, _ in steps:
            if clothes and id(record) not in seen and isinstance(record.get('packet'), dict):
                seen.add(id(record))
                dress(rng, record['packet'], record.get('aligned_sensors', record['packet'].get('sensors')))
        yield steps


def run(steps):
    from dataclasses import replace
    from engine.live_twin.domains.uam.sensor_fusion import estimate, prediction_intent
    previous, answers = None, []
    for record, target, settings in steps:
        try:
            entity = estimate(record, target, previous, settings) if settings is not None else estimate(record, target, previous)
            answers.append(entity)
            if entity is not None and 'waypoints' in record['packet'].get('intent', ()):
                route = prediction_intent(entity, record)
                # Nobody checks the phase of the route. What is no text names no phase: '' in C++.
                answers.append(route if isinstance(route.phase, str) else replace(route, phase=''))
        except Exception as error:
            # What cannot be read is a TypeError on both sides; its text was Python's own.
            answers.append((type(error).__name__, '' if isinstance(error, TypeError) else str(error)))
            continue
        previous = entity
    return answers
