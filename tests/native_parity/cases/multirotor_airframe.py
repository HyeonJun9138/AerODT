"""engine/dynamics/multirotor/airframe.py: the VoloCity and made-up packages, whole and with a part missing or wrong."""
import copy
import json
import math
from pathlib import Path
import runpy

HELPERS = Path(__file__).resolve().parents[1]
PACKAGES = runpy.run_path(str(HELPERS / 'multirotor_packages.py'))
runpy.run_path(str(HELPERS / 'plain_loops.py'))['install']('engine.dynamics.multirotor.airframe', 'engine.dynamics.multirotor.plant')

WRONG = object()


def _places(value, path=()):
    """Every key and list item of a document."""
    if isinstance(value, dict):
        for key, item in value.items():
            yield (*path, key)
            yield from _places(item, (*path, key))
    elif isinstance(value, list) and path[-1] in ('layout', 'breakdown'):
        for index, item in enumerate(value):
            yield from _places(item, (*path, index))


def _changed(document, path, value=WRONG):
    """The document with one entry set, or left out."""
    document = copy.deepcopy(document)
    holder = document
    for key in path[:-1]:
        holder = holder[key]
    if value is WRONG:
        del holder[path[-1]]
    else:
        holder[path[-1]] = value
    return document


def _needed(document):
    skip = {'schema_version', 'spec', 'frame', 'note', 'source', 'derived', 'type', 'packs', 'nominal_kwh', 'blades', 'payload_kg',
            'simulation_kg', 'name'}
    return [path for path in _places(document) if not skip.intersection(path[-1:]) and 'derived' not in path]


def cases(rng, count):
    volocity, profile = PACKAGES['volocity']()
    for mass in (None, 900., 950.5, 700.01, 700., 1000, 1000.1, 0, math.nan, math.inf):
        yield 'load', 'volocity', mass
    yield 'load', 'volocity', 900.0000000000001
    yield 'load', 'volo', None
    yield 'load', '../multirotor/kp2_mini', None
    for path in _needed(volocity):                                # one part missing
        yield 'faulty', _changed(volocity, path), profile, rng.choice((None, 850.))
    yield 'faulty', _changed(volocity, ('mass', 'breakdown', 3, 'name')), profile, None
    yield 'faulty', _changed(volocity, ('mass', 'breakdown', 3, 'shape'), 'sphere'), profile, None
    yield 'faulty', _changed(_changed(volocity, ('mass', 'breakdown', 3, 'name')), ('mass', 'breakdown', 3, 'shape'), 'cone'), profile, None
    yield 'faulty', _changed(volocity, ('rotors', 'layout', 2, 'spin'), 'LEFT'), profile, None
    yield 'faulty', _changed(volocity, ('mass', 'breakdown', 8, 'count'), 0), profile, None
    yield 'faulty', _changed(volocity, ('download', 'share'), 1), profile, None
    light = copy.deepcopy(volocity)
    for entry in light['mass']['breakdown']:
        entry.pop('payload', None)
    yield 'faulty', light, profile, 800                           # nothing to put the difference with
    light['mass']['breakdown'][0].update(payload=True, kg=0)
    yield 'faulty', light, profile, 800
    for count in (3.7, 4., -2):                                    # int() of the number of spokes
        yield 'faulty', _changed(volocity, ('mass', 'breakdown', 8, 'count'), count), profile, None
    for _ in range(4):                                            # a payload of many parts
        for entry in light['mass']['breakdown']:
            entry.update({'payload': True} if 'at_m' in entry else {})
            entry['kg'] = round(entry['kg']*rng.uniform(.7, 1.), 2)
        yield 'faulty', copy.deepcopy(light), profile, 895.5
    yield 'faulty', _changed(volocity, ('battery', 'soc', 11), 1.2), profile, None  # a table that goes on above a full battery
    halves = _changed(volocity, ('mass', 'breakdown'),                              # numbers that stand halfway between two roundings
                      [{'name': 'cabin', 'kg': 64., 'shape': 'box', 'at_m': [.0625, -.1875, 1.3125], 'size_m': [1., 1., 1.]}])
    halves['battery'].update(cells_series=1, capacity_ah=500., soc=[0., 1.], cell_ocv_v=[.25, .25])
    yield 'faulty', halves, profile, None
    yield 'defaults', volocity, profile, 'volocity'
    yield 'defaults', volocity, profile, 'kp2_mini'
    for path, value in ((('mass', 'breakdown'), []), (('rotors', 'layout'), []), (('skids', 'contact_x_m'), []),
                        (('mass', 'breakdown', 3, 'kg'), None), (('mass', 'breakdown', 3, 'at_m'), [1., 2.]), (('rotors', 'layout', 0, 'x_m'), 'a'),
                        (('rotors',), []), (('mass',), None), (('download', 'share'), 'a')):
        yield 'refused', _changed(volocity, path, value), profile, None
    for entry in volocity['mass']['breakdown']:
        yield 'mass_properties', [entry], [[1., 0., 2.], [-1., 0., 2.]], None
    yield 'mass_properties', volocity['mass']['breakdown'], [[1., 0., 2.], [-1., .5, 2.]], (0., (1., 2., 3.))
    yield 'mass_properties', [], [[1., 0., 2.]], None
    yield 'rotor_layout', volocity['rotors']['layout']
    while True:
        data, profile = PACKAGES['made_up'](rng)
        kind = rng.random()
        if kind < .55:
            masses = data['mass']
            mass = rng.choice((None, None, masses['maximum_kg'], rng.uniform(masses['empty_kg'], masses['maximum_kg']), masses['empty_kg']))
            yield 'build', data, profile, mass, rng.choice((1.225, rng.uniform(.9, 1.3))), rng.uniform(-.1, 1.1)
        elif kind < .7:
            hubs = [[rng.uniform(-5, 5) for _ in range(3)] for _ in range(rng.randrange(1, 20))]
            extra = rng.choice((None, (rng.uniform(-50, 90), [rng.uniform(-1, 1) for _ in range(3)]), (0, [0, 0, 0])))
            yield 'mass_properties', data['mass']['breakdown'], hubs, extra
        elif kind < .8:
            yield 'rotor_layout', data['rotors']['layout']
        else:
            yield 'faulty', _changed(data, rng.choice(_needed(data))), profile, rng.choice((None, data['mass']['maximum_kg']))


