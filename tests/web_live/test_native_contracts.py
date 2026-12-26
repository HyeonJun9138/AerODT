"""The records of engine/contracts exist twice, as dataclasses and as C++ structs. They must stay one and the same."""
import dataclasses
import random
import types
import typing

import pytest

from communication.web.wire_snapshot import encode_snapshot
from engine.contracts import actuator_observation, live, prediction, sensor_estimation
from foundation.native import load

native = load('live_contracts')
wire = load('wire_snapshot')

CONTRACTS = [getattr(module, name) for module, names in (
    (live, ('SurfaceReference', 'DisplayObservation', 'ChargingConnection', 'SkidCarrierPose', 'TwinEntity', 'SourceStatus', 'Snapshot')),
    (actuator_observation, ('RotorObservation', 'TiltObservation', 'SurfaceObservation', 'ActuatorObservation')),
    (sensor_estimation, ('SensorPosterior', 'SensorEstimation')),
    (prediction, ('PredictionWaypoint', 'UamPredictionIntent'))) for name in names]
# Records that are written as text keep `0` and `0.0` apart. The others only take part in calculations.
WRITTEN = [cls for cls in CONTRACTS if cls.__name__ not in ('SensorPosterior', 'PredictionWaypoint', 'UamPredictionIntent')]
# Fields the dataclass only calls `tuple`, or whose tuple holds something else than numbers.
SHAPES = {'axes': (3, 3), 'covariance': (3, 3)}
by_name = pytest.mark.parametrize('cls', CONTRACTS, ids=lambda cls: cls.__name__)


def number(rng, whole):
    if whole and rng.random() < .3:
        return rng.choice((0, 1, -7, 2193))
    return rng.choice((0., -0., 1e-7, 1e16, 5e-324, .1)) if rng.random() < .3 else rng.uniform(-7e6, 7e6)


def text(rng):
    return rng.choice(('KP2A-017', '', '잠실 F2', 'a"b\\c\n', 'cruise', '\U0001f6f0'))


def sample(rng, cls):
    """A record with something in every field, made from the kinds the dataclass declares."""
    hints = typing.get_type_hints(cls)
    return cls(**{field.name: value(rng, cls, field.name, hints[field.name]) for field in dataclasses.fields(cls)})


def value(rng, cls, name, kind):
    whole = cls in WRITTEN
    if isinstance(kind, types.UnionType):
        choices = [choice for choice in typing.get_args(kind) if choice is not type(None)]
        return None if rng.random() < .3 else value(rng, cls, name, choices[0])
    if name == 'signature':
        return (('noise_m', .5), ('filter', 'adaptive'), ('limits', [1, 2.5, None]))[:rng.randrange(4)]
    if name in SHAPES:
        rows, columns = SHAPES[name]
        return tuple(tuple(number(rng, whole) for _ in range(columns)) for _ in range(rows))
    if kind is tuple:
        return tuple(number(rng, whole) for _ in range(3))
    if typing.get_origin(kind) is tuple:
        inside = typing.get_args(kind)
        if inside[-1] is Ellipsis:
            return tuple(sample(rng, inside[0]) for _ in range(rng.randrange(4)))
        return tuple(number(rng, whole) for _ in inside)
    if dataclasses.is_dataclass(kind):
        return sample(rng, kind)
    return {str: lambda: text(rng), float: lambda: number(rng, whole), bool: lambda: rng.random() < .5,
            int: lambda: rng.randrange(-3, 10**12)}[kind]()


def exact(value):
    """The value with the kind of everything in it."""
    if dataclasses.is_dataclass(value):
        return type(value).__name__, [(field.name, exact(getattr(value, field.name))) for field in dataclasses.fields(value)]
    if isinstance(value, (tuple, list)):
        return type(value).__name__, [exact(item) for item in value]
    return type(value).__name__, repr(value)


def test_every_contract_has_the_same_fields_in_the_same_order():
    assert set(native.FIELDS) == {cls.__name__ for cls in CONTRACTS}
    for cls in CONTRACTS:
        assert native.FIELDS[cls.__name__] == [field.name for field in dataclasses.fields(cls)], cls.__name__
    declared = {item for module in (live, actuator_observation, sensor_estimation, prediction) for item in vars(module).values()
                if dataclasses.is_dataclass(item)}
    # The only record without a C++ side: the answer of an extension that is not there yet.
    assert {cls.__name__ for cls in declared - set(CONTRACTS)} <= {'ExtensionOutcome'}


@by_name
def test_a_new_record_starts_with_the_same_values(cls):
    empty = getattr(native, f'empty_{cls.__name__}')()
    assert type(empty) is cls
    for field in dataclasses.fields(cls):
        if field.default is not dataclasses.MISSING:
            assert exact(getattr(empty, field.name)) == exact(field.default), field.name


def test_capabilities_are_the_same():
    assert list(native.CAPABILITIES.items()) == list(live.CAPABILITIES.items())


