"""engine/dynamics/civil.py: how the air taxis are flown, and whether a compiled flight model is the aircraft it is asked for.

Two kinds of cases: the binding of every aircraft model with the installed list of engines and with changed ones, and what a flight
measured after its first tick, untouched or with one thing changed.
"""
MODELS = ('quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8')
NOTHING = (None, True, 0, 1, 1.0, -1, '', 'x', float('nan'), [], {}, {'rotor_id': 'x'})


def told(error):
    """What a caller gets to know. The words of a TypeError are the interpreter's own."""
    return type(error).__name__, '' if isinstance(error, TypeError) else str(error)


def installed():
    import json
    from pathlib import Path
    catalog = json.loads(Path('engine/dynamics/catalog.json').read_text(encoding='utf-8'))
    # How the KP2A is flown on its wing by hand is written there since 26 December 2026. The old file has nothing of it.
    catalog['aircraft']['kp2a']['single'].pop('hand_cruise', None)
    return catalog


def changed(rng, catalog):
    """The list of engines with one thing wrong, or one that nobody minds."""
    entry = catalog['vehicles']['aam.tiltrotor']['serving']
    kind = rng.randrange(10)
    if kind == 0:
        entry['engine'] = rng.choice(('vdt_jsbsim', 'plan_kinematic', 'nobody', ''))
    elif kind == 1:
        entry['controller'] = rng.choice(('runway_controls', 'aerodt_vdt', 'nobody', ''))
    elif kind == 2:
        entry.update(engine='vdt_jsbsim', controller='aerodt_vdt')
    elif kind == 3:
        del catalog['vehicles']['aam.tiltrotor']
    elif kind == 4:
        del catalog['vehicles']['aam.tiltrotor']['serving']
    elif kind == 5:
        del catalog['engines']['native_rigid_body']
    elif kind == 6:
        catalog['engines']['native_rigid_body']['controllers'] = rng.choice(([], ['runway_controls'], ['simple_flight', 'x']))
    elif kind == 7:
        entry['step_s'] = rng.choice((.004, .002, .02, 1.))
    elif kind == 8:  # another engine with the right controller
        catalog['engines']['another'] = {'controllers': ['simple_flight']}
        entry['engine'] = 'another'
    return catalog


def cases(rng, count):
    import copy
    for model in (*MODELS, 'nobody', '', None):
        yield dict(kind='binding', model=model, catalog=None)
    listed = installed()
    while True:
        if rng.random() < .1:
            yield dict(kind='binding', model=rng.choice(MODELS), catalog=changed(rng, copy.deepcopy(listed)))
        else:
            yield dict(kind='observation', model=rng.choice(MODELS), first_tick=rng.choice((True, True, True, False, None)), change=rng.randrange(19), draws=[rng.random() for _ in range(4)],
                       value=rng.choice(NOTHING), later=rng.random() < .15)


def observation(package, step_s, case):
    """What the aircraft measures after one tick, with the change of the case."""
    pick = lambda values, draw: sorted(values)[int(draw * len(values))]
    one, two, three, four = case['draws']
    rotors = {name: dict(thrust_n=100. * one, tilt_actual_rad=round(two, 3) if name in package.tilting_rotor_ids else None) for name in sorted(package.rotor_ids)}
    tilts = {f'hinge_{name}': dict(rotor_id=name, actual_rad=rotors[name]['tilt_actual_rad']) for name in sorted(package.tilting_rotor_ids)}
    actual = dict(schema_version=1, package_id=package.package_id, package_version=package.package_version, controller_id=package.controller_id,
                  airframe=package.airframe, mass_kg=package.mass_kg, physics_time_s=step_s * (3 if case['later'] else 1), rotors=rotors, tilts=tilts)
    change, value = case['change'], case['value']
    hinge, rotor = pick(tilts, three), pick(rotors, four)
    if change < 7:
        actual[('schema_version', 'package_id', 'package_version', 'controller_id', 'airframe', 'mass_kg', 'physics_time_s')[change]] = value
    elif change == 7:
        actual.pop(pick(actual, one))
    elif change == 8:
        rotors[rotor] = value
    elif change == 9:
        rotors.pop(rotor)
    elif change == 10:
        rotors['one_more'] = {}
    elif change == 11:
        tilts[hinge] = value
    elif change == 12:
        tilts.pop(hinge)
    elif change == 13:
        tilts[hinge][('rotor_id', 'actual_rad')[one < .5]] = value
    elif change == 14:
        tilts[hinge]['rotor_id'] = rotor
    elif change == 15:
        return value
    elif change == 16:
        actual[('rotors', 'tilts')[one < .5]] = value
    elif change == 17:  # both show the same, whether that is an angle or not
        tilts[hinge]['actual_rad'] = rotors[tilts[hinge]['rotor_id']]['tilt_actual_rad'] = value
    return actual


def run(case):
    import copy
    import engine.dynamics
    from engine.dynamics import civil
    if case['kind'] == 'binding':
        changes = [function for function in (civil.aam_model, getattr(civil, 'aam_dynamics', None)) if function]
        kept = engine.dynamics._catalog, civil._catalog
        try:
            if case['catalog'] is not None:
                engine.dynamics._catalog = civil._catalog = lambda: copy.deepcopy(case['catalog'])
                for function in changes:
                    function.cache_clear()
            binding = civil.aam_model(case['model'])
            return binding.reference(), binding.package.id, binding.step_s, repr(binding), binding == civil.aam_model(case['model'])
        except Exception as error:  # noqa: BLE001 - an error is an answer too
            return told(error)
        finally:
            engine.dynamics._catalog, civil._catalog = kept
            if case['catalog'] is not None:
                for function in changes:
                    function.cache_clear()
    binding = civil.aam_model(case['model'])
    actual = observation(binding.package, binding.step_s, case)
    try:
        return binding.check_observation(actual, **({} if case['first_tick'] is None else {'first_tick': case['first_tick']}))
    except Exception as error:  # noqa: BLE001
        return told(error)
