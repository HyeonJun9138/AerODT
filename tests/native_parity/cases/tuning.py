"""solutions/aam/aircraft_analysis/tuning.py: flights graded, candidates ranked, the search with flights that are made up and real ones."""
import itertools
import math
from pathlib import Path
import runpy

import numpy as np

COMMAS = True  # the reasons of a refused design were written with a middle dot

HERE = Path(__file__).resolve().parents[1]
DESIGNS = runpy.run_path(str(HERE / 'electric_designs.py'))
runpy.run_path(str(HERE / 'plain_loops.py'))['install']('engine.simulation.control.simple_flight.wls_allocation',
                                                       'engine.runtime.electric_lab.motion')
STRICT_NUMBERS = True
PRESETS = {design['name']: design for design in DESIGNS['PRESETS']}
SCENES = ('step', 'gust', 'landing', 'mission')
SEEDS = ((1.25, 1.14, 1.68), (1.48, 1.12, 1.85), (1.5, .93, 2.5), (1.65, 1., 1.32), (.80, 1.02, 1.3), (1.12, .91, 1.85), (1., .85, 1.6),
         (1.32, 1.12, 2.4), (1.35, .9, 2.25))
REASONS = (None, None, None, 'touch', 'impact', 'speed', 'settling', 'height')


def cases(rng, count):
    yield 'constants',
    for corner in zip(*(DESIGNS['BOOK']['limits'][name] for name in SETTING)):  # a step past the best setting is refused
        yield 'search', {**PRESETS['ALTO 5'], **dict(zip(SETTING, corner))}, dict(EASY, best=corner), 'told'
    # A step from the best seed towards the next one leads to the setting of the aircraft, which has flown already.
    between = tuple(best + .45*(other - best) for best, other in zip(*SEEDS[:2]))
    yield 'search', {**PRESETS['ALTO 5'], **dict(zip(SETTING, between))}, dict(EASY, best=SEEDS[0], dear=between), 'told'
    for length in (199, 200, 201, 202, 399, 401):  # the plot leaves states out from 201 on
        yield 'measure', made_run(rng, 'mission', 1., lengths=(length - 160, 40, 40, 40, 40)), 33.
    for name in ('score', 'peak_deg', 'height_rms_m', 'impact_mps', 'energy_wh'):
        for side in (0, 1, -1):
            for _ in range(6):
                before = [dict(grade(rng), passed=True) for _ in range(4)]
                yield 'guarded', before, [near(rng, row, name, side) for row in before]
    for number in itertools.count():
        if number == 320:  # half a minute with the old Python: a wrong speed is noticed after all flights
            yield 'auto_tune', PRESETS['NORI S'], {'height': 5}, 'told'
            for options in ({'height': 4}, {'speed': -1}, {'alpha': 99}, {'motor': 77, 'case': 'x', 'temp': 60}):
                yield 'auto_tune', PRESETS['NORI S'], options, None
        kind = rng.random()
        if kind < .45:
            yield 'measure', made_run(rng, rng.choice(SCENES)), rng.choice((22., 61, rng.uniform(5, 90)))
        elif kind < .5:
            raw = rng.choice(tuple(PRESETS.values()))
            yield 'flown', raw, {'case': rng.choice(('step', 'gust', 'landing', 'takeoff')), 'height': 5, 'wind': rng.choice((0, 2.5))}
        elif kind < .7:
            before = [grade(rng) for _ in range(rng.choice((4, 4, 10, 5, 0)))]
            after = [near(rng, row, rng.choice((None, None, 'score', 'peak_deg', 'height_rms_m', 'impact_mps', 'energy_wh')), rng.choice((0, 1, -1)))
                     for row in before]
            for row in after:
                row['passed'] = rng.random() < .97
            yield 'guarded', before, after[:rng.choice((None, None, 3))]
        else:
            yield 'search', drawn(rng), made_up(rng), rng.choice((None, None, 'told', 'told', rng.randrange(1, 33)))


SETTING = ('response', 'damping', 'velocity_gain')
EASY = dict(steep=.02, far=9., also=9., fails=None, flat=False, never=False, seed=1)


# ------------------------------------------------------------------------------------------------- flights that nobody flew

def frame(rng, at, stage, wild):
    """What a grade is made of, and what the screen shows beside it."""
    row = dict(time_s=at, stage=stage, grounded=rng.random() < .05, roll_deg=rng.gauss(0, wild),
               tilt_deg=rng.choice((0., rng.uniform(0, 90))), saturation=rng.choice((.98, rng.random(), 1., math.nextafter(.98, 1.))))
    for name in ('east_m', 'east_mps', 'north_mps', 'climb_mps'):
        row[name] = rng.choice((0., rng.gauss(0, wild)))
    row.update(target_east_mps=rng.choice((3., -3., 0.)), target_north_mps=rng.choice((0., 20.)), target_climb_mps=rng.gauss(0, 1))
    return row