def _numbers(value):
    """Arrays as they are, numpy's numbers as Python's."""
    import numpy as np
    if isinstance(value, np.ndarray):
        value = np.array(value)
        if value.dtype == float:
            value[np.isnan(value)] = np.nan  # the sign of a NaN is the processor's business
        return value
    if isinstance(value, np.generic):
        return value.item()
    return type(value)(map(_numbers, value)) if isinstance(value, (tuple, list)) else value


def _outcome(function, *given):
    try:
        return _numbers(function(*given))
    except TypeError:
        return 'TypeError'
    except Exception as error:
        return type(error).__name__, str(error)


def _described(airframe, rho, soc):
    names = ('id', 'name', 'mass', 'weight', 'cg_m', 'cg_height_m', 'inertia', 'rotor_ids', 'rotor_count', 'hubs', 'axes', 'spin', 'contacts',
             'drag_area_m2', 'drag_centre', 'download_share', 'download_fade_mps', 'hotel_load_w')
    from engine.dynamics.multirotor.airframe import ROOT
    answer = {name: _numbers(getattr(airframe, name)) for name in names}
    answer.update(
        package=airframe.package.relative_to(ROOT).as_posix(),
        rotors=[getattr(airframe.rotors, name) for name in ('radius', 'area', 's', 'theta', 'kappa', 'profile', 'descent_limit')],
        motors=[getattr(airframe.motors, name) for name in ('inertia', 'tau', 'kt', 'resistance', 'peak', 'modulation', 'drag',
                                                             'controller_efficiency')],
        data=airframe.data, profile=airframe.profile,
        hover=[_outcome(airframe.hover_speed), _outcome(airframe.hover_speed, rho)],
        aero=[_outcome(airframe.aero_torque_coefficient), _outcome(airframe.aero_torque_coefficient, rho)],
        battery=_outcome(airframe.battery), bus=[_outcome(airframe.bus_voltage, value) for value in (soc, 1., 0, .1)],
        # The package keeps this text: 872 and 872.0 are not the same here.
        derived=[_outcome(lambda: json.dumps(airframe.derived())), _outcome(lambda: json.dumps(airframe.derived(rho)))])
    return answer


def run(case):
    import numpy as np
    from engine.dynamics.multirotor import airframe as module
    np.seterr(all='ignore')
    name, *given = case
    if name == 'load':
        airframe = module.load(given[0], mass_kg=given[1])
        return _described(airframe, 1.1, .35), airframe.data is module.load(given[0], mass_kg=given[1]).data
    if name == 'defaults':
        data, profile, folder = given
        return [_described(airframe, 1., .5) for airframe in (module.load(), module.build(data, profile),
                                                              module.build(data, profile, module.PACKAGES / folder))]
    if name == 'build':
        data, profile, mass, rho, soc = given
        return _described(module.build(data, profile, mass_kg=mass), rho, soc)
    if name in ('faulty', 'refused'):
        data, profile, mass = given
        try:
            airframe = module.build(data, profile, mass_kg=mass)
        except Exception as error:
            if name == 'refused':
                return 'refused'
            return type(error).__name__, str(error)
        return _described(airframe, 1.2, .5)
    if name == 'mass_properties':
        breakdown, hubs, extra = given
        return _numbers(module.mass_properties(breakdown, np.array(hubs), extra))
    return _numbers(module.rotor_layout(*given))
