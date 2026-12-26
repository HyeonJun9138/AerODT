"""communication/web/wire_snapshot.py: the JSON text of the live stream, byte for byte."""
import enum
import math
import types

STRICT_NUMBERS = True  # 0 and 0.0 are different text

KINDS = ('uam', 'uam', 'uam', 'satellite', 'satellite', 'aircraft', 'drone')
TEXTS = ('KP2A-017', '잠실 F2', '', 'a"b\\c/d', 'tab\tline\nreturn\r', '\x00\x1f\x7f\x80\x9f', '\b\f', '\u2028\u2029', '위성 ☄ 🛰',
         'half \ud83d pair', '\udc00', '</script>', 'é\u0301')
NUMBERS = (0., -0., 1., -1., 1e-5, 9.9999e-5, 1e-4, .001, .0005, .00049999, 1e15, 1e16, 123456789012345680., 1e22, 5e-324, 1.7976931348623157e308,
           .1, .2, .30000000000000004, 2.5, 3.5, .125, .375, 1.005, 2.675, 0.05, 0.15, 0.25, 0.35, 1e3, 100000.05, -3041234.5678912, 4041234.55,
           999999.95, 99999999999999.95, 0.99999995, 359.995, 1766534400.123456, 1766534400.0005, 4503599627370497.5, 9007199254740993.,
           1234567890123.4565, 12345678901234.565, 123456789012345.65)


def cases(rng, count):
    for frame in captured():  # frames a session sent on a real day
        for kinds in ((), ('satellite',), ('uam',)):
            yield 'snapshot', frame, {'clock_rate': rng.choice((None, 1.0, 8, 0.25)), 'compact_kinds': kinds}
    for value in (2.5, 1.26, math.nan, (2.5, 1.26), [.125]):  # the two numbers that are written as they are, whatever they hold
        yield 'compact', {'continuity_id': value, 'discontinuity': value}, {}
        shown = types.SimpleNamespace(entity_id='s', kind='satellite', continuity_id=value)
        yield 'snapshot', dict(entities=(shown,), note=1), {'compact_kinds': ('satellite',)}
    while True:
        kind = rng.random()
        if kind < .5:
            yield 'snapshot', snapshot(rng), options(rng)
        elif kind < .62:
            yield 'snapshot', {**snapshot(rng), rng.choice(('note', 'state_time', 'capabilities', 'detail')): anything(rng)}, options(rng)
        elif kind < .85:
            yield 'compact', {**entity(rng, False), **({} if rng.random() < .5 else {'altitude_m': anything(rng)})}, {}
        elif kind < .9:
            yield 'compact', {name: value for name, value in entity(rng, False).items() if rng.random() < .8}, {}
        else:
            yield 'value', anything(rng, 0), options(rng)


def number(rng):
    pick = rng.random()
    if pick < .3:
        return rng.choice(NUMBERS)*rng.choice((1., 1., -1.))
    if pick < .4:
        return rng.randrange(-5, 2000)
    if pick < .5:
        return round(rng.uniform(-1000, 1000), rng.randrange(0, 9))
    if pick < .6:
        return (rng.randrange(-10**6, 10**6)+.5)/10.**rng.randrange(1, 9)  # ties, as far as a float has them
    if pick < .7:
        return math.ldexp(rng.random()-.5, rng.randrange(-60, 70))
    if pick < .703:
        return rng.choice((math.nan, math.inf, -math.inf))
    return rng.uniform(-7e6, 7e6)


def maybe(rng, value, chance=.4):
    return None if rng.random() < chance else value


def text(rng):
    return rng.choice(TEXTS) if rng.random() < .3 else rng.choice(('ready', 'cruise', 'climb', 'tle:25544', 'sgp4', 'live'))


def vector(rng, count=3):
    values = [number(rng) for _ in range(count)]
    return tuple(values) if rng.random() < .9 else values


def entity(rng, whole=True):
    kind = rng.choice(KINDS)
    fields = dict(
        entity_id=f'{kind}:{rng.randrange(100)}', name=text(rng), kind=kind, position_ecef_m=vector(rng), velocity_ecef_mps=maybe(rng, vector(rng), .2),
        latitude_deg=number(rng), longitude_deg=number(rng), altitude_m=number(rng), heading_deg=maybe(rng, number(rng)),
        state_time=number(rng), observation_time=maybe(rng, number(rng)), received_time=number(rng), orbit_epoch=maybe(rng, number(rng)),
        derivation=text(rng), quality=text(rng), source=text(rng), model_id=text(rng), visual_asset_id=text(rng))
    rest = dict(
        provenance=text(rng), orientation_source=text(rng), visual_match=text(rng), valid_until=maybe(rng, number(rng)),
        discontinuity=rng.random() < .5, continuity_id=rng.choice((0, 1, 77, 2**40, 2**70)), pitch_deg=maybe(rng, number(rng)),
        roll_deg=maybe(rng, number(rng)), tilt_deg=maybe(rng, number(rng)), control_surface_deg=maybe(rng, vector(rng, 4)),
        rotor_radps=maybe(rng, number(rng)), flight_phase=maybe(rng, text(rng)), ground_waiting=rng.random() < .5,
        ground_action=maybe(rng, text(rng)), battery_pct=maybe(rng, number(rng)), charge_state=maybe(rng, text(rng)))
    fields.update({name: value for name, value in rest.items() if rng.random() < .8})
    if whole and rng.random() < .6:
        fields.update(parts(rng))
    return fields