def made_run(rng, case, wild=None, lengths=None):
    """`lengths`: how many states each of the five stages of a mission has."""
    wild, tick = wild or rng.choice((.1, 1., 4., 30.)), rng.choice((.1, .1, .1037))
    stages = {'step': ('takeoff', 'step'), 'gust': ('takeoff', 'gust'), 'landing': ('takeoff', 'landing')}.get(
        case, ('takeoff', rng.choice(('transition', 'accelerate')), 'cruise', rng.choice(('reverse', 'decelerate')), 'landing'))
    stages = stages if lengths else stages[:rng.choice((1, 2, 9, 9))]
    frames = []
    for index, stage in enumerate(stages):
        for _ in range(lengths[index] if lengths else rng.choice((1, 2, 4, 9, 45, 130))):
            frames.append(frame(rng, round((len(frames) + 1)*tick, 4), stage, wild))
    reason = rng.choice(REASONS)
    small = lambda size: abs(rng.gauss(0, size))
    result = dict(passed=reason is None, reason=reason, duration_s=round(len(frames)*tick, 4), energy_wh=small(500), max_deg=small(20), rms_m=small(1),
                  cruise_mps=rng.choice((None, 0., rng.uniform(5, 70))), impact_mps=rng.choice((0., small(1))), peak_cross_m=small(4),
                  pad_error_m=rng.choice((None, 0., small(1))))
    if rng.random() < .04:
        result[rng.choice(('rms_m', 'max_deg', 'impact_mps', 'peak_cross_m'))] = rng.choice((math.nan, math.inf))
    segments = [dict(stage=stage, start_s=0., end_s=1.) for stage in stages]
    return dict(case=case, segments=segments, frames=frames, result=result)


def grade(rng):
    return dict(passed=rng.random() < .9, score=rng.uniform(0, 3), peak_deg=rng.uniform(0, 40), height_rms_m=rng.uniform(0, 2),
                impact_mps=rng.choice((0., rng.uniform(0, 1))), energy_wh=rng.uniform(1, 900))


def near(rng, row, name=None, side=0):
    """The same flight a little better; with a name, that number is what is still allowed (side 0) or a hair to either side."""
    new = {key: value if key == 'passed' else value*rng.uniform(.5, 1.) for key, value in row.items()}
    if name:
        old = row[name]
        bound = {'score': old*1.18 + .045, 'peak_deg': old + 6., 'height_rms_m': old*1.4 + .08, 'impact_mps': old + .16,
                 'energy_wh': old*1.10}[name]
        new[name] = math.nextafter(bound, side*math.inf) if side else bound
    return new


# ------------------------------------------------------------------------------------------------- searches

def drawn(rng):
    """An aircraft whose own setting is anywhere, at a limit, or one of those that the search tries."""
    raw = dict(rng.choice(tuple(PRESETS.values())) if rng.random() < .6 else DESIGNS['drawn'](rng))
    if rng.random() < .3:
        raw.update(zip(SETTING, rng.choice(SEEDS)))
    return raw


def made_up(rng):
    """How well the settings fly: the nearer to one of them the better, and some do not fly at all."""
    low, high = DESIGNS['BOOK']['limits']['response']
    return dict(best=(rng.uniform(low, high), rng.uniform(.7, 1.3), rng.uniform(1., 2.8)), steep=rng.choice((.02, .05, .5, 3.)),
                far=rng.choice((9., .8, .4, .1)), also=rng.choice((9., 1., .5)), fails=rng.choice((None, None, 'touch', 'speed')), flat=rng.random() < .15,
                never=rng.random() < .06, seed=rng.randrange(1 << 30))


def simulate(world, calls):
    """Flights that get worse with the distance from the best setting. Beyond `far` one scene fails, beyond `also` another."""
    import random
    failing = SCENES[world['seed'] % 4], SCENES[(world['seed'] + 1) % 4]

    def fly(aircraft, options, *, targets):
        setting = aircraft['response'], aircraft['damping'], aircraft['velocity_gain']
        calls.append((setting, options, targets))
        case = options['case']
        away = math.dist(setting, world['best'])
        flight = made_run(random.Random(f"{world['seed']} {case}"), case, 1.)
        result = flight['result']
        cost = .2 if world['flat'] else .2 + world['steep']*away + (.02 if setting == world.get('dear') else 0.)
        failed = world['fails'] and (away > world['far'] and case == failing[0] or away > world['also'] and case == failing[1])
        reason = 'lift' if world['never'] else world['fails'] if failed else None
        result.update(passed=reason is None, reason=reason, rms_m=cost, max_deg=5 + 3*away, impact_mps=.1 + .02*away, energy_wh=50 + away,
                      peak_cross_m=.1, pad_error_m=.1)
        return flight
    return fly


@np.errstate(all='ignore')
def run(case):
    from models.packages.electric_lab.design import design
    from solutions.aam.aircraft_analysis import trials, tuning
    name, *arguments = case
    if name == 'constants':
        return tuning.SCENES, tuning.PARAMETERS, tuning.TRIALS, tuning.SEEDS
    if name in ('measure', 'guarded'):
        return getattr(tuning, name)(*arguments)
    if name == 'flown':
        raw, options = arguments
        return tuning.measure(trials.trial(design(raw), options, targets=True), raw['cruise_mps'])
    raw, options, listener = arguments
    aircraft, told, calls = design(raw), [], []

    def progress(event):
        told.append(event)
        if len(told) == listener:
            raise ValueError('시험을 중단했습니다.')

    try:
        if name == 'auto_tune':
            answer = trials.auto_tune(aircraft, options, progress if listener else None)
        else:
            answer = tuning.search(aircraft, {'wind': 2, 'motor': 3}, simulate(options, calls),
                                   lambda winner, chosen: {'gains': (winner['response'], chosen)}, progress if listener else None)
        assert answer.pop('elapsed_s') >= 0
        answer = answer, answer['design'] is aircraft
    except ValueError as error:
        answer = str(error)
    return answer, told, calls
