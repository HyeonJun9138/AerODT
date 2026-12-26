"""engine/dynamics/vdt/plant.py: a delivered aircraft with the clocks of AerODT, and the two stages it adds for its own law (the rates in
the axes of the wind, the flow and the ground at each rotor), which the reference puts in the place of methods of the delivery."""
import dataclasses
import math
from pathlib import Path
import runpy
from types import SimpleNamespace

FOLDER = runpy.run_path(str(Path(__file__).resolve().parent / 'vdt_definition.py'))['folder']
VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
COMPARE_INPUTS = False
STEADY = {'kp2a_v05': (.62, 13., 2.3), 'kp2b_v23': (.55, 0., .4)}


def cases(rng, count):
    for name in STEADY:
        yield name, dict(drive_substeps='auto', ground_substeps='auto', cg='database'), True, True, {}, [((.5, 3.), {}, 30), (None, {}, 40)]
        yield name, {}, False, False, dict(altitude_m=1.), [(None, {}, 20)]
        for options in (dict(cg='nose'), dict(drive_substeps=0), dict(ground_substeps=0), dict(ground_substeps=2.5), dict(drive_substeps='many')):
            yield name, options, False, False, {}, []
        yield name, {}, False, False, dict(altitude_m=-6.), []
        yield name, dict(dt=.02), False, True, dict(altitude_m=50.), [(None, {'tilt_L': 1e300, 'throttle1': 1.}, 20), (None, {'ail': math.inf}, 5)]
        # Wheels that damp so much, or a body that turns so easily, that the contact needs shorter steps than usual.
        much = 15. if name == 'kp2a_v05' else 2.
        for made in (dict(damping=[(3.*much, 3.*much)]*4), dict(damping=[(1., 7.*much), (6.*much, 1.), (2.*much, 2.), (1., 9.*much)]), dict(weight={'ixx': .4/much**1.4}),
                     dict(weight={'iyy': .3/much}), dict(weight={'ixx': .3/much, 'iyy': .7}, damping=[(1., 2.), (2., 1.), (3., 2.), (1., 1.)])):
            yield name, dict(cg='database', ground_substeps='auto', drive_substeps='auto', made=made), True, True, dict(altitude_m=1.2), [(None, {}, 12)]
        yield name, dict(ground_substeps=3), False, False, dict(altitude_m=-5.), [(None, {}, 3)]
        yield name, dict(ground_substeps='auto'), False, False, dict(altitude_m=-5.004), []
        # Tumbling into the ground: which wheel is the lowest changes.
        for low in (1, 2, 3, 4):
            throttles = {f'throttle{i}': 0. if i == low else STEADY[name][0] for i in range(1, 5)}
            yield name, dict(cg='database', ground_substeps='auto', drive_substeps='auto'), True, True, dict(altitude_m=5.), [(None, throttles, 150)]
    while True:
        name = rng.choice(tuple(STEADY))
        options = dict(dt=rng.choice((.01, .01, .005, .0025, .02)), cg=rng.choice(('database', 'rotor_centre')),
                       drive_substeps=rng.choice(('auto', 'auto', 1, 2, 5)), ground_substeps=rng.choice(('auto', 'auto', 1, 3)))
        legs = []
        for _ in range(rng.randrange(1, 5)):
            legs.append((rng.choice((None, (rng.uniform(-9, 9), rng.uniform(-9, 9)))), orders(rng, name), rng.randrange(5, 60)))
        yield name, options, rng.random() < .7, rng.random() < .7, start(rng, name), legs


def start(rng, name):
    given = dict(altitude_m=rng.choice((STEADY[name][2], STEADY[name][2] + .2, rng.uniform(0, 5), rng.uniform(5, 400))))
    for key, value in (('north_m', rng.uniform(-99, 99)), ('east_m', rng.uniform(-99, 99)), ('heading_deg', rng.uniform(-180, 540)), ('soc', rng.uniform(.05, 1)),
                       ('wind_ned_mps', (rng.uniform(-12, 12), rng.uniform(-12, 12), rng.uniform(-1, 1))), ('home', (37.5 + rng.random(), 126.9, rng.uniform(0, 90)))):
        if rng.random() < .6:
            given[key] = value
    return given


