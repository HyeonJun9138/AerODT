"""communication/python/vdt_control.py: SimpleFlight's attitude law, its bounded solve for seven actuators and the searches over
the speed of a variable-pitch rotor, as Python asks for them.
"""
import math
import random

COMPARE_INPUTS = False
MOTOR = dict(diameter=2.65, diameter4=2.65**4, diameter5=2.65**5, gear=5.2, efficiency=.97, rpm_limit=9000., kv=14.2, kt=.68, resistance=.012,
             friction=.004, current_limit=520.)


def cases(rng, count):
    yield from edges()
    while True:
        yield rng.choices(('torque', 'allocate', 'rotor', 'wrong'), (3, 5, 5, 1))[0], rng.randrange(1 << 40)


def run(case):
    kind, *arguments = case
    return {'torque': torque, 'allocate': allocate, 'rotor': rotor, 'wrong': wrong, 'tables': tables, 'shapes': shapes}[kind](*arguments)


def flight(inertia=(420., 0., -14., 0., 260., 0., -14., 0., 620.)):
    from communication.python.vdt_control import VdtSimpleFlight
    return VdtSimpleFlight(inertia)


def attempt(function, *arguments, **named):
    try:
        return function(*arguments, **named)
    except ValueError as error:
        return str(error)


def torque(seed):
    rng = random.Random(seed)
    size = 10**rng.uniform(-1, 5)
    law = flight([size*value for value in (rng.uniform(.5, 2), rng.gauss(0, .1), rng.gauss(0, .1), rng.gauss(0, .1), rng.uniform(.5, 2), rng.gauss(0, .1),
                                           rng.gauss(0, .1), rng.gauss(0, .1), rng.uniform(.5, 3))])
    answers = [list(law.inertia)]
    for _ in range(8):
        wide = rng.choice((.02, .3, 3.))
        errors, goal, rates = ([rng.gauss(0, wide) for _ in range(3)] for _ in range(3))
        answers.append(law.torque(errors, tuple(goal), rates, (rng.uniform(0, 8), rng.uniform(0, 4), rng.uniform(0, 2))))
    return answers


def columns_of(rng):
    """What rotors and surfaces make, each as a share of what is asked of all of them."""
    if rng.random() < .3:
        return [[rng.choice((0., rng.gauss(0, 1))) for _ in range(6)] for _ in range(7)]
    lift, roll, pitch, yaw, tilt = rng.uniform(.3, .5), rng.uniform(1, 3), rng.uniform(1, 3), rng.uniform(.02, .3), rng.choice((0., 1.5, rng.uniform(0, 1.6)))
    columns = []
    for i, (side, front, sense) in enumerate(((1, 1, 1), (-1, -1, 1), (-1, 1, -1), (1, -1, -1))):
        s, c = (math.sin(tilt), math.cos(tilt)) if front > 0 else (0., 1.)
        columns.append([lift*s, 0., -3*lift*c, -side*roll*c - sense*yaw*s, front*pitch*c, -side*roll*s + sense*yaw*c])
    q = rng.choice((0., rng.uniform(0, 3), rng.uniform(0, .1)))
    columns += [[0., 0., 0., q, .01*q, -.05*q], [-.01*q, .1*q, -.3*q, .1*q, -q, -.6*q], [-.01*q, -.1*q, -.3*q, -.1*q, -q, .6*q]]
    return columns


def allocate(seed):
    rng, answers = random.Random(seed), []
    law = flight()
    for _ in range(6):
        columns = columns_of(rng)
        if rng.random() < .5:  # something these actuators can make
            wanted = [rng.uniform(0, 1) for _ in range(4)] + [rng.uniform(-1, 1) for _ in range(3)]
            target = [sum(column[axis]*share for column, share in zip(columns, wanted)) + rng.choice((0., rng.gauss(0, .05))) for axis in range(6)]
        else:
            target = [rng.gauss(0, rng.choice((.1, 1., 5.))) for _ in range(6)]
        answers.append(law.allocate(tuple(map(tuple, columns)) if rng.random() < .5 else columns, target))
    return answers


def solve(solver, points):
    if solver is None:
        return None
    answers = []
    for speed, pitch, density, voltage, share in points:
        top = solver.limit(speed, pitch, density, voltage)
        answers += [top, solver.speed_for(share, speed, pitch, density, top), solver.speed_for(1e4*share, speed, pitch, density, 30.)]
    return answers


