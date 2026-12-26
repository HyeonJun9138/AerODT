"""engine/dynamics/multirotor/runtime.py and engine/simulation/control/simple_flight/multirotor_controller.py.

The law of the attitude alone, the controller alone on any feedback, and short flights with everything a caller may do. Whole flights
are in multirotor_flights.py. The reference runs with plain loops in place of BLAS (plain_loops.py).
"""
import math
from pathlib import Path
import runpy

import numpy as np

COMPARE_INPUTS = False
HELPERS = Path(__file__).resolve().parents[1]
runpy.run_path(str(HELPERS / 'plain_loops.py'))['install'](
    'engine.dynamics.multirotor.airframe', 'engine.dynamics.multirotor.plant', 'engine.dynamics.multirotor.runtime',
    'engine.simulation.control.simple_flight.multirotor_controller', 'engine.simulation.control.simple_flight.wls_allocation')
ROTORS = 18
STILL = (0., 0., 0., 0.)
LIMITS = dict(max_airspeed_mps=(0., 5., 40.), max_climb_mps=(0., 1., 8.), max_sink_mps=(0., 1., 8.), max_tilt_deg=(2., 8., 60.),
              horizontal_accel_mps2=(.1, 1., 9.), climb_accel_mps2=(.1, 6.), sink_accel_mps2=(.1, 6.), yaw_rate_deg_s=(0., 5., 90.), heading_lead_rad=(0., .05, 1.5, -.1))
GAINS = dict(velocity_gain=(.2, 3.), vertical_gain=(.3, 4.), attitude_radps=(.5, 6.), yaw_radps=(.2, 4.), damping=(0., .4, 1.6))


def cases(rng, count):
    yield from refusals()
    yield from by_the_book()
    while True:
        kind = rng.random()
        if kind < .2:
            yield made_up_torque(rng)
        elif kind < .7:
            yield made_up_samples(rng)
        else:
            yield made_up_flight(rng)


def run(case):
    kind, *arguments = case
    return python_numbers({'torque': torque, 'control': control, 'flight': flight}[kind](*arguments))