def orders(rng, name):
    throttle, pitch, _ = STEADY[name]
    given = {f'throttle{i}': throttle * rng.uniform(.85, 1.25) for i in range(1, 5)}
    if rng.random() < .6:
        tilt = rng.uniform(0, 90)
        given.update(tilt_L=tilt, tilt_R=tilt + rng.uniform(-3, 3))
    for surface in ('ail', 'lrv', 'rrv'):
        if rng.random() < .5:
            given[surface] = rng.uniform(-25, 25)
    if pitch and rng.random() < .7:
        given['prop_pitch'] = pitch * rng.uniform(.6, 1.4)
        if rng.random() < .6:
            given.update({f'prop_pitch{i}': pitch * rng.uniform(.6, 1.4) for i in range(1, 5)})
    return given


def aircraft(name, options, flow, rates):
    """A plant and what it says of its ground, from either side."""
    options = dict(options)
    if made := options.pop('made', None):
        options['database'] = FOLDER(name, made)
    if VDT['native']('vdt_plant'):
        from engine.dynamics.vdt.native_plant import NativeVdtPlant
        plant = NativeVdtPlant(name, **options)
        data = plant.data
        if flow:
            diameter = float(__import__('foundation.native', fromlist=['load']).load('vdt_definition').DeliveredAircraft(str(plant.database), name, False, (18, 34)).diameter)
            plant.use_hub_flow(data.span_m + 1.5*diameter, diameter)
        if rates:
            plant.use_rate_axis_blend(18., 34.)
        return plant, lambda: (plant.ground_forces, plant.ground_gains)
    from engine.dynamics.vdt.plant import VdtPlant
    from engine.dynamics.vdt.runtime import VdtRuntime
    plant = VdtPlant(name, **options)
    rotors, geometry = list(plant.fdm.aircraft.rotors.values()), plant.fdm.aircraft.db['geometry']
    cg = [float(geometry[f'cg_{axis}']) for axis in 'xyz']
    flight = SimpleNamespace(plant=plant, ground_force=[0.]*4, ground_gain=[1.]*4, propellers=tuple(r['eps'].propeller for r in rotors), model=SimpleNamespace(
        arms=[(cg[0] - r['x'], r['y'] - cg[1], cg[2] - r['z']) for r in rotors], span=plant.data.span_m, incidence_blend_deg=(18, 34),
        diameter=float(rotors[0]['eps'].propeller.db['diameter'])))
    if flow:
        VdtRuntime._connect_rotor_flow(flight)
    if rates:
        VdtRuntime._connect_rate_axes(flight)
    return plant, lambda: (flight.ground_force, flight.ground_gain)


def run(case):
    name, options, flow, rates, start, legs = case
    try:
        plant, ground = aircraft(name, options, flow, rates)
        plant.reset(**start)
    except ValueError as error:
        return str(error)
    answers = [(plant.aircraft_id, plant.cg, plant.dt, plant.drive_substeps, plant.ground_substeps, plant.ground_drive_substeps)]
    for wind, given, steps in legs:
        if wind:
            plant.set_wind((*wind, 0.))
        for step in range(steps):
            try:
                plant.step(given if step == 0 else None)
            except (RuntimeError, ValueError) as error:
                return answers + [str(error)]
            forces, gains = ground()
            state = plant.state()
            answers.append((plant.time_s, bool(plant.near_ground()), numbers(dataclasses.asdict(state)), float(state.altitude_m), numbers(list(forces)), numbers(list(gains)),
                            shown(plant.telemetry()) if step % 7 == 0 else None))
    return answers


def shown(board):
    """The readings by their paths. The delivery adds some of its groups as they first come up. The name and the folder of its database
    stand among them; the plant of AerODT has them as its attributes only."""
    return dict(sorted((name, value) for name, value in paths(board) if name not in ('aircraft/id', 'aircraft/db_path')))


def paths(board, prefix=''):
    for name, value in board.items():
        if isinstance(value, dict):
            yield from paths(value, f'{prefix}{name}/')
        else:
            yield prefix + str(name), VDT['ordinary'](value)


def numbers(value):
    if isinstance(value, dict):
        return {name: numbers(item) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(map(numbers, value))
    return value.item() if hasattr(value, 'item') else value
