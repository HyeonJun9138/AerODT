"""models/vehicle_flight_models.py: which flight dynamics each offered aircraft is bound to, and the timing data of each."""
import copy
import json
from pathlib import Path
import tempfile

STRICT_NUMBERS = True  # `reference()` is saved with every plan
AIRCRAFT = ('projectairsim_airtaxi', 'x_57', 'joby_s4', 'kp2a', 'kp2a_skid', 'amvlab_evtol', 'nasa_lift_cruise', 'nasa_tiltwing', 'nasa_multi_tiltrotor',
            'nasa_tiltduct_direct', 'nasa_tiltduct_cross', 'nasa_quadrotor_collflap', 'nasa_quadrotor_rpm', 'nasa_side_by_side', 'nasa_qsmr')
MODELS = ('quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8')
UNKNOWN = ('future_aircraft', "o'brien", 'a "b"', "both ' and \"", 'back\\slash', '조비 S4', 'new\nline\ttab', ' ')
FIELDS = ('id', 'package_id', 'package_version', 'airframe', 'controller_id', 'mass_kg', 'rotor_count', 'tilt_count', 'tested_cruise_mps', 'label',
          'native_variant', 'visual_asset_id', 'rotor_ids', 'tilting_rotor_ids', 'cache_key')
FRONT, REAR = ['F1', 'F2'], ['R1', 'R2']
MANIFEST = {'package_id': 'made', 'version': '1.0', 'airframe': 'vtol-front-tiltrotor', 'controller': 'made-v1', 'physics': 'fast-physics',
            'model': {'airframe-setup': 'vtol-front-tiltrotor', 'mass_kg': 1500}, 'rotor_count': 4, 'tilt_count': 2, 'front_rotor_ids': FRONT,
            'rear_rotor_ids': REAR, 'visual_asset_id': 'plane', 'validated_cruise_mps': 59}
TIMING = {'schema_version': 1, 'acceleration_mps2': 2, 'turn_acceleration_mps2': 1.8, 'turn_speed_mps': 15, 'transition_s': 14., 'notes': 'x'}


def package(manifest=(), timing=(), without=()):
    made = copy.deepcopy({'manifest': MANIFEST, 'timing': TIMING})
    made['manifest'].update(manifest)
    made['timing'].update(timing)
    for group, name in without:
        del made[group][name]
    return made


PACKAGES = [package(), package({'airframe': 'vtol-tiltrotor', 'model': {'airframe-setup': 'vtol-tiltrotor', 'mass_kg': 2.5}, 'tilt_count': 4}),
            package({'rotor_count': 4., 'tilt_count': 2., 'validated_cruise_mps': 60.5, 'version': '2'}),
            package({'airframe': 'other'}), package({'airframe': 'other', 'tilt_count': 4}), package({'physics': 'slow'}), package({'rotor_count': 5}), package({'tilt_count': 4}),
            package({'front_rotor_ids': ['F1', 'R1']}), package({'front_rotor_ids': ['F1', 'R1'], 'rotor_count': 3}),
            package({'front_rotor_ids': ['F1', 'F1']}), package({'visual_asset_id': 'boat'}),
            package({'visual_asset_id': 'other_plane'}), package({'front_rotor_ids': [], 'rear_rotor_ids': [], 'rotor_count': 0, 'tilt_count': 0}),
            package(without=[('manifest', 'front_rotor_ids'), ('manifest', 'rear_rotor_ids')]),
            *(package(without=[('manifest', name)]) for name in MANIFEST if 'rotor_ids' not in name),
            *(package(timing={name: value}) for name, value in (('schema_version', 2), ('schema_version', None), ('schema_version', 1.), ('schema_version', True),
                                                                 ('acceleration_mps2', .5),
                                                                 ('turn_speed_mps', 0), ('turn_speed_mps', -1.), ('transition_s', 0.),
                                                                 ('acceleration_mps2', 1e400), ('acceleration_mps2', float('nan')))),
            *(package(without=[('timing', name)]) for name in TIMING if name != 'notes'), {'manifest': MANIFEST}, {'timing': TIMING}]


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 900 --call models.vehicle_flight_models:model ...
    yield from ((name, arguments) for name, arguments, _ in captured()[:200])
    yield from (('model', (name,)) for name in (*MODELS, *UNKNOWN, 'kp2a', '', None))
    yield from (('for_aircraft', (name,)) for name in (*AIRCRAFT, *UNKNOWN, 'kp2a_tilt', '', None))
    yield from (('eta_performance', (name,)) for name in (*MODELS, *UNKNOWN, '', None))
    yield 'for_aircraft', ()
    yield from (('for_plan', (plan,)) for plan in ({}, {'aircraft': None}, {'aircraft': {}}, {'aircraft': {'asset_id': None, 'flight_model': None}},
                                                   {'aircraft': {'asset_id': 'future'}}, {'aircraft': {'asset_id': 'kp2a', 'flight_model': {}}},
                                                   {'aircraft': {'asset_id': 'kp2a', 'flight_model': 'kp2a_tilt'}}, {'aircraft': {'asset_id': 'kp2a', 'flight_model': []}}))
    for asset in (*AIRCRAFT, None):
        yield from (('pinned', (asset, pin, {})) for pin in MODELS)  # a plan saved with each model
    yield from (('package', (made,)) for made in PACKAGES)
    while True:
        change = rng.choice(({}, {rng.choice(FIELDS[:10]): rng.choice(('99', 1600, 1600., None, 4, 4.))}, {'added': 1}, {rng.choice(FIELDS[:10]): KeyError}))
        yield 'pinned', (rng.choice(AIRCRAFT), rng.choice((None, None, *MODELS)), change)  # None: its own model


