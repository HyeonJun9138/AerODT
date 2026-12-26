"""engine/dynamics/vdt/definition.py and drive.py: an aircraft of the VDT delivery as the control law reads it, and the drives
between the law and the plant. The databases are the delivered ones, many with other parameters."""
import functools
from pathlib import Path
import runpy
import shutil
from types import SimpleNamespace

COMMAS = True

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
COMPARE_INPUTS = False
IDENTIFIERS = {'kp2a_v04': 'kp2a_v05', 'kp2c_v21': 'kp2b_v23'}
KINDS = {'kp2a_v05': 'PMSM', 'kp2b_v23': 'BLDC'}
SURFACES = ('ail', 'lrv', 'rrv')
AXES = tuple(axis + tail for axis in ('CL', 'CD', 'CS', 'Cl', 'Cm', 'Cn') for tail in ('', '_ail', '_lrv', '_rrv'))
# What a file may say of a drive. None: the row is not there.
RATINGS = {
    'motor': (('kv', .6, 1.6), ('kt', .6, 1.6), ('resistance', .5, 3.), ('current_peak', .2, 1.5), ('fric_coeff', 0., 4.), ('rpm_max', .4, 1.3),
              ('voltage_max', .5, 1.4), ('gear_efficiency', .8, 1.05), ('current_idle', 0., 3.)),
    'inverter': (('current_max', .2, 1.5), ('voltage_nominal', .5, 1.4), ('resistance', 0., 4.)),
    'propeller': (('gear_ratio', .7, 1.4), ('diameter', .8, 1.2), ('max_rpm', .5, 1.3), ('min_pitch', 1., 1.), ('max_pitch', .5, 1.1),
                  ('num_blades', 1., 1.), ('ixx', .5, 2.)),
    'battery': (('cutoffvoltage', .9, 1.1), ('resistance', 0., 3.), ('crate_max', .1, 1.5), ('capacity', .5, 1.5)),
}


def changes(rng, name):
    """New values of the database by file, as factors of what is there."""
    made = {}
    for part, ratings in RATINGS.items():
        for rating, low, high in ratings:
            if rng.random() < .2:
                made.setdefault(part, {})[rating] = rng.choice((None, 'nan', '0', rng.uniform(low, high), rng.uniform(low, high)))
    if rng.random() < .3:
        made['weight'] = {row: rng.uniform(.5, 2.) for row in rng.sample(('ixx', 'iyy', 'izz', 'ixz'), 2)} | {'ixy': rng.uniform(-9, 9), 'iyz': rng.uniform(-9, 9)}
    if rng.random() < .3:
        made['stops'] = {rng.choice(SURFACES): (rng.uniform(-40, -2), rng.uniform(2, 40), rng.choice(('deg', 'deg', 'deg', 'rad'))) for _ in range(2)}
    if rng.random() < .1:
        made['stops'] = {rng.choice(SURFACES): (rng.uniform(-9, 3), rng.uniform(-3, 9), 'deg')}
    if rng.random() < .2:
        made['gear'] = [(rng.uniform(-.05, .05), rng.uniform(.05, .8)) for _ in range(4)]
    if rng.random() < .3:
        made['points'] = {rng.choice(('cg', 'aerorp')): tuple(rng.uniform(-.3, .3) for _ in range(3))}
    if any(isinstance(made.get(part, {}).get(rating, 1.), (str, type(None))) for part, rating in (('motor', 'kv'), ('motor', 'kt'), ('propeller', 'diameter'), ('propeller', 'num_blades'))):
        made.pop('stops', None)  # one fault at a time: the C++ plant refuses such a drive before anybody looks at the surfaces
    return made