def rotor(seed):
    """Tables of a made propeller, or of the aircraft's own one, from standstill to windmilling."""
    rng = random.Random(seed)
    if rng.random() < .5:
        from models.vdt_kp2 import definition
        model = definition(rng.choice(('kp2a_v04', 'kp2c_v21')))
        advance, pitch = list(model.ct.grid), list(model.ct.cols)
        ct, cp = ([[*row] for row in table.values] for table in (model.ct, model.cp))  # the aircraft keeps its own rows
        if not pitch:
            pitch, ct, cp = [0., 30.], [[*row, .9*row[0]] for row in ct], [[*row, 1.1*row[0]] for row in cp]
    else:
        advance, pitch = ([at + rng.uniform(0, .4*step) for at in map(lambda i: i*step, range(rng.randrange(2, 9)))] for step in (.25, 6.))
        ct = [[.12 + .004*p - .1*j + rng.gauss(0, .004) for p in pitch] for j in advance]
        cp = [[.05 + .005*p - .04*j*j + rng.gauss(0, .003) for p in pitch] for j in advance]
    motor = dict(MOTOR, current_limit=rng.choice((520., math.inf, 40.)), rpm_limit=rng.choice((9000., 2500.)), friction=rng.choice((0., .004)))
    if rng.random() < .1:
        motor[rng.choice(('diameter', 'gear', 'efficiency', 'kv', 'kt', 'resistance'))] = rng.choice((0., -1.))
    points = [(rng.choice((0., rng.uniform(0, 80))), rng.uniform(-5, 50), rng.uniform(.9, 1.3), rng.choice((0., rng.uniform(100, 900))), rng.choice((0., rng.uniform(0, 1.2))))
              for _ in range(8)]
    solver = flight().variable_pitch_solver(tuple(advance), pitch, ct, cp, **motor)
    # Its tables are its own: what the caller does with the lists afterwards does not matter.
    advance[0], ct[0][0], cp[-1][-1] = -9., 7., 7.
    return solve(solver, points)


def wrong(seed):
    """Lists of another length than they should have."""
    rng = random.Random(seed)
    law, some = flight(), lambda: [rng.gauss(0, 1) for _ in range(rng.choice((3, 3, 3, 3, 2, 4, 0)))]
    answers = [attempt(law.torque, some(), some(), some(), some())]
    rows = [[0.]*rng.choice((6,)*20 + (5, 7)) for _ in range(rng.choice((7, 7, 7, 6, 8, 0)))]
    answers.append(attempt(law.allocate, rows, [0.]*rng.choice((6, 6, 5, 7))))
    return answers


def tables(change):
    advance, pitch, ct, cp = [0., .5, 1.], [0., 10.], [[.1, .2], [.08, .15], [0., .05]], [[.05, .1], [.04, .1], [.01, .04]]
    given = dict(advance=advance, pitch=pitch, ct=ct, cp=cp)
    given.update(change)
    solver = flight().variable_pitch_solver(given.pop('advance'), given.pop('pitch'), given.pop('ct'), given.pop('cp'), **MOTOR | given)
    return solver is None or solve(solver, [(0., 5., 1.2, 700., .5), (40., 5., 1.2, 700., .5)])


def shapes():
    answers = [attempt(flight, [1.]*count) for count in (8, 10, 0)]
    law = flight()
    return answers + [attempt(law.allocate, [[0.]*6]*7, []), attempt(law.allocate, [], []), attempt(law.allocate, [[0.]*6]*6 + [[]], [0.]*6),
                      law.allocate([[0.]*6]*7, [0.]*6), law.allocate([[1, 0, 0, 0, 0, 0]]*7, (1, 0, 0, 0, 0, 0)), law.torque((1, 0, 0), (0, 0, 0), (0, 0, 0), (3, 2, 1))]


def edges():
    yield 'shapes',
    for change in ({}, {'advance': [0.]}, {'pitch': [0.]}, {'ct': [[.1, .2], [.08, .15]]}, {'cp': [[.1, .2, .3], [.08, .15], [0., 0.]]}, {'ct': [[.1], [.2], [.3]]},
                   {'gear': 0.}, {'kv': -1.}, {'resistance': 0}, {'current_limit': 0.}, {'rpm_limit': 0.}, {'diameter': 0.}):
        yield 'tables', change
    yield 'torque', 1
    yield 'allocate', 1