def parts(rng):
    surface = ('SurfaceReference', dict(vertiport_id=text(rng), altitude_m=number(rng)))
    made = dict(
        surface_reference=surface,
        estimation=('SensorEstimation', dict(
            mode=text(rng), **{name: number(rng) for name in ('horizontal_sigma_m', 'vertical_sigma_m', 'correction_m', 'innovation_m',
                                                              'observation_age_s', 'raw_observation_age_s', 'prediction_seconds')},
            gnss_outliers=rng.randrange(4), attitude_outliers=0, barometer_used=rng.random() < .5, alignment_skew_s=number(rng),
            attitude_age_s=number(rng), clock_uncertainty_s=0)),
        estimation_state=('SensorPosterior', dict(anchor=vector(rng), axes=(vector(rng),)*3, position=vector(rng), velocity=vector(rng),
                                                  covariance=(vector(rng),)*3, time=math.nan, seen_gnss=0., attitude=None, attitude_time=0.,
                                                  seen_attitude=0.)),
        display_observation=('DisplayObservation', dict(
            time=number(rng), observation_time=number(rng), context=text(rng), clock='world', position_ecef_m=vector(rng),
            velocity_ecef_mps=vector(rng), heading_deg=maybe(rng, number(rng)), pitch_deg=None, roll_deg=number(rng), tilt_deg=None,
            rotor_radps=maybe(rng, 0), surface_reference=maybe(rng, surface))),
        charging_connection=('ChargingConnection', dict(charger_id='C1', vertiport_id='VP001', longitude_deg=number(rng), latitude_deg=number(rng),
                                                        altitude_m=number(rng), port_right_m=number(rng), port_height_m=1)),
        skid_carrier=('SkidCarrierPose', dict(equipment='dolly', phase=text(rng), north_m=number(rng), east_m=number(rng), heading_deg=number(rng),
                                              reverse=rng.random() < .5, lift_m=0, grip=1., travel_m=number(rng))),
        actuator_observation=('ActuatorObservation', dict(
            schema_version=1, package_id='kp2a', package_version='1.0', airframe=text(rng), physics_time_s=number(rng),
            rotors=tuple(('RotorObservation', dict(id=f'r{index}', thrust_n=number(rng), speed_radps=0, tilt_actual_rad=number(rng)))
                         for index in range(rng.randrange(4))),
            tilts=tuple(('TiltObservation', dict(id=f't{index}', rotor_id='r0', command=number(rng), actual_rad=number(rng),
                                                 **({'target_rad': 0} if rng.random() < .5 else {}))) for index in range(rng.randrange(3))),
            surfaces=tuple(('SurfaceObservation', dict(id='elevator', actual_rad=number(rng))) for _ in range(rng.randrange(2))),
            controller_id=maybe(rng, text(rng)), mass_kg=maybe(rng, 2192.76), commanded_speed_mps=maybe(rng, 0))))
    return {name: value for name, value in made.items() if rng.random() < .6}


def snapshot(rng):
    return dict(schema_version=1, sequence=rng.randrange(10**6), state_time=number(rng),
                entities=tuple(('TwinEntity', entity(rng)) for _ in range(rng.randrange(6))),
                sources=tuple(('SourceStatus', dict(id=text(rng), status='connected', updated_at=maybe(rng, number(rng)), message=text(rng)))
                              for _ in range(rng.randrange(3))), epoch=rng.randrange(5))


def options(rng):
    chosen = {}
    if rng.random() < .6:
        chosen['clock_rate'] = rng.choice((None, 0, 1, 1., 8., 0.25, True, 'fast', number(rng)))
    if rng.random() < .7:
        chosen['compact_kinds'] = rng.choice(((), ('satellite',), ['satellite', 'uam'], {'satellite', 'aircraft'}, frozenset(('drone',)), 'satellite',
                                              None, (None,), ('nothing',), {'satellite': 1}, 0, 5, ([],), ('satellite', 7)))
    if rng.random() < .5:
        chosen['detail'] = rng.choice((None, {}, {'satellite': {'shown': 120, 'total': 16500, 'share': .0072}}, [], 0, anything(rng)))
    return chosen


class Phase(str, enum.Enum):
    CRUISE = 'cruise'