def folder(name, made):
    """The path of a copy of the database with these changes."""
    source = VDT['DELIVERED'] / name
    if not made:
        return source
    target = VDT['workplace']() / 'aircraft' / name
    shutil.rmtree(target, ignore_errors=True)
    shutil.copytree(source, target)
    kind = KINDS[name]
    for part in RATINGS:
        if part in made:
            place = target / VDT['place'](kind, part)
            content = place.read_bytes()
            rows = {row.split(',')[0]: row.split(',')[1] for row in content.decode('utf-8-sig').splitlines() if ',' in row}
            values = {}
            for rating, value in made[part].items():
                if isinstance(value, float):
                    try:
                        value = repr(float(rows.get(rating, 1.) or 1.) * value)
                    except ValueError:
                        continue
                values[rating] = value
            place.write_bytes(VDT['changed'](content, values))
    if 'weight' in made:
        place = target / '2_weight.csv'
        rows = {row.split(',')[0]: row.split(',')[1] for row in place.read_text(encoding='utf-8-sig').splitlines()[1:] if ',' in row}
        place.write_bytes(VDT['changed'](place.read_bytes(), {row: repr(value if row in ('ixy', 'iyz') else float(rows[row]) * value) for row, value in made['weight'].items()}))
    if 'stops' in made:
        place = target / '7_actuator.csv'
        lines = place.read_text(encoding='utf-8-sig').splitlines()
        for i, line in enumerate(lines):
            cells = line.split(',')
            if len(cells) > 4 and cells[1] in made['stops']:
                low, high, unit = made['stops'][cells[1]]
                lines[i] = ','.join((cells[0], cells[1], repr(low), repr(high), unit, *cells[5:]))
        place.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    if 'gear' in made:
        place = target / '6_landing_gear.csv'
        lines = place.read_text(encoding='utf-8-sig').splitlines()
        for i, (height, friction) in enumerate(made['gear'], 1):
            cells = lines[i].split(',')
            lines[i] = ','.join((*cells[:5], repr(height), repr(friction), *cells[7:]))
        place.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    if 'damping' in made:
        place = target / '6_landing_gear.csv'
        lines = place.read_text(encoding='utf-8-sig').splitlines()
        for i, factors in enumerate(made['damping'], 1):
            cells = lines[i].split(',')
            lines[i] = ','.join((*cells[:10], *(repr(float(cell) * factor) for cell, factor in zip(cells[10:12], factors)), *cells[12:]))
        place.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    if 'points' in made:
        place = target / '1_geometry.csv'
        lines = place.read_text(encoding='utf-8-sig').splitlines()
        for i, line in enumerate(lines):
            cells = line.split(',')
            if cells[0] in made['points']:
                lines[i] = ','.join((cells[0], *(repr(float(cell) + shift) for cell, shift in zip(cells[1:4], made['points'][cells[0]])), *cells[4:]))
        place.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    return target


def cases(rng, count):
    for identifier in IDENTIFIERS:
        yield 'names', identifier
        yield 'definition', identifier, {}, True, [(0., 0.)], (20., 1., 2.)
        yield 'schedule', IDENTIFIERS[identifier], {}, 0., 20., 860. if identifier == 'kp2a_v04' else 24., [-1., 0., .5, 33.3, 89.7, 90., 200.]
        air, points = (-17., 3., -9.), [(-12., 7.), (25., -4.)]
        for stop in ((-7., 9., 'deg'), (-9., 7., 'deg'), (-9., 7., 'rad'), (0., 7., 'deg'), (-7., 0., 'deg'), (.5, 7., 'deg'), (-7., -.5, 'deg'), (-90., 90., 'deg')):
            for surface in SURFACES:
                yield 'definition', identifier, {'stops': {surface: stop}}, False, points, air
        for value in (None, '0', 1.3):
            for rating in ('num_blades', 'ixx', 'gear_ratio', 'min_pitch', 'max_pitch'):
                yield 'definition', identifier, {'propeller': {rating: value}, 'motor': {'rpm_max': None}}, False, points, air
            yield 'definition', identifier, {'propeller': {'gear_ratio': 1.2}, 'motor': {'rpm_max': value}}, False, points, air
        yield 'definition', identifier, {'gear': [(0., .1), (.03, .4), (-.02, .05), (.01, .2)], 'points': {'cg': (.05, .02, -.04), 'aerorp': (.1, -.03, .07)}}, False, points, air
    yield 'names', 'kp2b_v04'
    yield from drives_in_order()
    while True:
        identifier = rng.choice(tuple(IDENTIFIERS))
        name = IDENTIFIERS[identifier]
        made = changes(rng, name) if rng.random() < .7 else {}
        kind = rng.random()
        if kind < .3:
            points = [(rng.uniform(-40, 40), rng.choice((0., rng.uniform(-30, 30)))) for _ in range(6)]
            yield 'definition', identifier, made, rng.random() < .3, points, rng.choice(((0., 0., 0.), tuple(rng.uniform(-60, 60) for _ in range(3))))
        elif kind < .36:
            low = rng.choice((0., 5., 12.))
            yield 'schedule', name, made, low, low + rng.choice((-1., 0., 1.3, 20.)), bus(rng, name), [rng.uniform(-5, 110) for _ in range(20)]
        else:
            yield 'drive', name, made, rng.randrange(4), [action(rng, name) for _ in range(30)]