def python_numbers(value):
    """The answer without numpy's numbers: a reading of the inertial sensor had some, now every number is Python's."""
    if isinstance(value, dict):
        return {name: python_numbers(item) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(map(python_numbers, value))
    return value.item() if isinstance(value, np.generic) else value


# ---- the attitude law ------------------------------------------------------------------------------------------------------

def torque(inertia, *asked):
    from engine.simulation.control.simple_flight.multirotor_controller import AttitudeLaw
    law = AttitudeLaw(inertia)
    return law.inertia, [law.torque(*one) for one in asked]


def made_up_torque(rng):
    inertia = [rng.choice((0., rng.gauss(0, 200))) for _ in range(9)]
    for i in (0, 4, 8):
        inertia[i] = rng.uniform(500, 9000)
    three = lambda size: tuple(rng.choice((0., rng.gauss(0, size), rng.gauss(0, size))) for _ in range(3))
    return 'torque', tuple(inertia), *((three(rng.choice((.2, 4.))), three(.3), three(.5), (rng.uniform(.3, 5), rng.uniform(.3, 3), rng.uniform(0, 1.5))) for _ in range(20))


# ---- the controller --------------------------------------------------------------------------------------------------------

class SoftLaw:
    """A law of the caller's own."""
    def __init__(self, inertia):
        self.inertia = inertia

    def torque(self, errors, rate_goal, rates, gains):
        return [self.inertia[4*i]*(gains[0]*errors[i] + gains[2]*(rate_goal[i] - rates[i])) for i in range(3)]


def control(mass, law, heading, samples):
    from engine.dynamics.multirotor.airframe import load
    from engine.simulation.control.simple_flight.multirotor_controller import MultirotorController
    airframe = load('volocity', mass_kg=mass)
    law = SoftLaw(tuple(airframe.inertia.ravel().tolist())) if law else None
    controller = MultirotorController(airframe, law, heading)
    told = [controller.heading, dict(controller.gains), dict(controller.limits), controller.diagnostics]
    for what, *arguments in samples:
        if what == 'fail':
            controller.set_failed_rotors(np.isin(np.arange(ROTORS), arguments[0]))
        elif what == 'fail_as_given':
            try:
                controller.set_failed_rotors(*arguments)
            except (ValueError, IndexError) as problem:
                told.append(type(problem).__name__)
        elif what == 'heading':
            controller.reset_heading(*arguments)
        elif what == 'limits':
            controller.limits.update(arguments[0])
        elif what == 'gains':
            controller.gains.update(arguments[0])
        else:
            feedback, command, dt = arguments
            feedback = {name: np.array(value) if name.startswith('rotor') else value for name, value in feedback.items()}
            told.append((controller.update(feedback, command, dt), controller.diagnostics))
        told.append((controller.heading, controller.failed.copy(), controller.targets.copy(), controller.speeds.copy()))
    return told


def made_up_samples(rng):
    hover = 45.
    attitude = [rng.gauss(0, .1), rng.gauss(0, .1), rng.uniform(-3.2, 3.2)]
    velocity = [rng.gauss(0, 6), rng.gauss(0, 6), rng.gauss(0, 1)]
    wind = [rng.choice((0., rng.gauss(0, 5))) for _ in range(3)]
    samples = [('limits', {'max_tilt_deg': rng.choice((1., 4., 9.)), 'horizontal_accel_mps2': rng.choice((2.5, 9.))})] if rng.random() < .5 else []
    if rng.random() < .2:  # far from level
        attitude[:2] = rng.uniform(-1.4, 1.4), rng.uniform(-1.4, 1.4)
    rush = rng.choice((2, 2, 2, 25))  # of the air through the rotors: some have no thrust left
    speeds = [hover*rng.uniform(.7, 1.2) for _ in range(ROTORS)]
    for _ in range(rng.randrange(1, 14)):
        kind = rng.random()
        if kind < .12:
            samples.append(('fail', rng.sample(range(ROTORS), rng.choice((0, 1, 1, 2, 3, ROTORS)))))
        elif kind < .15:
            samples.append(('heading', rng.uniform(-4, 4)))
        elif kind < .22:
            name = rng.choice(list(LIMITS))
            samples.append(('limits', {name: rng.choice(LIMITS[name])}))
        elif kind < .29:
            name = rng.choice(list(GAINS))
            samples.append(('gains', {name: rng.choice(GAINS[name])}))
        attitude = [value + rng.gauss(0, .04) for value in attitude]
        velocity = [value + rng.gauss(0, .3) for value in velocity]
        feedback = dict(angles=tuple(attitude), rates=tuple(rng.gauss(0, .1) for _ in range(3)), velocity_ned=tuple(velocity), wind_ned=tuple(wind),
                        rho=rng.choice((1.225, rng.uniform(.8, 1.3))), rotor_axial_mps=[rng.gauss(0, rush) for _ in range(ROTORS)],
                        rotor_edge_mps=[abs(rng.gauss(0, 8)) for _ in range(ROTORS)], rotor_speed_radps=speeds, bus_v=rng.choice((400., rng.uniform(250, 420))))
        if rng.random() < .1:
            del feedback['rotor_speed_radps']
        speed = rng.choice((0., 5., 40.))
        command = (rng.uniform(-speed, speed), rng.uniform(-speed, speed), rng.choice((0., rng.uniform(-6, 6))), rng.choice((0., rng.uniform(-40, 40))))
        samples.append(('sample', feedback, command, rng.choice((.02, .02, .02, .1, 0.))))
    return 'control', rng.choice((None, rng.uniform(720, 1000))), rng.random() < .2, rng.uniform(-4, 4), samples


# ---- flights ---------------------------------------------------------------------------------------------------------------

def flight(settings, steps):
    from engine.dynamics.multirotor.runtime import MultirotorRuntime
    settings = dict(settings)
    if 'law' in settings:
        settings['law_factory'] = made_law(settings.pop('law'))
    told = []
    with MultirotorRuntime(**settings) as runtime:
        told += [runtime.model_info(), look(runtime), runtime.observe()]
        for what, *arguments in steps:
            try:
                told.append(take(runtime, what, *arguments))
            except (ValueError, RuntimeError, OverflowError) as problem:
                told.append((type(problem).__name__, str(problem)))
        told.append(look(runtime))
    assert runtime.plant is None
    for name, arguments in (('observe', ()), ('step', (*STILL, .1)), ('model_info', ()), ('set_cruise', (False,)), ('set_wind', ((0., 0., 0.),)),
                            ('set_failed_rotors', ((),)), ('step_camera_imu', (STILL, .1)), ('change_wind', ((0., 0., 0.), 'steady'))):
        try:
            getattr(runtime, name)(*arguments)
        except RuntimeError as problem:
            told.append(str(problem))
    return told


def made_law(name):
    if name == 'soft':
        return SoftLaw
    from communication.python.vdt_control import VdtSimpleFlight
    return VdtSimpleFlight


def take(runtime, what, *arguments):
    if what == 'steps':
        times, *arguments = arguments
        told = [runtime.step(*arguments) for _ in range(times)]
        return told[::5] + told[-1:]
    if what == 'limit':
        runtime.controller.limits.update(arguments[0])
    elif what == 'gain':
        runtime.controller.gains.update(arguments[0])
    elif what == 'plant':
        for name, value in arguments[0].items():
            setattr(runtime.plant, name, value)
    elif what == 'place':
        x = np.array(runtime.plant.x)
        x[2:6] = arguments
        runtime.plant.x = x
    elif what == 'lean':  # leaning this far for one look only
        kept = np.array(runtime.plant.x)
        x = kept.copy()
        x[6:10] = math.cos(arguments[0]/2), math.sin(arguments[0]/2), 0., 0.
        runtime.plant.x = x
        seen = runtime.observe()
        runtime.plant.x = kept
        return seen
    elif what == 'soc':
        runtime.plant.battery.reset(*arguments)
    else:
        answer = getattr(runtime, what)(*arguments[:-1], **arguments[-1]) if arguments and isinstance(arguments[-1], dict) else getattr(runtime, what)(*arguments)
        return answer, look(runtime)
    return runtime.observe()


def look(runtime):
    return (runtime.live_wind, runtime.wind_ned_mps, runtime.wind_profile, runtime.tick, runtime.datum, runtime.model_id, runtime.airframe.mass,
            runtime.plant.wind, runtime.controller.heading, runtime.controller.failed.copy())


def refusals():
    for settings in ({'home': (1., 2.)}, {'wind_ned_mps': (1., 2., 3., 4.)}, {'home': (1., math.nan, 2.)}, {'wind_ned_mps': (0., 0., math.inf)}, {'heading_deg': math.nan},
                     {'altitude_m': -1.}, {'altitude_m': math.inf}, {'wind_profile': 'turbulence'}, {'wind_profile': 'x', 'altitude_m': -1.}, {'model_id': 'nothing'}):
        yield 'flight', settings, []
    yield 'control', None, False, 0., [('fail_as_given', given) for given in ([3, 17], (), [-1, 0], (5,), [18], [-19], [True], [True, False], [True]*ROTORS, [False]*ROTORS, [])]
    for inertia in ((), (1.,)*8, (1.,)*10):
        yield 'torque', inertia
    yield 'flight', {'altitude_m': 20.}, [
        ('step', 0., 0., 1., 0., 31.), ('step', math.nan, 0., 0., 0., .1), ('step', 0., 0., math.inf, 0., .1), ('step', 0., 0., 0., 721., .1), ('step', 0., 0., 0., -720.1, .1),
        ('step', 90., 60., 0., 0., .1), ('step', 0., 0., 0., 0., -.1), ('step', 0., 0., 0., 0., math.nan), ('step', '1', 0., 0., 0., .1), ('step', None, 0., 0., 0., .1),
        ('step', 1, True, 0, -5, .1), ('step', 60., 80., 0., 720., 0), ('step', 0., 0., 0., 0., 30.), ('step_camera_imu', (0., 0., 101., 0.), .1), ('set_cruise', 1), ('set_cruise', None),
        ('set_cruise', True), ('set_cruise', False), ('set_failed_rotors', [18]), ('set_failed_rotors', [-1]), ('set_failed_rotors', [3, 40, 'x']), ('set_failed_rotors', [2., True]),
        ('set_wind', (1., 2.)), ('set_wind', (1., math.nan, 0.)), ('change_wind', (0., 0., 0.), 'storm'), ('change_wind', (1., math.nan, 0.), 'gust'), ('observe',)]


def by_the_book():
    up = ('steps', 60, 0., 0., 3., 0., .2)
    yield 'flight', {}, [('step', *STILL, .1), up, ('steps', 20, *STILL, .2), ('steps', 20, 18., 6., 0., 0., .2), ('steps', 20, 0., 0., 0., 12., .2), ('steps', 60, *STILL, .2),
                         ('steps', 200, 0., 0., -2., 0., .2), ('steps', 10, *STILL, .2), ('steps', 4, 0., 0., 1., 0., .2), ('steps', 20, 0., 0., -.5, 0., .2)]
    yield 'flight', {'altitude_m': 50., 'wind_ned_mps': (6., -4., 0.), 'wind_profile': 'veer', 'heading_deg': 211.}, [
        ('steps', 40, *STILL, .2), ('set_failed_rotors', [3], {'seized': True}), ('steps', 20, *STILL, .2), ('set_failed_rotors', []), ('step', *STILL, .06), ('set_failed_rotors', [1, 2]),
        ('step', *STILL, .04), ('step_camera_imu', (3., 0., 0., 5.), .25), ('set_wind', (0., 9., 1.)), ('steps', 30, 10., 0., 1., 0., .2), ('change_wind', (2., 0., 0.), 'steady'), ('steps', 10, *STILL, .2)]
    for law in ('soft', 'SimpleFlight'):
        yield 'flight', {'altitude_m': 30., 'law': law, 'mass_kg': 1000.}, [('steps', 25, 8., -5., 1., 10., .2), ('steps', 25, *STILL, .2)]
    # Drifting with the wind the aircraft has no acceleration: the point to hold is caught at a speed that is otherwise too high.
    for speed in (.9, 1.3, 1.7):
        yield 'flight', {'altitude_m': 30., 'wind_ned_mps': (speed, .4*speed, 0.)}, [('place', -30., speed, .4*speed, 0.), ('steps', 12, *STILL, .1)]
    # A held height, and the aircraft far above and below it. The range finder on the way.
    yield 'flight', {'altitude_m': 25., 'mass_kg': 720.}, [('steps', 5, *STILL, .2), ('place', -32., 0., 0., 0.), ('steps', 4, *STILL, .1), ('place', -20., 0., 0., 0.), ('steps', 4, *STILL, .1), ('step', 0., 0., 0., 0., 1.),
                                                            *(('lean', angle) for angle in (.5, .9, 1.2, 1.3, 1.35, 1.38, 1.5, 3.)), ('place', -40.9, 0., 0., 0.), ('observe',), ('lean', .1), ('lean', .3)]
    for altitude in (.3, .8):
        yield 'flight', {'altitude_m': altitude, 'wind_ned_mps': (2., 0., 0.)}, [('steps', 10, *STILL, .1), ('steps', 20, 0., 0., -.5, 0., .1), ('steps', 5, 0., 0., .00005, 0., .1), ('steps', 5, .00005, 0., .00011, 0., .1)]
    # Fractions of a step wait for the next call.
    yield 'flight', {'altitude_m': 5.}, [*(('step', 0., 0., .5, 0., seconds) for seconds in (.004, .004, .004, .0159, .0001, 1e-10, .0333, .0333, .0334, 0., 2.)), ('step_camera_imu', STILL, .013)]
    yield 'flight', {'dt': .03, 'altitude_m': 5.}, [('step', 1., 0., 0., 0., 1.)]
    yield 'flight', {'dt': .004, 'altitude_m': 5., 'home': (-33.9, 151.2, 45.)}, [('steps', 20, 5., 0., 0., 0., .21)]


def made_up_flight(rng):
    blow = lambda: tuple(rng.gauss(0, 5) for _ in range(3))
    settings = dict(heading_deg=rng.uniform(-400, 400), wind_ned_mps=blow(), wind_profile=rng.choice(('steady', 'gust', 'veer')),
                    altitude_m=rng.choice((0., 0., 50., rng.uniform(.01, 3), rng.uniform(5, 60))), home=(rng.uniform(-70, 70), rng.uniform(-180, 180), rng.uniform(-10, 900)))
    if rng.random() < .3:
        settings['mass_kg'] = rng.uniform(720, 1000)
    if rng.random() < .2:
        settings['law'] = rng.choice(('soft', 'SimpleFlight'))
    if rng.random() < .1:
        settings['dt'] = rng.choice((.005, .02, .0125))
    steps = []
    for _ in range(rng.randrange(3, 14)):
        speed = rng.choice((0., 0., 3., 20.))
        command = (rng.uniform(-speed, speed), rng.uniform(-speed, speed), rng.choice((0., 0., rng.uniform(-2, 3))), rng.choice((0., rng.uniform(-30, 30))))
        kind = rng.random()
        if kind < .12:
            name = rng.choice(list(LIMITS))
            steps.append(('limit', {name: rng.choice(LIMITS[name])}))
        elif kind < .2:
            name = rng.choice(list(GAINS))
            steps.append(('gain', {name: rng.choice(GAINS[name])}))
        elif kind < .32:
            steps.append(('set_failed_rotors', rng.sample(range(ROTORS), rng.choice((0, 1, 1, 2))), {'seized': rng.random() < .4}))
        elif kind < .4:
            steps.append(rng.choice((('set_wind', blow()), ('change_wind', blow(), rng.choice(('steady', 'gust', 'veer'))))))
        elif kind < .48:
            steps.append(('step_camera_imu', command, rng.uniform(0, .3)))
        elif kind < .56:  # near the ground, over the reach of the range finder, sinking fast
            steps.append(('place', -rng.choice((1.3, 2., 41., 400.)), *(rng.choice((0., rng.gauss(0, 2))) for _ in range(3))))
        elif kind < .6:
            steps.append(rng.choice((('soc', rng.choice((0., .02, .4, 1.))), ('plant', {'rho': rng.uniform(.8, 1.3)}))))
        steps.append(('steps', rng.randrange(1, 40), *command, rng.choice((.02, .04, .1, .2, rng.uniform(0, .2)))))
    return 'flight', settings, steps