@by_name
def test_there_and_back(cls):
    rng = random.Random(7)
    copy, equal = getattr(native, f'copy_{cls.__name__}'), getattr(native, f'equal_{cls.__name__}')
    for _ in range(200):
        record = sample(rng, cls)
        back = copy(record)
        assert back == record and hash_or_none(back) == hash_or_none(record)
        assert equal(record, back)
        if cls in WRITTEN and getattr(record, 'estimation_state', None) is None and cls is not live.Snapshot:
            assert exact(back) == exact(record)
        for field in dataclasses.fields(cls):  # one other value makes another record
            other = value(rng, cls, field.name, typing.get_type_hints(cls)[field.name])
            assert equal(record, dataclasses.replace(record, **{field.name: other})) == (other == getattr(record, field.name))


def hash_or_none(record):
    try:
        return hash(record)
    except TypeError:  # the settings of a posterior can hold a list
        return None


def test_records_made_in_python_and_in_cpp_give_the_same_text():
    rng = random.Random(11)
    for index in range(150):
        snapshot = sample(rng, live.Snapshot)
        kinds = rng.choice(((), ('satellite',), ('uam', 'satellite')))
        entities = tuple(dataclasses.replace(entity, kind=rng.choice(('uam', 'satellite', 'drone'))) for entity in snapshot.entities)
        snapshot = dataclasses.replace(snapshot, entities=entities)
        rate, detail = rng.choice((None, 1, 1., .25)), rng.choice((None, {'satellite': {'shown': index, 'share': .5}}))
        text = encode_snapshot(snapshot, live.CAPABILITIES, rate, compact_kinds=kinds, detail=detail)
        assert wire.encode_records(snapshot, rate, compact_kinds=kinds, detail=detail) == text
        assert 'estimation_state' not in text


def test_an_infinite_number_has_no_text_in_either_way():
    entity = dataclasses.replace(sample(random.Random(3), live.TwinEntity), kind='uam', altitude_m=float('nan'))
    snapshot = live.Snapshot(1, 2, 3., (entity,), ())
    for write in (lambda: encode_snapshot(snapshot, live.CAPABILITIES), lambda: wire.encode_records(snapshot)):
        with pytest.raises(ValueError, match='Out of range float values are not JSON compliant: nan'):
            write()


def test_the_flight_models_message_becomes_the_same_observation():
    rng = random.Random(5)
    for _ in range(200):
        record = sample(rng, actuator_observation.ActuatorObservation)
        groups = {name: {f'{name}-{index}': {key: item for key, item in vars(part).items() if key != 'id'}
                         for index, part in enumerate(getattr(record, name))} for name in ('rotors', 'tilts', 'surfaces')}
        message = {**vars(record), **groups}
        for name in ('controller_id', 'mass_kg', 'commanded_speed_mps'):
            if message[name] is None and rng.random() < .5:
                del message[name]
        expected = actuator_observation.ActuatorObservation.from_wire(message)
        assert exact(native.actuator_observation(message)) == exact(expected)


def test_a_message_with_a_missing_or_an_unknown_member_is_refused():
    message = dict(schema_version=1, package_id='p', package_version='1', airframe='a', physics_time_s=1., tilts={}, surfaces={},
                   rotors={'r0': dict(thrust_n=1., speed_radps=2., tilt_actual_rad=0)})
    assert native.actuator_observation(message).rotors[0].id == 'r0'
    with pytest.raises(KeyError):
        native.actuator_observation({key: item for key, item in message.items() if key != 'airframe'})
    with pytest.raises(KeyError):
        native.actuator_observation({**message, 'rotors': {'r0': dict(thrust_n=1., speed_radps=2.)}})
    with pytest.raises(ValueError, match='r0'):
        native.actuator_observation({**message, 'rotors': {'r0': dict(thrust_n=1., speed_radps=2., tilt_actual_rad=0, colour=1)}})


def test_any_object_with_the_fields_will_do_and_a_wrong_value_names_its_field():
    record = sample(random.Random(1), live.TwinEntity)
    stand_in = types.SimpleNamespace(**vars(record))
    assert native.copy_TwinEntity(stand_in) == record
    stand_in.altitude_m = 'high'
    with pytest.raises(TypeError, match='TwinEntity.altitude_m: expected a number, got str'):
        native.copy_TwinEntity(stand_in)
    stand_in.altitude_m = True
    with pytest.raises(TypeError, match='TwinEntity.altitude_m'):
        native.copy_TwinEntity(stand_in)
    del stand_in.altitude_m
    with pytest.raises(AttributeError, match='altitude_m'):
        native.copy_TwinEntity(stand_in)
    with pytest.raises(ValueError, match='TwinEntity.position_ecef_m: expected 3 values, got 2'):
        native.copy_TwinEntity(dataclasses.replace(record, position_ecef_m=(1., 2.)))