class Level(enum.IntEnum):
    HIGH = 3


class Real(float):
    def __repr__(self):
        return 'not used'


class Slots:
    __slots__ = ('a',)

    def __repr__(self):
        return 'Slots()'


def anything(rng, depth=0):
    """What a dictionary of a route may hold, and what it must not."""
    pick = rng.random()
    if depth > 3 or pick < .35:
        return number(rng)
    if pick < .45:
        return text(rng)
    if pick < .5:
        return rng.choice((None, True, False))
    if pick < .6:
        return [anything(rng, depth+1) for _ in range(rng.randrange(4))]
    if pick < .65:
        return tuple(anything(rng, depth+1) for _ in range(rng.randrange(4)))
    if pick < .8:
        return {rng.choice((text(rng), f'k{index}', index, float(index)+.5, None, True, number(rng))): anything(rng, depth+1)
                for index in range(rng.randrange(4))}
    if pick < .81:
        return {(1, 2): 3}
    return (rng.choice(('phase', 'level', 'real', 'space', 'slots', 'set', 'bytes', 'loop', 'loop_dict', 'loop_object', 'twice', 'numpy', 'numpy_whole',
                        'array', 'class', 'deep', 'empty', 'satellite', 'hidden', 'unhashable', 'nan_name')), 'special')


def made(value):
    """The objects of the program that is under test: ('TwinEntity', {...}) and the special ones."""
    if isinstance(value, tuple) and len(value) == 2 and isinstance(value[0], str) and isinstance(value[1], dict):
        from engine.contracts import actuator_observation, live, sensor_estimation
        for module in (live, sensor_estimation, actuator_observation):
            if hasattr(module, value[0]):
                return getattr(module, value[0])(**{name: made(item) for name, item in value[1].items()})
    if isinstance(value, tuple) and len(value) == 2 and value[1] == 'special':
        return special(value[0])
    if type(value) in (list, tuple):
        return type(value)(made(item) for item in value)
    if type(value) is dict:
        return {key: made(item) for key, item in value.items()}
    return value


def special(name):
    if name == 'phase':
        return Phase.CRUISE
    if name == 'level':
        return Level.HIGH
    if name == 'real':
        return Real(.1)
    if name == 'space':
        return types.SimpleNamespace(b=1, a=[.5, types.SimpleNamespace()])
    if name == 'slots':
        return Slots()
    if name == 'set':
        return {1}
    if name == 'bytes':
        return b'x'
    if name == 'loop':
        items = [1]
        items.append(items)
        return items
    if name == 'loop_dict':
        members = {'a': 1}
        members['self'] = [members]
        return members
    if name == 'loop_object':
        space = types.SimpleNamespace(a=1)
        space.self = {'again': space}
        return space
    if name == 'twice':  # the same object at two places is no loop
        shared = [1, {'a': 2.5}]
        return [shared, shared, {'again': shared}]
    if name.startswith('numpy'):
        import numpy
        return numpy.float64(2.675) if name == 'numpy' else numpy.int64(3)
    if name == 'array':
        import numpy
        return numpy.zeros(2)
    if name == 'class':
        return Slots
    if name == 'deep':
        value = 1
        for _ in range(60):
            value = [value]
        return value
    if name == 'empty':
        return [(), [], {}, '']
    if name == 'satellite':
        return types.SimpleNamespace(kind='satellite', entity_id='s', altitude_m=Real(1.26), position_ecef_m=[1.26, 1, True, None, 'x', [1.26], math.inf],
                                     latitude_deg='text', estimation_state=1)
    if name == 'hidden':
        return types.SimpleNamespace(estimation_state=math.nan, a=1, kind='satellite')
    if name == 'unhashable':
        return types.SimpleNamespace(kind=[], entity_id='s')
    return {math.nan: 1}


def run(case):
    from communication.web import wire_snapshot
    from engine.contracts.live import CAPABILITIES, Snapshot
    way, fields, chosen = case
    fields, chosen = made(fields), {name: made(value) for name, value in chosen.items()}
    if way == 'compact':
        return wire_snapshot.compact_value(fields), wire_snapshot.COMPACT_TEXT, wire_snapshot.COMPACT_NUMBERS
    if way == 'value':
        snapshot = types.SimpleNamespace(value=fields)
    elif set(fields) <= {'schema_version', 'sequence', 'state_time', 'entities', 'sources', 'epoch'}:
        snapshot = Snapshot(**fields)
    else:
        snapshot = types.SimpleNamespace(**fields)
    before = list(vars(snapshot)), list(CAPABILITIES.items())
    rate = (chosen.pop('clock_rate'),) if 'clock_rate' in chosen else ()
    text = wire_snapshot.encode_snapshot(snapshot, CAPABILITIES, *rate, **chosen)
    return text, before == (list(vars(snapshot)), list(CAPABILITIES.items()))
