"""engine/dynamics/multirotor/plant.py: flights without a controller, on the VoloCity and on made-up aircraft.

Each case is one plant and what is done to it: set down or put into the air, steps under speed commands, wind, failed and
seized rotors, any state put in by hand, and every way of reading it. The reference runs with plain loops in place of BLAS
(plain_loops.py).
"""
import math
from pathlib import Path
import runpy

HELPERS = Path(__file__).resolve().parents[1]
PACKAGES = runpy.run_path(str(HELPERS / 'multirotor_packages.py'))
runpy.run_path(str(HELPERS / 'plain_loops.py'))['install']('engine.dynamics.multirotor.airframe', 'engine.dynamics.multirotor.plant')

LOOKS = 'state', 'telemetry', 'loads', 'flow', 'attitude', 'battery', 'flow_of'


def _speeds(rng, n):
    """Rotor speeds as shares of the hover speed."""
    kind = rng.random()
    if kind < .3:
        return [rng.choice((0., 1., 1.02, rng.uniform(.5, 1.3)))]*n
    if kind < .8:
        base, spread = rng.uniform(.6, 1.2), rng.choice((.01, .1, .5))
        return [base*rng.uniform(1-spread, 1+spread) for _ in range(n)]
    return [rng.choice((0., -.2, 1., 5., rng.uniform(0, 1.6))) for _ in range(n)]


def _state(rng, n):
    """Any position, motion and attitude; often close to the ground, now and then with an attitude that is not normalised."""
    q = [rng.gauss(0, 1) for _ in range(4)] if rng.random() < .3 else [1., *(rng.gauss(0, .1) for _ in range(3))]
    size = math.sqrt(sum(v*v for v in q)) if rng.random() < .9 else 1.
    down = rng.choice((-rng.uniform(0, 3), -rng.uniform(.9, 1.4), -100., rng.uniform(0, 1)))
    return [rng.uniform(-50, 50), rng.uniform(-50, 50), down, *(rng.choice((0., rng.gauss(0, 6))) for _ in range(3)), *(v/size for v in q),
            *(rng.choice((0., rng.gauss(0, .5))) for _ in range(3))], [abs(v) for v in _speeds(rng, n)]


def _start(rng, n):
    given = {}
    if rng.random() < .8:
        given['altitude_m'] = rng.choice((0., 0, -1., .001, .05, 50., rng.uniform(0, 3)))
    if rng.random() < .3:
        given.update(north_m=rng.uniform(-100, 100), east_m=rng.uniform(-100, 100))
    if rng.random() < .5:
        given['heading_deg'] = rng.choice((0, 90., rng.uniform(-400, 400)))
    if rng.random() < .5:
        given['velocity_ned_mps'] = tuple(rng.choice((0., rng.gauss(0, 8))) for _ in range(3))
    if rng.random() < .5:
        given['wind_ned_mps'] = tuple(rng.choice((0., rng.gauss(0, 6))) for _ in range(3))
    if rng.random() < .3:
        given['soc'] = rng.choice((1., .5, .001, 0., rng.random()))
    if rng.random() < .3:
        given['rho'] = rng.uniform(.8, 1.3)
    if rng.random() < .3:
        given['rotor_speed_radps'] = rng.choice((0., 1., _speeds(rng, n)))
    return given


def _deeds(rng, n, length):
    yield 'reset', _start(rng, n)
    for _ in range(length):
        kind = rng.random()
        if kind < .35:
            yield 'run', rng.choice((None, _speeds(rng, n), _speeds(rng, n))), rng.choice((1, 1, 2, 10, 25))
        elif kind < .4:
            yield 'step', rng.choice((('nothing',), ('empty',), ('array', _speeds(rng, n)), ('number', rng.random()), ('one', [1.])))
        elif kind < .48:
            yield 'fail', rng.sample(range(n), rng.randrange(0, min(n, 4)+1)), rng.random() < .5
        elif kind < .55:
            yield 'wind', tuple(rng.choice((0., rng.gauss(0, 7))) for _ in range(3))
        elif kind < .6:
            yield 'targets', _speeds(rng, n)
        elif kind < .75:
            yield 'place', _state(rng, n)
        elif kind < .8:
            yield 'reset', _start(rng, n)
        elif kind < .82:
            yield 'set', rng.choice(('rho', 'dt', 'time_s')), rng.uniform(.001, 1.2)
        else:
            yield 'look', rng.choice(LOOKS)
    for look in LOOKS:
        yield 'look', look


