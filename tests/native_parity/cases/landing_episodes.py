"""Whole landing approaches: scene, sensors, grid, judgement, objects, guidance and truth of every frame, as the page and the training get them.

One in four is a named scenario from 400 m out to the touchdown (350 frames, ten seconds and more with the reference): each of the ten with
four seeds, and once with the trained networks. A run of 40 cases flies ten of these fifty; the seeds 1, 2, 5, 7 and 9 fly all of them.
The others are random scenarios of the training, one in ten over the whole length, the rest on a short approach; every third of those has the
deck-wide network and the generative model beside the rules, with random weights and each way of using their answers.
The verdict on every approach (verification.evaluate) is a part of the answer, and in every second one what an evaluation counts.

Of two objects at the same distance from the pad numpy's argsort puts either first, depending on the processor; the order of equal ones is
not compared, and a warning may name any of the nearest ones.
"""
COMPARE_INPUTS = False
SCENARIOS = ('clear', 'crew_on_pad', 'debris', 'cart_incursion', 'parked_close', 'dust', 'left_fault', 'latency', 'fog', 'link_lost')
TRAINED = 'la-20261122-190727'


COMMAS = True


def cases(rng, count):
    named = [(name, seed, 'rule') for seed in range(4) for name in SCENARIOS] + [(name, 0, TRAINED) for name in SCENARIOS]
    first = 10 * rng.randrange(5)
    for index in range(count):
        if index % 4 == 3:
            yield 'named', *named[(first + index // 4) % len(named)], {'variants': index % 8 == 3}
        elif index % 13 == 0:
            yield 'random', rng.randrange(0, 10**6), rng.randrange(0, 5), {}, ways(rng, index)
        else:
            settings = {'start_distance_m': rng.uniform(14, 40), 'start_height_m': rng.uniform(9, 40), 'decision_height_m': rng.uniform(6, 25), 'start_speed_mps': 8.,
                        'hover_s': .6, 'glide_end_m': rng.uniform(1, 4), 'descent_mps': 5., 'flare_mps': 2., 'after_s': rng.choice((.2, 1.))}
            yield 'random', rng.randrange(0, 10**6), rng.randrange(0, 5), settings, ways(rng, index)


def ways(rng, index):
    """How the judgement is made up, and what is kept of it."""
    how = {'variants': index % 2 == 0}
    if index % 3 == 1:
        how |= {'networks': rng.randrange(1, 4), 'weights': rng.randrange(0, 10**6), 'cell_mode': rng.choice(('cell', 'bev', 'ensemble', 'ensemble')),
                'class_mode': rng.choice(('cluster', 'vote', 'combined')), 'generated_share': rng.choice((.25, .5, .75, 1.)), 'raised': rng.uniform(-4, 1)}
    return how


def with_networks(models, how):
    """Networks of random weights: `raised` moves how often the deck-wide one says there is something."""
    import numpy as np
    from intelligence.prediction.uam.landing_assist import bev_net
    from intelligence.prediction.uam.landing_assist.observation_grid import FEATURES
    rng = np.random.default_rng(how['weights'])

    def weights(layers):
        out = {}
        for name, cin, cout, k, _ in layers:
            out[f'{name}.w'] = rng.normal(0, 1 / np.sqrt(cin * k * k), (cout, cin, k, k)).astype(np.float32)
            out[f'{name}.b'] = np.zeros(cout, np.float32)
        return out
    if how['networks'] & 1:
        bev = weights(bev_net.BEV_LAYERS)
        bev['occ.b'] = bev['occ.b'] + np.float32(how['raised'])
        models.bev = bev_net.BevNet(bev, np.zeros(len(FEATURES), np.float32), np.ones(len(FEATURES), np.float32))
    if how['networks'] & 2:
        flow = weights(bev_net.FLOW_LAYERS)
        for name, channels in bev_net.FLOW_FILM:
            flow[f'{name}.w'] = rng.normal(0, .1, (channels, 2 * bev_net.TIME_FREQUENCIES)).astype(np.float32)
            flow[f'{name}.b'] = np.zeros(channels, np.float32)
        models.flow = bev_net.SceneFlow(flow, steps=2, samples=4)
    models.cell_mode, models.class_mode, models.generated_share = how['cell_mode'], how['class_mode'], how['generated_share']
    return models


def same_order(items, *others):
    """The objects with those at one distance in the order of what they are, and what belongs to each of them with it."""
    order = sorted(range(len(items)), key=lambda k: (items[k]['distance_m'], sorted((name, repr(value)) for name, value in items[k].items())))
    return [[row[k] for k in order] for row in (items, *others)]


def warnings_of_nearest(frame):
    """The alerts, with every object the warning could have named in place of the one it named."""
    hazards = [item for item in frame['objects'] if item['on_fato'] and not item['known']]
    nearest = {item['label'] for item in hazards if item['distance_m'] == hazards[0]['distance_m']}
    named = [alert['text'].removeprefix('패드에 ').split(' — ')[0] for alert in frame['alerts'] if alert['level'] == 'warning']
    if len(nearest) < 2 or not named or named[0] not in nearest:
        return frame['alerts']
    return [{**alert, 'text': alert['text'].replace(named[0], ', '.join(sorted(nearest)))} if alert['level'] == 'warning' else alert
            for alert in frame['alerts']]


class Collected:
    """Hands every frame to the writer of the training set and, if asked for, to an evaluation."""

    def __init__(self, writer, evaluation):
        self.writer, self.evaluation, self.wants_variants = writer, evaluation, evaluation is not None

    def __call__(self, **what):
        import numpy as np
        rows = list(np.asarray(what['object_rows']))
        what['objects'], rows, what['object_owner'] = same_order(what['objects'], rows, what['object_owner'])
        what['object_rows'] = np.asarray(rows, np.float32).reshape(-1, 10)
        self.writer(**what)
        if self.evaluation is not None:
            self.evaluation(**what)


def digest(value, keep):
    """Every bit of a frame, without the milliseconds it took; whole numbers count as real ones."""
    import numpy as np
    if isinstance(value, np.ndarray):
        keep.update(f'{value.dtype}{value.shape}'.encode() + value.tobytes())
    elif isinstance(value, dict):
        for name, item in value.items():
            if name != 'ms':
                keep.update(str(name).encode())
                digest(item, keep)
    elif isinstance(value, (list, tuple)):
        keep.update(f'[{len(value)}'.encode())
        for item in value:
            digest(item, keep)
    elif isinstance(value, (bool, np.bool_, str)) or value is None:
        keep.update(str(value).encode())
    else:
        keep.update(float(value).hex().encode())


def run(case):
    import hashlib
    import itertools
    import json
    import math
    from dataclasses import replace
    from pathlib import Path
    from engine.simulation.landing_assist.approach import ApproachProfile
    from engine.simulation.landing_assist.scenarios import build, random_scenario, scenario
    from engine.simulation.landing_assist.sensors import DEFAULT_RIG, SensorRig
    from engine.simulation.landing_assist.site import default_site
    from solutions.aam.flight_simulation.landing_assist.dataset import DatasetWriter, Evaluation
    from solutions.aam.flight_simulation.landing_assist.episode import Episode, EpisodeModels
    from solutions.aam.flight_simulation.landing_assist.learning import ModelStore
    from solutions.aam.flight_simulation.landing_assist.verification import evaluate

    def of(value):
        keep = hashlib.sha256()
        digest(value, keep)
        return keep.hexdigest()[:12]

    def plain(verdict):
        """The old one let the advice out as numpy's text where the approach had not come to its decision."""
        if verdict:
            verdict['checks']['decision']['value'] = str(verdict['checks']['decision']['value'])
        return verdict
    site, rig, writer = default_site(), SensorRig.load(), DatasetWriter()
    kind, which, seed, how, kept = case
    if kind == 'named':
        built = build(scenario(which), site)
        models = EpisodeModels.rule() if how == 'rule' else ModelStore(Path('data/workspace/models/landing_assist')).load(how)
    else:
        built = build(random_scenario(which, site), site)
        built = replace(built, approach=ApproachProfile(course_deg=built.approach.course_deg, wind_mps=built.approach.wind_mps,
                                                        wind_phase=built.approach.wind_phase, **how))
        models = EpisodeModels.rule()
        if which % 5 == 2:  # a rig so slow that its data are shown as delayed between two looks
            rig = SensorRig({**json.loads(Path(DEFAULT_RIG).read_text(encoding='utf-8')), 'rate_hz': 2})
    if 'networks' in kept:
        models = with_networks(models, kept)
    evaluation = Evaluation() if kept['variants'] else None
    collect = Collected(writer, evaluation)
    frames, flown = [], []
    for frame in Episode(built, site, rig, models, seed=seed, collect=collect).frames():
        frame = dict(frame)
        frame['alerts'] = warnings_of_nearest(frame)
        frame['objects'], = same_order(frame['objects'])
        frames.append({name: of(value) for name, value in frame.items()})
        flown.append(frame['guidance']['status'])
    verdict = evaluate(Episode(built, site, rig, models, seed=seed)) if 'networks' not in kept else None
    if kind == 'random' and 'networks' not in kept:
        asked = itertools.count()
        enough = which % 60 if which % 7 else math.inf
        part = evaluate(Episode(built, site, rig, models, seed=seed), lambda: next(asked) >= enough, keep_frames=True)
        verdict = plain(verdict), next(asked), part and (plain(part[0]), [of(frame['guidance']) for frame in part[1]])
    return (frames, ''.join(status[0] for status in flown), {name: of(rows) for name, rows in writer.rows.items()}, of(writer.object_rows),
            of(writer.object_classes), verdict, evaluation and evaluation.result())
