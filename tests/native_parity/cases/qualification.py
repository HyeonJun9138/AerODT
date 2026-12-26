"""solutions/aam/aircraft_analysis/qualification.py: the large study of a controller, with flights that are made up, and its scenes flown."""
import math
from pathlib import Path
import random
import runpy

import numpy as np

HERE = Path(__file__).resolve().parents[1]
TUNING = runpy.run_path(str(Path(__file__).with_name('tuning.py')))  # brings the plain loops
PRESETS, SEEDS, SETTING = TUNING['PRESETS'], TUNING['SEEDS'], TUNING['SETTING']
REASONS = ('settling', 'speed', 'touch')
STRICT_NUMBERS = True


COMMAS = True


def cases(rng, count):
    yield 'constants',
    for name in ('NORI S', 'ALTO 5'):
        for scene in range(15):
            yield 'evaluate', PRESETS[name], scene
    for corner in zip(*(TUNING['DESIGNS']['BOOK']['limits'][name] for name in SETTING)):
        # The best setting lies in a corner: there are not enough others near it for all candidates.
        yield 'study', {**PRESETS['ALTO 5'], **dict(zip(SETTING, corner))}, dict(TUNING['EASY'], best=corner, hard=None, bare=False), None
    while True:
        kind = rng.random()
        if kind < .5:
            raw = TUNING['drawn'](rng)
            yield 'proposal', raw, ranks(rng, raw)
        elif kind < .53:
            yield 'evaluate', TUNING['drawn'](rng), rng.randrange(15)
        else:
            yield 'study', TUNING['drawn'](rng), made_up(rng), rng.choice((None, None, None, rng.randrange(1, 321)))


def ranks(rng, raw):
    """Candidates that have flown, the seeds first; sometimes everything near the best one as well."""
    flown = [tuple(raw.get(name, 1.) for name in SETTING), *SEEDS][:rng.randrange(0, 11)]
    if len(flown) == 10:
        limits = TUNING['DESIGNS']['BOOK']['limits']
        best = list(rng.choice(flown))
        for share in (.20, .10, .045, .02)[:rng.randrange(0, 5)]:
            for index, name in enumerate(SETTING):
                low, high = limits[name]
                for sign in (-1, 1):
                    if rng.random() < .97:
                        flown.append(tuple(round(min(high, max(low, value + sign*share*(high - low))), 4) if index == at else value
                                           for at, value in enumerate(best)))
        for number in range(rng.choice((0, 0, 3))):
            flown.append((.75 + number*.025, 1., 1.4))
    rows = [dict(index=index, gains=dict(zip(SETTING, setting)), score=rng.choice((1., rng.uniform(.5, 3))),
                 passed=rng.choice((10, 10, 9, 3)), eligible=rng.random() < .6) for index, setting in enumerate(flown)]
    if len(flown) > 10:
        next(row for row in rows if list(row['gains'].values()) == best).update(score=.1, passed=10, eligible=True)
    return rows


def made_up(rng):
    return dict(TUNING['made_up'](rng), hard=rng.choice((None, None, 11, 12, 14)), bare=rng.random() < .2)


def flyer(world, calls, qualification):
    """Flights graded by how far a setting is from the best one. In the scene `hard` only the unchanged aircraft gets down; with
    `fails` one scene is lost beyond `far` and two more beyond `also`."""
    scenes = [*qualification.SEARCH, *qualification.HOLDOUT]
    first = []

    def fly(aircraft, case, params):
        setting = aircraft['response'], aircraft['damping'], aircraft['velocity_gain']
        first.append(setting)
        scene = next(index for index, known in enumerate(scenes) if known == (case, params))
        calls.append((setting, scene))
        away = math.dist(setting, world['best'])
        chance = random.Random(f"{world['seed']} {scene}")
        cost = .2 + chance.random() + (0. if world['flat'] else world['steep']*away)
        lost = world['fails'] and (away > world['far'] and scene == 2 or away > world['also'] and scene in (4, 7))
        failed = world['never'] or scene == world['hard'] and setting != first[0] or bool(lost)
        flown = dict(case=case, passed=not failed, reason=REASONS[scene % 3] if failed else None,
                     duration_s=round(10. + scene + .037*away, 4), score=100. if failed else cost,
                     impact_mps=.1 + .02*away, peak_deg=5 + 3*away, height_rms_m=cost, energy_wh=50 + away)
        if not world['bare']:
            flown.update(stop_mps=.1, max_mps=7) if case == 'pilot' else flown.update(plot=[[0., 1., 2.]], cross_m=away)
        return flown
    return fly


@np.errstate(all='ignore')
def run(case):
    from models.packages.electric_lab.design import design
    from solutions.aam.aircraft_analysis import qualification
    name, *arguments = case
    scenes = [*qualification.SEARCH, *qualification.HOLDOUT]
    if name == 'constants':
        # The conditions of a scene are named arguments: neither their order nor 2 instead of 2.0 says anything.
        named = [(scene, sorted((name, tuple(map(float, value)) if name == 'wind' else float(value)) for name, value in params.items() if name != 'mode'),
                  params.get('mode')) for scene, params in scenes]
        return qualification.COUNT, qualification.FINALISTS, qualification.RUNS, len(qualification.SEARCH), len(qualification.HOLDOUT), named
    aircraft = design(arguments[0])
    if name == 'proposal':
        answer = qualification.proposal(aircraft, arguments[1])
        return answer, answer is aircraft
    if name == 'evaluate':
        return qualification.evaluate(aircraft, *scenes[arguments[1]])
    world, stopped = arguments[1:]
    told, calls = [], []

    def progress(event):
        told.append(event)
        if len(told) == stopped:
            raise ValueError('시험을 중단했습니다.')

    try:
        answer = qualification.study(aircraft, progress, flyer(world, calls, qualification))
        assert answer.pop('elapsed_s') >= 0
        answer = answer, answer.get('design') is aircraft
    except ValueError as error:
        answer = str(error)
    return answer, told, calls
