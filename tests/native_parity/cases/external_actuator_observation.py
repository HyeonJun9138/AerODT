"""communication/external/actuator_observation.py: which actuator measurements of another program are taken."""
import copy
import math

FRONT = ('Prop_FL_actuator', 'Prop_FR_actuator')
REAR = ('Prop_RL_actuator', 'Prop_RR_actuator')


def cases(rng, count):
    # record_flights.py keeps what every runner program reports
    yield from captured()
    yield from edges()
    while True:
        value = observation(rng)
        for _ in range(rng.choice((0, 0, 1, 1, 1, 2))):
            damage(rng, value)
        yield value


def number(rng, low, high):
    return rng.choice((rng.uniform(low, high), rng.uniform(low, high), round(rng.uniform(low, high)), low, high))


def observation(rng):
    """What a runner or a manual flight says of its motors, hinges and surfaces, for one of the three airframes."""
    airframe = rng.choice(('vtol-front-tiltrotor', 'vtol-front-tiltrotor', 'vtol-quad-tiltrotor', 'vtol-lift-cruise'))
    names = (*FRONT, *REAR) if airframe != 'vtol-lift-cruise' else tuple(f'Rotor.{index}' for index in range(rng.randrange(0, 34)))
    tilting = {'vtol-front-tiltrotor': FRONT, 'vtol-quad-tiltrotor': names}.get(airframe, ())
    value = dict(schema_version=1, package_id='front_tiltrotor_uam', package_version='0.1.0', airframe=airframe)
    for name, low, high in (('mass_kg', .001, 1e7), ('manual_speed_limit_mps', 1, 200), ('manual_operating_speed_mps', 0, 1e6),
                            ('commanded_speed_mps', 0, 1e6)):
        if rng.random() < .4:
            value[name] = number(rng, low, high)
    if rng.random() < .5:
        value['controller_id'] = 'aerodt_vdt'
    value['physics_time_s'] = number(rng, 0, 172800)
    value['rotors'] = {name: dict(thrust_n=number(rng, 0, 1e7), speed_radps=number(rng, 0, 10000),
                                  tilt_actual_rad=(rng.uniform(-math.pi, math.pi) if name in tilting else
                                                   rng.choice((0., 0, 1e-9, -1e-9, 1e-10)))) for name in names}
    value['tilts'] = {}
    for name in tilting:
        hinge = dict(rotor_id=name, command=number(rng, 0, 1), actual_rad=rng.uniform(-math.pi, math.pi))
        if rng.random() < .5:
            hinge.update(target_rad=rng.uniform(-math.pi, math.pi), rate_radps=number(rng, -10000, 10000))
        value['tilts'][name.replace('_actuator', '_tilt_actuator')] = hinge
    value['surfaces'] = {f'Surface-{index}': dict(actual_rad=rng.uniform(-math.pi, math.pi)) for index in range(rng.randrange(0, 5))}
    if rng.random() < .3:
        items = list(value.items())
        rng.shuffle(items)
        value = dict(items)
    if rng.random() < .1:
        value['note'] = 'more than the contract asks'
    return value


STRANGE = (None, True, False, 'x', '', 'a b', 'ü', 'a'*100, 'a'*101, -1, 0, 1, 1.0, 2, 3.2, -3.2, 1e9, math.nan, math.inf, -math.inf, 10**400,
           [], {}, [1], ['thrust_n', 'speed_radps', 'tilt_actual_rad'], ['actual_rad'], {'actual_rad': 1}, 'Prop_FL_actuator')


def damage(rng, value):
    """Something missing, something too much, or something that is not what it should be."""
    places = [value]
    for name in ('rotors', 'tilts', 'surfaces'):
        if isinstance(value.get(name), dict):
            places += [value[name], *(item for item in value[name].values() if isinstance(item, dict))]
    place = rng.choice(places)
    name = rng.choice(sorted(place, key=str)) if place and rng.random() < .9 else rng.choice(('extra', 'x y', 'target_rad', 'mass_kg', 7))
    if rng.random() < .35:
        place.pop(name, None)
    else:
        place[name] = copy.deepcopy(rng.choice(STRANGE))