def cases(rng, count):
    looks = [('look', name) for name in LOOKS]
    whole = {'model_id': 'volocity'}
    yield whole, None, [*looks, ('run', None, 60), *looks]                                                   # at rest on the skids
    yield {}, None, [*looks, ('reset', {'altitude_m': 5e-324}), *looks]                                      # the VoloCity when nothing is said
    yield whole, None, [('reset', {'altitude_m': 50., 'heading_deg': 30.}), *looks, ('run', [1.]*18, 200), *looks]
    yield whole, None, [('reset', {'altitude_m': 50.}), ('run', [1.]*18, 5), ('fail', [3], False), *looks, ('run', [1.]*18, 100), *looks,
                        ('fail', [3, 7], True), *looks, ('run', [1.]*18, 20), *looks, ('fail', [7], False), ('run', [1.]*18, 10),
                        ('fail', [], False), ('run', [1.]*18, 20), *looks, ('fail', [5], None), *looks]
    yield whole, None, [('fail', wrong, seized) for wrong in ([18], [-1], [3, 40], [2.7], [True], ['x'], [None], [[1]], [10**12], [-10**30],
                                                              [18, 'x'], ['x', 18]) for seized in (False, True)]
    yield whole, None, [('wind', wrong) for wrong in ((1., 2.), (1., 2., 3., 4.), (math.nan, 0., 0.), (0., math.inf, 0.), (1, 2, 3))] + looks
    yield whole, None, [('step', ('array', [1.]*5)), ('step', ('number', math.nan)), *looks]
    yield whole, None, [deed for kind in (('number', .9), ('nothing',), ('empty',)) for deed in (('step', kind), *looks)]
    yield whole, None, [('reset', {'soc': .0004, 'altitude_m': 5.}), ('run', [1.]*18, 200), *looks]          # the battery runs out
    yield whole, None, [('look', 'loads'), ('wind', (9., 0., 0.)), ('look', 'loads'), ('look', 'state')]     # kept until the next step
    # Values that stand exactly at a limit: the skids just touching, air of 1e-9 m/s, axes as far from vertical as still counts.
    fresh = ('fail', [], False)                                                                              # the loads are worked out anew
    yield whole, None, [deed for down in (.5, 0., -.5) for deeper in (0., 1e-9, 5.) for deed in (('touch', down, deeper), fresh, *looks)]
    slow = [('place', ([0., 0., -100., *air, 1., 0., 0., 0., 0., 0., 0.], [1.]*18)) for least in (1e-9, 1e-9*(1+3e-16), 9e-10, 0.)
            for air in ((0., 0., least), (-least, 0., 0.), (0., -least, 0.))]
    yield whole, None, [deed for place in slow for deed in (place, fresh, ('look', 'state'), ('look', 'loads'))]
    # Nose straight up and down; attitudes that are no unit quaternions and would ask for the arc sine of more than one.
    yield whole, None, [deed for q in ((.5**.5, 0., .5**.5, 0.), (.5**.5, 0., -.5**.5, 0.), (1.2, 0., .9, 0.), (1.2, 0., -.9, .1), (0., 0., 0., 0.))
                        for deed in (('place', ([0., 0., -100., 2., -1., .5, *q, 0., 0., 0.], [1.]*18)), fresh, *looks)]
    # A new start leaves nothing of the flight before.
    flown = [('reset', {'altitude_m': 3., 'heading_deg': 70., 'wind_ned_mps': (3., -2., 1.), 'soc': .4, 'rho': 1.1}), ('fail', [0], True),
             ('fail', [0, 17], False), ('run', [1.1]*18, 5), ('look', 'loads')]
    yield whole, None, [*flown, ('reset', {}), *looks, ('run', None, 2), *looks, *flown,
                        ('reset', {'altitude_m': 2., 'rotor_speed_radps': 30.}), *looks]
    # A rotor that has seized stays as it is when it seizes once more, whatever turned it meanwhile.
    turned = ('place', ([0., 0., -100., 3., 0., 0., 1., 0., 0., 0., .1, 0., 0.], [1.]*18))
    yield whole, None, [('fail', [3], True), turned, ('fail', [3, 4], True), *looks, ('run', [1.]*18, 3), *looks, turned, ('fail', [4], False),
                        *looks, ('run', None, 3), *looks]
    yield {'model_id': 'volocity', 'mass_kg': 1000., 'dt': .005}, None, [('run', [1.05]*18, 100), *looks]
    yield {'model_id': 'volocity', 'mass_kg': 1200.}, None, looks
    yield {'model_id': 'hexacopter'}, None, looks
    yield {'model_id': 'volocity', 'dt': 0.}, None, [('run', [1.]*18, 2), *looks]
    broken, profile = PACKAGES['volocity']()
    for part, key in (('skids', 'stiffness_n_m'), ('skids', 'damping_n_s_m'), ('skids', 'friction'), ('skids', 'slip_regularisation_mps'),
                      ('battery', 'soc'), ('battery', 'capacity_ah')):
        yield {}, ({**broken, part: {name: value for name, value in broken[part].items() if name != key}}, profile), looks
    yield {}, (broken, {name: value for name, value in profile.items() if name != 'step_s'}), looks
    yield {}, ({**broken, 'skids': {**broken['skids'], 'stiffness_n_m': 0}}, profile), looks
    for cant_deg in (5.7e-7, 1e-8*180/math.pi, 5.73e-7):
        for toward in (0., 90., 180.):
            layout = [dict(rotor) for rotor in broken['rotors']['layout']]
            layout[2].update(cant_deg=cant_deg, cant_toward_deg=toward)
            leaning = {**broken, 'rotors': {**broken['rotors'], 'layout': layout}}
            yield {}, (leaning, profile), [('reset', {'altitude_m': 9.}), ('run', [1.]*18, 3), *looks]
    # The skid point that is furthest away touches first, the aircraft standing on it; air that comes exactly along a thrust axis.
    uneven = {**broken, 'skids': {**broken['skids'], 'contact_x_m': [-2.1, .4]}}
    yield {}, (uneven, profile), [deed for deeper in (-.01, .001, .02, .06) for deed in (('corner', deeper), ('fail', [], False), *looks)]
    layout = [dict(rotor, cant_deg=3.+index, cant_toward_deg=20.*index) for index, rotor in enumerate(broken['rotors']['layout'])]
    leaning = {**broken, 'rotors': {**broken['rotors'], 'layout': layout}}
    yield {}, (leaning, profile), [deed for rotor in range(6) for speed in (3., -7.7) for deed in (('along', rotor, speed), ('look', 'flow'))]
    lone = {**broken, 'mass': {**broken['mass'], 'breakdown': [{'name': 'one point', 'kg': 900., 'at_m': [0., 0., 1.]}]}}
    yield {}, (lone, profile), looks                                                                          # an inertia of zero
    while True:
        length = rng.choice((3, 6, 10))
        if rng.random() < .4:
            given = {'model_id': 'volocity'}
            if rng.random() < .3:
                given['mass_kg'] = rng.uniform(701, 1000)
            if rng.random() < .3:
                given['dt'] = rng.choice((.005, .02, .001))
            yield given, None, list(_deeds(rng, 18, length))
        else:
            package = PACKAGES['made_up'](rng)
            yield {}, package, list(_deeds(rng, len(package[0]['rotors']['layout']), length))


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
    if isinstance(value, dict):
        return {key: _numbers(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return type(value)(map(_numbers, value))
    if type(value).__name__ == 'FlightState':
        return {name: _numbers(getattr(value, name)) for name in (*type(value).__dataclass_fields__, 'altitude_m')}
    return value


def _look(plant, what):
    if what == 'state':
        return plant.state()
    if what == 'telemetry':
        import numpy as np
        shown = plant.telemetry()
        # A command given as one number stayed one number in the reference; now it is what every rotor holds.
        return {**shown, 'target_rpm': np.broadcast_to(shown['target_rpm'], (plant.n,))}
    if what == 'loads':
        return plant.loads()
    if what == 'flow':
        flow = plant.flow()
        # The runtime adds the squares up with sum(), which treats numpy's numbers and Python's floats differently.
        return *flow, sum(v*v for v in flow[1])
    if what == 'flow_of':
        return plant.flow(plant.x * 1.01)
    if what == 'attitude':
        return plant.attitude
    battery = plant.battery
    return [battery.soc, battery.energy_wh, battery.charge_ah, battery.current_a, battery.power_w, battery.voltage_v, battery.cell_v,
            battery.enabled, battery.ocv(), plant.bus_v]


def _do(plant, hover, name, given):
    import numpy as np
    if name == 'reset':
        given = dict(given[0])
        if isinstance(given.get('rotor_speed_radps'), list):
            given['rotor_speed_radps'] = np.array(given['rotor_speed_radps'])*hover
        plant.reset(**given)
    elif name == 'run':
        speeds, count = given
        command = None if speeds is None else {'rotor_speed_radps': [share*hover for share in speeds]}
        for _ in range(count):
            plant.step(command)
    elif name == 'step':
        kind, *value = given[0]
        if kind == 'nothing':
            plant.step()
        else:
            plant.step({'throttle': 1.} if kind == 'empty' else value[0]*hover if kind == 'number' else np.array(value[0])*hover)
    elif name == 'fail':
        rotors, seized = given
        plant.set_failed_rotors(rotors, **({} if seized is None else {'seized': seized}))
    elif name == 'wind':
        plant.set_wind(given[0])
    elif name == 'targets':
        plant.targets = np.array(given[0])*hover
    elif name == 'place':
        body, speeds = given[0]
        plant.x = np.array([*body, *(share*hover for share in speeds)])
    elif name == 'touch':  # level, the skids exactly on the ground or a little deeper
        down, deeper = given
        plant.x = np.array([0., 0., deeper-plant.airframe.contacts[0][2], .3, -.2, down, 1., 0., 0., 0., 0., 0., 0., *[.5*hover]*plant.n])
    elif name == 'corner':  # standing on the furthest skid point, that point so much below the ground
        contacts = np.array(plant.airframe.contacts)
        reach = np.sqrt((contacts*contacts).sum(axis=1))
        far = int(reach.argmax())
        toward = contacts[far]/reach[far]
        q = np.array([1.+toward[2], toward[1], -toward[0], 0.])
        plant.x = np.array([0., 0., given[0]-reach[far], .1, 0., .2, *q/np.sqrt((q*q).sum()), 0., 0., 0., *[hover]*plant.n])
    elif name == 'along':  # level and moving along the thrust axis of one rotor
        rotor, speed = given
        plant.x = np.array([0., 0., -50., *speed*np.array(plant.airframe.axes[rotor]), 1., 0., 0., 0., 0., 0., 0., *[hover]*plant.n])
    elif name == 'set':
        setattr(plant, *given)
    else:
        return _look(plant, given[0])
    return None


def run(case):
    import numpy as np
    from engine.dynamics.multirotor.airframe import build
    from engine.dynamics.multirotor.plant import MultirotorPlant
    from engine.dynamics.plant import Plant
    np.seterr(all='ignore')
    given, package, deeds = case
    try:
        if package:
            given = {**given, 'airframe': build(*package)}
        plant = MultirotorPlant(**given)
    except TypeError:
        return 'TypeError'
    except np.linalg.LinAlgError as error:  # a ValueError with a name of its own
        return 'ValueError', str(error)
    except Exception as error:
        return type(error).__name__, str(error)
    hover = plant.airframe.hover_speed()
    answer = [plant.engine, plant.dt, plant.n, plant.vertical, isinstance(plant, Plant), hover,
              plant.airframe is given.get('airframe', plant.airframe)]
    for name, *arguments in deeds:
        try:
            result = _numbers(_do(plant, hover, name, arguments))
        except TypeError:
            result = 'TypeError'
        except ValueError as error:
            # What numpy says of two arrays that do not fit is numpy's own text.
            result = 'ValueError', 'shapes' if name == 'step' else str(error)
        except Exception as error:
            result = type(error).__name__, str(error)
        answer.append((name, result, plant.time_s, bool(plant.on_ground), _numbers(plant.x), _numbers(plant.wind), plant.rho,
                       _numbers(plant.failed), _numbers(plant.seized), plant.battery.soc))
    return answer