def shown(value):
    if not hasattr(value, 'reference'):
        return value
    try:
        value.mass_kg = 1.
    except AttributeError:
        return [getattr(value, name) for name in FIELDS]+[value.reference()]
    raise AssertionError('everybody holds the same model: it cannot be changed')


def run(case):
    from models import vehicle_flight_models as models
    name, arguments = case
    if name == 'package':
        return installed(models, *arguments)
    if name == 'pinned':
        asset, pin, change = arguments
        saved = dict((models.model(pin) if pin else models.for_aircraft(asset)).reference(), **{key: value for key, value in change.items() if value is not KeyError})
        saved = {key: value for key, value in saved.items() if change.get(key) is not KeyError}
        plan = {'aircraft': {'asset_id': asset, 'flight_model': saved}, 'legs': []}
        assert models.for_plan(plan) is models.for_plan(plan)
        return shown(models.for_plan(plan))
    return shown(getattr(models, name)(*arguments))


def installed(module, made):
    """The answers while this one package is installed instead of the usual ones."""
    usual = module.PACKAGES
    try:
        return answers_of(module, made)
    finally:
        module.PACKAGES = usual
        forget(module)


def forget(module):
    for name in ('_catalog', 'model', 'eta_performance', 'catalog'):  # what has been read is kept there
        getattr(getattr(module, name, None), 'cache_clear', lambda: None)()


def answers_of(module, made):
    with tempfile.TemporaryDirectory() as folder:
        module.PACKAGES = Path(folder)
        forget(module)
        (module.PACKAGES / 'made').mkdir()
        bindings = {'models': {'made_model': {'package': 'made', 'label': '만든 기체', 'native_variant': 'made_variant'},
                               'missing_model': {'package': 'nowhere', 'label': '-', 'native_variant': '-'}},
                    'aircraft': {'plane': 'made_model', 'other_plane': 'missing_model', 'ghost': 'no_model'}}
        (module.PACKAGES / 'flight_model_bindings.json').write_text(json.dumps(bindings), encoding='utf-8')
        for part, file in (('manifest', 'manifest.json'), ('timing', 'eta_estimation.json')):
            if part in made:
                (module.PACKAGES / 'made' / file).write_text(json.dumps(made[part]), encoding='utf-8')
        answers = []
        for name, argument in (('eta_performance', 'made_model'), ('model', 'made_model'), ('for_aircraft', 'plane'), ('for_aircraft', 'ghost'),
                               ('for_aircraft', None), ('for_aircraft', ''), ('for_plan', {}),  # the usual aircraft is not among these
                               ('eta_performance', 'made_model'), ('model', 'missing_model')):
            try:
                answers.append(shown(getattr(module, name)(argument)))
            except OSError as error:  # its text names the temporary folder
                answers.append(type(error).__name__)
            except (ValueError, KeyError) as error:
                answers.append((type(error).__name__, str(error)))
        return answers
