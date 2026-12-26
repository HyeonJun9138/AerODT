"""engine/dynamics/multirotor/rotor.py: thrust, torque and power of the rotors, and their motors."""
import math

VOLOCITY = dict(diameter_m=2.3, solidity=.1, lift_slope_per_rad=5.73, pitch_75_rad=math.radians(11.26), profile_drag=.015,
                induced_factor=1.25, descent_limit_mps=3.)
MOTOR = dict(rotor_inertia_kgm2=.9, time_constant_s=.12, torque_constant_nm_per_a=2.18, resistance_ohm=.436,
             peak_torque_nm=104., modulation=.95, drag_nm_per_radps=.0098, controller_efficiency=.975)


def _rotor(rng):
    if rng.random() < .4:
        return VOLOCITY
    return dict(diameter_m=rng.choice((2, rng.uniform(.2, 4))), solidity=rng.uniform(.03, .25), lift_slope_per_rad=rng.uniform(4, 6.5),
                pitch_75_rad=rng.choice((0., rng.uniform(.02, .4))), profile_drag=rng.uniform(.005, .04),
                induced_factor=rng.uniform(1, 1.6), descent_limit_mps=rng.choice((0., 3, rng.uniform(.2, 8))))


def _motor(rng):
    if rng.random() < .4:
        return MOTOR
    return dict(rotor_inertia_kgm2=rng.uniform(.01, 3), time_constant_s=rng.uniform(.02, .5), torque_constant_nm_per_a=rng.uniform(.1, 4),
                resistance_ohm=rng.uniform(.01, 1), peak_torque_nm=rng.choice((0., rng.uniform(1, 400))), modulation=rng.uniform(.5, 1),
                drag_nm_per_radps=rng.choice((0., rng.uniform(0, .1))), controller_efficiency=rng.uniform(.7, 1))


def _over_rotors(rng, n, low, high, special=()):
    """An array over the rotors: anything between, the same for all, or special values here and there."""
    kind = rng.random()
    if kind < .2:
        return [rng.uniform(low, high)]*n
    return [rng.choice(special) if special and rng.random() < .15 else rng.uniform(low, high) for _ in range(n)]


def cases(rng, count):
    fixed = VOLOCITY, MOTOR
    n = 3
    yield ('attributes', *fixed)
    for speeds in ([0.]*n, [-0.]*n, [-1., .5, 1.], [91.3]*n):
        for axial in (0., -3., 3., -50., [-0.]*n):
            for edge in (0., 25., [0., 5., 300.]):
                yield ('loads', *fixed, speeds, axial, edge, 1.225)
    for thrust in ([0.]*n, [-0.]*n, [-5., 1e-12, 490.], [490.3]*n):
        for axial in (0., -3., 3., -50.):
            for edge in (0., 25., 300., [0., 5., 300.]):
                yield ('speed_for', *fixed, thrust, axial, edge, 1.225)
    # The air across the disc exactly at the cap, where the two formulas of the speed differ in the last bit.
    yield ('speed_for', *fixed, [708.8, 656.7], 2., [44.61521741009216, 43.01406834220983], 1.225)
    yield ('speed_for', *fixed, [446.2, 572.9], 0., [34.01896494767278, 38.547456222823946], 1.225)
    yield ('top_speed', VOLOCITY, dict(MOTOR, resistance_ohm=0.), 400., .01)                # an error in both
    yield ('top_speed', VOLOCITY, MOTOR, 400., 0.)                                          # 0/0
    yield ('top_speed', VOLOCITY, MOTOR, 0., .01)
    yield ('bus_power', VOLOCITY, MOTOR, [0., 100.], [0., 0.])
    yield ('missing', VOLOCITY, MOTOR, 'solidity')
    yield ('missing', VOLOCITY, MOTOR, 'peak_torque_nm')
    while True:
        rotor, motor, n = _rotor(rng), _motor(rng), rng.choice((1, 2, 4, 6, 18, 18, 33))
        omega = _over_rotors(rng, n, 0, 160, (0., -0., .5, 1., -20., 1e-9))
        axial = rng.choice((0., rng.uniform(-10, 10), _over_rotors(rng, n, -8, 12, (0., -0., -3., 40.))))
        edge = rng.choice((0., rng.uniform(0, 40), _over_rotors(rng, n, 0, 40, (0., 250.))))
        rho = rng.choice((1.225, rng.uniform(.8, 1.3)))
        name = rng.choice(('loads', 'loads', 'speed_for', 'speed_for', 'available', 'torque', 'torque', 'top_speed', 'bus_power', 'attributes'))
        if name == 'loads':
            yield name, rotor, motor, omega, axial, edge, rho
        elif name == 'speed_for':
            yield name, rotor, motor, _over_rotors(rng, n, 0, 900, (0., -0., -10., 1e-6, 5.)), axial, edge, rho
        elif name == 'available':
            yield name, rotor, motor, omega, rng.uniform(0, 500)
        elif name == 'torque':
            target = _over_rotors(rng, n, 0, 160, (0., 1e4))
            aero = _over_rotors(rng, n, -5, 120, (0., -0.))
            powered = [rng.random() < .8 for _ in range(n)]
            yield name, rotor, motor, omega, target, aero, rng.uniform(0, 500), powered
        elif name == 'top_speed':
            yield name, rotor, motor, rng.uniform(0, 500), rng.choice((.0105, rng.uniform(1e-4, .05)))
        elif name == 'bus_power':
            yield name, rotor, motor, omega, _over_rotors(rng, n, 0, 120, (0.,))
        else:
            yield name, rotor, motor


def run(case):
    import numpy as np
    from engine.dynamics.multirotor.rotor import MotorSet, RotorSet
    np.seterr(all='ignore')
    name, rotor, motor, *given = case
    if name == 'missing':
        try:
            RotorSet(**{key: value for key, value in rotor.items() if key != given[0]})
            MotorSet(**{key: value for key, value in motor.items() if key != given[0]})
        except TypeError:
            return 'TypeError'
        return 'made'
    rotors, motors = RotorSet(**rotor), MotorSet(**motor)
    if name == 'attributes':
        return ([getattr(rotors, key) for key in ('radius', 'area', 's', 'theta', 'kappa', 'profile', 'descent_limit')],
                [getattr(motors, key) for key in ('inertia', 'tau', 'kt', 'resistance', 'peak', 'modulation', 'drag',
                                                  'controller_efficiency')])
    given = [np.array(value) if isinstance(value, list) else value for value in given]
    answer = getattr(rotors if name in ('loads', 'speed_for') else motors, name)(*given)
    if name == 'top_speed':
        return float(answer)
    return [np.array(array) for array in answer] if isinstance(answer, tuple) else np.array(answer)