def edges():
    for value in STRANGE:
        yield value
    plain = dict(schema_version=1, package_id='p', package_version='1', airframe='a', physics_time_s=0, rotors={}, tilts={}, surfaces={})
    yield plain
    for name in plain:
        for value in STRANGE:
            yield dict(plain, **{name: value})
        yield {key: value for key, value in plain.items() if key != name}
    for known in range(1, len(plain)):  # the first of the missing ones is named
        yield dict(list(plain.items())[:known])
    for name in ('controller_id', 'mass_kg', 'manual_speed_limit_mps', 'manual_operating_speed_mps', 'commanded_speed_mps'):
        for value in (*STRANGE, .001, .0009, 1e7, 1.0000001e7, 1e6, 1000001, .999, 200, 200.01):
            yield dict(plain, **{name: value})
    rotor = dict(thrust_n=1., speed_radps=2., tilt_actual_rad=0.)
    for value in STRANGE:
        yield dict(plain, rotors={'r': value})
        yield dict(plain, tilts={'t': value})
        yield dict(plain, surfaces={'s': value})
        yield dict(plain, rotors={'r': rotor}, tilts={'t': dict(rotor_id=value, command=.5, actual_rad=0.)})
        for name in rotor:
            yield dict(plain, rotors={'r': dict(rotor, **{name: value})})
    for count in (32, 33):
        yield dict(plain, surfaces={f's{index}': {'actual_rad': 0.} for index in range(count)})
    # The front tiltrotor: both hinges on one propeller, a third hinge, a rear propeller that leans.
    whole = dict(plain, airframe='vtol-front-tiltrotor', rotors={name: dict(rotor) for name in (*FRONT, *REAR)},
                 tilts={name: dict(rotor_id=name, command=.5, actual_rad=0.) for name in FRONT})
    yield whole
    yield dict(whole, rotors={name: rotor for name in FRONT})
    yield dict(whole, tilts={'a': whole['tilts'][FRONT[0]], 'b': whole['tilts'][FRONT[0]]})
    yield dict(whole, tilts={**whole['tilts'], 'c': whole['tilts'][FRONT[0]]})
    yield dict(whole, tilts={'a': dict(rotor_id=FRONT[0], command=0, actual_rad=0), 'b': dict(rotor_id=REAR[0], command=0, actual_rad=0)})
    for lean in (1e-9, math.nextafter(1e-9, 1), -1.0000001e-9, 0):
        yield dict(whole, rotors={**whole['rotors'], REAR[1]: dict(rotor, tilt_actual_rad=lean)})
    # Every bound from both sides, as near to it as a number can be.
    hinge = dict(rotor_id='r', command=.5, actual_rad=0., target_rad=0., rate_radps=0.)
    for name, low, high in (('mass_kg', .001, 1e7), ('manual_speed_limit_mps', 1, 200), ('manual_operating_speed_mps', 0, 1e6),
                            ('commanded_speed_mps', 0, 1e6), ('physics_time_s', 0, 172800)):
        for value in around(low, high):
            yield dict(plain, **{name: value})
    for name, low, high in (('thrust_n', 0, 1e7), ('speed_radps', 0, 10000), ('tilt_actual_rad', -math.pi, math.pi)):
        for value in around(low, high):
            yield dict(plain, rotors={'r': dict(rotor, **{name: value})})
    for name, low, high in (('command', 0, 1), ('actual_rad', -math.pi, math.pi), ('target_rad', -math.pi, math.pi), ('rate_radps', -10000, 10000)):
        for value in around(low, high):
            yield dict(plain, rotors={'r': rotor}, tilts={'t': dict(hinge, **{name: value})})
    for value in around(-math.pi, math.pi):
        yield dict(plain, surfaces={'s': {'actual_rad': value}})


def around(low, high):
    return low, high, math.nextafter(low, -math.inf), math.nextafter(high, math.inf), low-.4, high+.4


def run(value):
    from communication.external.actuator_observation import validate_actuator_observation
    try:
        return validate_actuator_observation(value) is value
    except TypeError:  # Python names the operator that failed, the C++ module the argument
        return 'TypeError'