def drives_in_order():
    """What a drive does over many control steps, and with every rating missing."""
    for name, nominal, weight, top in (('kp2a_v05', 860., 5400., 25.), ('kp2b_v23', 25., 29., 110.)):
        for low, high in ((0., 20.), (5., 4.), (5., 5.), (0., 6.3), (3., 9.74), (10., 11.76)):
            for bus_v in (nominal, .7*nominal):
                yield 'schedule', name, {}, low, high, bus_v, [-1., 0., .3, *(1.75*i for i in range(60)), 88.9, 89., 89.5, 90., 91.]
        point, supply = (0., 6., 1.2), (nominal, 1.)
        plan = [('hold', point, supply, thrust, share, dt, True) for thrust, share, dt in (
            (weight, .97, .01), (0., 1., .01), (weight, 1.02, .01), (-1., 1., .01), (weight, .9, .01), (weight, 1.6, .0025), (weight, 0., .0025), (weight*.3, 1.0005, .005), (weight*.05, .5, .01), (weight*.6, 1.5, .01), (weight*.6, .99, .01))]
        plan += [('hold', point, (nominal, .5), weight, .8, .01, True), ('hold', point, (nominal, 0.), weight, .8, .01, True), ('hold', point, (1e-6, 1.), weight, .8, .01, True),
                 ('hold', (30., 14., 1.1), supply, .2*weight, .99, .01, True), ('hold', (90., 0., 1.225), supply, .01, .99, .01, True), ('reset', point, supply, 0., 0., .01, True)]
        plan += [('steady', (0., 9., 1.2), (volts, throttle), weight*share, speed, .01, True) for volts in (nominal, 1e-6, 1.0005e-6, .4) for throttle in (1., .4, 0.)
                 for share, speed in ((1., top), (.0003, .3), (1e-7, 0.), (3., 2.*top))]
        yield 'drive', name, {}, 0, plan
        for part in ('motor', 'inverter', 'propeller'):
            for rating, *_ in RATINGS[part]:
                for value in (None, '0'):
                    yield 'drive', name, {part: {rating: value}}, 1, plan[:4] + plan[-9:]
        for value in (None, '0', 'nan'):
            yield 'drive', name, {'motor': {'rpm_max': value, 'voltage_max': value}, 'propeller': {'max_rpm': value}, 'inverter': {'voltage_nominal': value}}, 2, plan[:4] + plan[-9:]
            yield 'drive', name, {'motor': {'current_peak': value}, 'inverter': {'current_max': value}}, 3, plan[:4] + plan[-9:]


def bus(rng, name):
    return rng.uniform(.6, 1.1) * (860. if name == 'kp2a_v05' else 25.)


def action(rng, name):
    """A moment of a rotor. Often the same one twice, as in flight."""
    large = name == 'kp2a_v05'
    point = rng.choice((0., rng.uniform(0, 90 if large else 40))), rng.choice((0., rng.uniform(0, 22))), rng.uniform(.9, 1.3)
    supply = rng.choice((0., 1e-7, bus(rng, name), bus(rng, name), bus(rng, name))), rng.choice((1., 1., rng.uniform(0, 1), 0.))
    return (rng.choice(('steady', 'flight', 'flight', 'flight', 'reset')), point, supply, rng.choice((-1., 0., rng.uniform(0, 1.6))) * (5500. if large else 30.),
            rng.choice((0., rng.uniform(0, 30 if large else 160))), rng.choice((.01, .005, .0025)), rng.random() < .8)


# ---- both sides

@functools.lru_cache(maxsize=1)
def drives():
    return VDT['native']('vdt_rotor_drive')


def drive_of(name, path, rotor):
    plant_of(name, path, False)  # which refuses a file that no plant can be made of
    if drives():
        return drives().RotorDrive(str(path), rotor)
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.dynamics.vdt.drive import RotorDrive
    from engine.dynamics.vdt.loader import vendor
    fdm = vendor().FDM6DOF(dt=.01)
    fdm.aircraft.load_database(str(path), aircraft_id=name)
    drive = RotorDrive(list(fdm.aircraft.rotors.values())[rotor]['eps'])
    if not (drive.kv and drive.kt and drive.diameter and drive.resistance + getattr(drive, 'esc_resistance', 0.)):
        raise ValueError('nothing to divide by')  # the C++ refuses this drive at once, the reference in some of its calculations
    drive.prepare(VdtSimpleFlight((1., 0., 0., 0., 1., 0., 0., 0., 1.)))
    return drive


