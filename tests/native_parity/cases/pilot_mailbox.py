"""Two cockpits and a played day: poses that wait and overtake each other, poses nobody can use, the advice once a second, on a
day that plays, stands, does not show or is gone.

The day is the small one of tests/web_live/test_scenario_session.py, with a clock moved by hand that also tells the age of a
pose. What the real cockpit sends for a whole morning is in tests/native_parity/session_day.py (`flown_by_hand`).
"""
import math
import types
from collections.abc import Mapping, Sequence

# Not here, because the old program put half of such a pose into the fleet before it failed, or kept the text as a heading: a
# heading, a speed or a step that is no number at all, heights that are no dict. No cockpit can send one (its sample is a C++ record); now such a pose is
# left out as a whole.
ODD = {
    'latitude': (True, None, math.nan, math.inf, '37.5', 38, 10**400), 'longitude': (None, '127', -math.inf, 127), 'altitude': (None, False, 90, math.nan),
    'heading': (None, 0, 361.5, math.nan), 'step': (None, 0, 0., 1, -.05, math.nan), 'airborne': (None, 0, 1, '', 'yes'),
    'speed_mps': (None, -3., 0, math.nan), 'colour': ('red',),
    'telemetry': (None, {}, {'pitch_deg': 'up', 'roll_deg': True, 'tilt_deg': math.inf}, {'control_surface_deg': [1., 2.]}, {'velocity_ned_mps': None},
                  {'velocity_ned_mps': [1., math.nan, 0.]}, 7, 'none'),
    'contact_heights': (None, {}, {'VP1': 21.5, 'VP2': None, 3: 4.})}
NAMES = ('A1', 'A2', 'nobody')


def cases(rng, count):
    pose = dict(latitude=37.53, longitude=126.93, altitude=240., heading=180., step=.05, airborne=True, speed_mps=42.)
    for name, values in ODD.items():  # one that cannot be used between two that can
        for value in values:
            yield [('place', 'A1', pose), ('place', 'A2', {**pose, name: value}), ('place', 'A1', {**pose, name: value}), ('waiting',), ('tick', .2),
                   ('place', 'A2', pose), ('place', 'A1', {**pose, 'altitude': 250.}), ('tick', .2)]
    for away in pose:
        yield [('place', 'A1', {key: value for key, value in pose.items() if key != away}), ('tick', .2)]
    for wait in (.5, .999, 1., 1.001):  # the advice is due after exactly a second
        yield [('watch', 'A1'), ('place', 'A1', pose), ('tick', wait), ('tick', wait), ('tick', 1.), ('unwatch', 'A1'), ('tick', 1.)]
    while True:
        steps = []
        for _ in range(rng.randrange(8, 40)):
            pick, name = rng.random(), rng.choice(NAMES[:2] if rng.random() < .95 else NAMES)
            if pick < .45:
                steps += [('place', name, drawn(rng)) for _ in range(rng.choice((1, 1, 2, 3)))]
            elif pick < .8:
                steps.append(('tick', rng.choice((.05, .1, .25, .5, 1., 3.5))))
            elif pick < .9:
                steps.append((rng.choice(('watch', 'watch', 'unwatch', 'advisory')), name))
            elif pick < .97:
                steps.append((rng.choice(('pause', 'play', 'close_control', 'open_control', 'waiting')),))
            else:
                steps.append(rng.choice((('request', name, 'departure'), ('request', name, 'hold'), ('request', name, 'resume_day'), ('release', name),
                                         ('continue', name), ('forget',), ('clear',))))
        yield steps


