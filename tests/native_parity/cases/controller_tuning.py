"""vehicle_twin/controller_tuning.py: the search for a tuning, with made-up answers in the place of the flights, and the tuning a set of factors stands for."""
import functools
import math
from pathlib import Path
import random
import threading

COMPARE_INPUTS = False
NAMES = ('kp2a_v04', 'kp2c_v21')
KEYS = ('attitude_radps', 'yaw_radps', 'damping', 'velocity_gain', 'vertical_gain', 'altitude_hold_gain_per_s', 'position_hold_gain_per_s')
FIGURES = ('hover_climb_iae', 'hover_position_rms_m', 'transition_time_s', 'transition_height_max_m', 'cruise_roll_rate_dps')
WINDS = [dict(id='calm', wind={}), dict(id='steady6', wind={}), dict(id='gust9', wind={})]


def cases(rng, count):
    yield 'options',
    while True:
        if rng.random() < .3:
            yield 'preset', rng.choice(NAMES), {key: rng.choice([1., .55, 1.8, rng.uniform(.4, 2)]) for key in KEYS}
        else:
            yield ('search', rng.randrange(1 << 30), rng.choice(NAMES), rng.randint(1, 3), rng.choice([(3, 8), (5, 12), (8, 16), (2, 1)]), rng.choice([0., .05, .3, 1.]),
                   rng.choice([True, True, False]), rng.choice([None, None, None, 'untuned', 'both', 'stop']), rng.choice(['smooth', 'smooth', 'flat', 'worse']))


@functools.lru_cache(maxsize=1)
def recipes():
    from models.vdt_kp2 import PROFILES
    return PROFILES


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import controller_tuning as module
    kind, *given = case
    if kind == 'options':
        return module.tuning_options(), module.GAINS, module.HOLDS
    if kind == 'preset':
        preset = module.preset_of(*given)
        try:
            module.check_preset(given[0], preset)
            return preset, True
        except ValueError as error:
            return preset, str(error)
    return search(module, *given)


class Kept:
    def __init__(self):
        self.record = None

    def save(self, record):
        self.record = {key: value for key, value in record.items() if key != 'created_at'}


def search(module, seed, name, wind_count, level, failing, verified, trouble, shape):
    rng, store, winds, asked = random.Random(seed), Kept(), WINDS[:wind_count], []
    tuning = module.ControllerTuning(Path('no root'), Path('no workspace'), store, workers=1)
    wanted = {key: rng.uniform(.6, 1.7) for key in KEYS}
    usual = [{figure: rng.uniform(.1, 4) for figure in FIGURES} for _ in winds]
    own = module.preset_of(name, {key: 1. for key in KEYS})

    def flown(preset, wind_at):
        """Better the nearer a candidate comes to what this case wants."""
        near = 0.
        if preset is not None and shape != 'flat':
            for key in KEYS:
                group = 'gains' if key in own['gains'] else 'limits'
                near += math.log(preset[group][key]/own[group][key]/wanted[key])**2
            near = near - sum(math.log(value)**2 for value in wanted.values())
            if shape == 'worse':
                near = 1 + abs(near)
        chance = random.Random(repr((seed, wind_at, preset)))
        if preset is not None and chance.random() < failing/4:
            return rng_choice(chance)
        return dict(metrics={figure: value*max(.05, 1 + .4*near + .05*chance.random()) for figure, value in usual[wind_at].items()}, failed=None, sim_s=80.)

    rng_choice = lambda chance: chance.choice([None, dict(metrics={}, failed='ground', sim_s=3.), dict(metrics={}, failed='', sim_s=0)])

    def evaluate(job, spec, chosen, candidates):
        asked.append((spec.get('package'), candidates))
        if trouble == 'stop' and len(asked) == 3:
            raise InterruptedError
        if trouble == 'both' and len(asked) <= 2 or trouble == 'untuned' and len(asked) == 1:
            return [[dict(metrics={}, failed='climb', sim_s=2.) for _ in chosen] for _ in candidates]
        return [[flown(preset, at) for at in range(len(chosen))] for preset in candidates]

    tuning._evaluate, tuning._verify = evaluate, lambda job, spec, preset: verified
    generations, candidates = level
    job = dict(id='C1', name='시험', model=name, status='running', segments=['hover'], winds=[item['id'] for item in winds], effort='quick',
               receipt=dict(revision='r1', aero_name='기본'), generations=generations, generation=0, history=[], evaluations=10, evaluations_done=0, best=None, baseline=None,
               controller=None, message=None, _began=0., _stop=threading.Event(), _pool=None)
    if trouble == 'stop':
        job['_stop'].set()
    tuning._run(job, dict(package='own', receipt=None), {'setup': 1}, winds, dict(generations=generations, candidates=candidates))
    return {key: value for key, value in job.items() if not key.startswith('_') and key != 'finished_at'}, store.record, asked