def plain(value):
    if isinstance(value, dict):
        return {name: plain(item) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(map(plain, value))
    return value.item() if hasattr(value, 'item') else value


def run(case):
    kind, *arguments = case
    return plain({'names': names, 'definition': definition, 'schedule': schedule, 'drive': drive}[kind](*arguments))


def refusal(error):
    """AerODT's own words count. What else is wrong with a file, the delivery meets in another order, as whatever it runs into."""
    return str(error) if str(error).startswith('VDT ') and not any(word in str(error) for word in ('kv, kt', '깃 수')) else 'refused'


def names(identifier):
    from engine.dynamics.vdt.definition import vdt_aircraft
    return vdt_aircraft(identifier)


def plant_of(name, path, rotor_centre):
    """What a definition reads of a plant."""
    cg = 'rotor_centre' if rotor_centre else 'database'
    if drives():
        from engine.dynamics.vdt.native_plant import NativeVdtPlant as Plant
    else:
        from engine.dynamics.vdt.plant import VdtPlant as Plant
    return Plant(name, database=path, cg=cg)


def definition(identifier, made, rotor_centre, points, air):
    from engine.dynamics.vdt import definition as delivered
    name = IDENTIFIERS[identifier]
    path = folder(name, made)
    try:
        plant = plant_of(name, path, rotor_centre)
        sides = [delivered.VdtDefinition(identifier, plant)]
        if drives():  # also from the folder, as with the delivery itself
            sides.append(delivered.VdtDefinition(identifier, SimpleNamespace(engine='vdt_python', database=path, aircraft_id=name, cg=plant.cg)))
    except (ValueError, ZeroDivisionError, KeyError) as error:
        return refusal(error)
    answers = [seen(aircraft, points, air) for aircraft in sides]
    return answers[0] if all(repr(answer) == repr(answers[0]) for answer in answers) else answers


def seen(m, points, air):
    slopes = m.surface_slopes()
    return ([getattr(m, name) for name in ('identifier', 'aircraft', 'profile', 'incidence_blend_deg', 'mass', 'area', 'span', 'chord', 'aero_arm', 'arms', 'senses',
                                           'clearance', 'gear_friction', 'surface_limits_deg', 'blades', 'diameter', 'gear', 'prop_inertia', 'blade_min', 'blade_max',
                                           'hover_rps', 'motor_rpm_limit')],
            [(m.ct(abs(j)/20, abs(pitch)), m.cp(abs(j)/20, abs(pitch))) for j, pitch in points], m.ct(.3), m.cp(.3),
            {name: [m.tables[name](*point) for point in points] + [m.tables[name](3.)] if name in m.tables else None for name in AXES},
            [list(row) for row in slopes], [list(row) for row in m.body_surface_slopes(air, slopes)], m.estimated_pitch_shift())


def schedule(name, made, low, high, bus_v, speeds):
    try:
        return scheduled(name, made, low, high, bus_v, speeds)
    except (ValueError, ZeroDivisionError, KeyError) as error:
        return refusal(error)


def scheduled(name, made, low, high, bus_v, speeds):
    if drives():
        from foundation.native import load
        table = load('vdt_rotor_drive').PitchSchedule(drive_of(name, folder(name, made), 0), low, high, bus_v)
    else:
        from engine.dynamics.vdt.drive import PitchSchedule
        table = PitchSchedule(drive_of(name, folder(name, made), 0), low, high, bus_v)
    return [table.at(speed) for speed in speeds]


def drive(name, made, rotor, actions):
    try:
        rotor = drive_of(name, folder(name, made), rotor)
    except (ValueError, ZeroDivisionError, KeyError) as error:
        return refusal(error)
    answers = [(rotor.target_rps, rotor.target_thrust, rotor.throttle, rotor.limited)]
    for kind, point, (bus_v, throttle), thrust, speed, dt, same in actions:
        try:
            if kind == 'reset':
                rotor.reset()
                continue
            if kind == 'hold':  # one demand after the other, the measured speed a share of the target
                for _ in range(40):
                    rotor.demand(thrust, *point, bus_v, throttle)
                    answers.append((rotor.advance(rotor.target_rps*speed, *point, bus_v, throttle, dt), rotor.throttle, rotor.limited))
                continue
            if kind == 'steady':
                answers.append((rotor.thrust(speed, *point), rotor.load_torque(speed, *point), rotor.current_for(speed, *point), rotor.supply(bus_v),
                                rotor.feedforward(speed, *point, bus_v), rotor.max_speed(*point, bus_v, throttle),
                                rotor.speed_for(thrust, *point, speed*1.4)))
                continue
            answers.append(rotor.capacity(*point, bus_v, throttle))
            rotor.demand(thrust, *(point if same else (point[0] + .5, *point[1:])), bus_v, throttle)
            answers.append((rotor.target_rps, rotor.target_thrust))
            for _ in range(3):
                answers.append((rotor.advance(speed, *point, bus_v, throttle, dt), rotor.throttle, rotor.limited))
        except ZeroDivisionError:
            answers.append('nothing to divide by')
    return answers