def drawn(rng):
    pose = dict(latitude=37.525+rng.uniform(-.01, .01), longitude=126.92+rng.uniform(-.01, .01), altitude=rng.uniform(15, 330),
                heading=rng.uniform(0, 360), step=rng.choice((.05, .06, .1)), airborne=rng.random() < .7, speed_mps=rng.uniform(0, 60))
    if rng.random() < .6:
        pose['telemetry'] = {'pitch_deg': rng.uniform(-9, 9), 'roll_deg': 3, 'tilt_deg': rng.uniform(0, 90), 'rotor_radps': 120,
                             'control_surface_deg': [1., 0., -1.5, 0.], 'velocity_ned_mps': [rng.uniform(-40, 40), 20., rng.uniform(-3, 3)]}
    if rng.random() < .3:
        pose['contact_heights'] = {'VP1': 21.5, 'VP2': 19.}
    if rng.random() < .12:
        name = rng.choice(tuple(ODD))
        pose[name] = rng.choice(ODD[name])
    return pose


def told(value):
    """With dicts and lists of its own all the way down."""
    if isinstance(value, Mapping):
        return {key: told(inner) for key, inner in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, str):
        return [told(inner) for inner in value]
    return value


def run(steps):
    import itertools
    from engine.simulation import manual_procedure, manual_takeover
    from solutions.aam.integrated_operations.mission import scenario_session
    from tests.web_live import test_scenario_session as small
    small.ScenarioSession = scenario_session.ScenarioSession  # the class that mutate.py has changed
    clock, numbers = small.Clock(), itertools.count(1)
    session, _ = small.make(clock=clock)
    put = [(module, name, getattr(module, name)) for module, name in
           ((manual_procedure, 'time'), (manual_procedure, 'new_message_id'), (manual_takeover, 'new_message_id')) if hasattr(module, name)]
    manual_procedure.time = types.SimpleNamespace(monotonic=clock)
    manual_procedure.new_message_id = manual_takeover.new_message_id = lambda prefix: f'{prefix}-{next(numbers)}'
    try:
        session.load(small.CSV, name='하루')
        session.open_control()
        session.play()
        for name in NAMES[:2]:
            session.assign_manual(name)
        answers, moved = [], set()
        for step in steps:
            moved |= {step[1]} if step[0] == 'place' else set()
            if step[0] == 'release' and step[1] in moved:
                break  # given back away from its gate an aircraft stands there again now and leaves on its turn (2026-12-26); in the reference it stayed where it was for the rest of the day
            answers.append(answer(session, clock, step))
            if step == ('pause',) and answers[-1][0] is not None:
                break  # a day whose last step fails stands now all the same; the old one went on playing
        return answers
    finally:
        for module, name, before in put:
            setattr(module, name, before)
        session.close(release_day=True)


def answer(session, clock, step):
    kind, *given = step
    try:
        if kind == 'place':
            said = session.place_manual(given[0], **given[1])
        elif kind == 'tick':
            clock.tick(given[0])
            said = session.tick()
        elif kind in ('watch', 'unwatch', 'advisory'):
            said = told(getattr(session, f'manual_{kind}')(given[0]))
        elif kind == 'request':
            said = told(session.manual_request(given[0], given[1], message_id=None, sequence=None, eta_s=None, reference_message_id=None, reason=None))
        elif kind == 'release':
            said = session.release_manual(given[0])
        elif kind == 'continue':
            said = told(session.continue_manual(given[0], battery_pct=80.))
        elif kind == 'forget':
            said = session._forget_manual()
        elif kind == 'waiting':
            said = [(name, session._manual_poses[name].get('step')) for name in session._manual_poses]
        else:
            getattr(session, kind)()
            said = None
    except Exception as error:
        said = type(error).__name__
    row = [said, sorted(session._manual_poses), sorted(session._manual_watch), session.stationary_view, session.speed,
           [told(session.manual_advice(name)) for name in NAMES]]
    if session.engine is not None:
        for name in NAMES[:2]:
            aircraft = session.engine.aircraft[name]
            row.append((aircraft.latitude, aircraft.longitude, aircraft.altitude, aircraft.heading, aircraft.speed_mps, aircraft.climb_mps,
                        aircraft.phase, aircraft.airborne, sorted(told(aircraft.telemetry).items())))
        row.append(len(session.engine.events))
    return row
