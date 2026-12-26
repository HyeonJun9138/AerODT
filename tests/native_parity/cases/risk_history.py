"""data/simulation/risk_history.py: the last ten seconds of everything that flies, in slots of half a second."""
import math

# The rows go into the features of a model and the bases into its answer: a time that came in as 5 stays 5.
STRICT_NUMBERS = True
KINDS = ('uam', 'uam', 'uam', 'aircraft', 'drone', 'bird', 'unknown', 'satellite', 'station', None)
NAMES = ('own', 'a', 'b', 'c', '가', 'perceived:own:7', '')


def cases(rng, count):
    yield 512, [('window', 'own', 5), ('windows', ['own', 'own'], 5, None), ('windows', ['own'], 5, 0), ('lease', ['own'], None), ('lease', ['own'], 0),
                ('perceived', 'own', 1., (1., 2., 3.), 5., None, (), 'camera_detection_estimate')]
    yield 512, [('observe', 0, 0, [flying('own')]), ('window', 'own', math.nan)]
    yield 512, [('observe', 0, 0, [flying('own')]), ('windows', ['x'], math.inf, 0)]
    yield 512, [('observe', 0, 0, [flying('own')]), ('windows', ['x'], math.nan, 1), ('windows', [], math.nan, 0)]
    yield 512, [('observe', 0, 0, [flying('own'), 'nothing'])]
    yield 512, [('observe', 0, 0, [flying('own'), dict(flying('a'), valid_until='late')])]
    yield 512, [('observe', 0, 0, [flying('a', state_time=None, derivation='observed', source='adsb')])]
    yield 512, [('observe', 0, 0, None)]
    # Every selected aircraft is held, and there are more of them than places.
    yield 3, [('observe', 0, 0, [flying(name) for name in 'abcde']), ('lease', list('edcba'), 0), ('observe', .5, 0, [flying(name) for name in 'abcde']),
              ('clock', 15.), ('observe', 1, 0, [flying(name) for name in 'abcde']), ('clock', 1e-9), ('observe', 1.5, 0, [flying(name) for name in 'abcde'])]
    # A selection is never larger than 128.
    yield 512, [('observe', 0, 0, []), ('lease', [str(i % 150) for i in range(400)], 0), ('lease', ['7', 'new', '7'], 0), ('observe', 1, 0, [])]
    yield 200, [('observe', k * .5, 0, [flying(str(i)) for i in range(k, 230 + k)]) for k in range(2)] + [('lease', [str(i) for i in range(140)], 0),
                ('observe', 1.5, 0, [flying(str(i)) for i in range(100, 330)])]
    # As many places, and as few words about a sighting, as somebody gets who says nothing; the same sighting twice, and two seconds ahead of the twin.
    yield None, [('observe', 7., 0, [flying('own')]), *(('perceived', 'seen', time, (1., 2., 3.), 5., 0) for time in (7., 7., 6.5, 9., 9.0001, -3., -3.0001))]
    # No track is older than 200 slots.
    yield 512, [step for k in range(24) for step in (('observe', k * 5., 0, [flying('own')]), ('perceived', 'seen', k * 5., (1., 2., 3.), 5., 0))]
    # Of several states and sightings in one slot the first and the latest are kept.
    yield 512, [('observe', time, 0, [flying('own')]) for time in (7., 7.1, 7.2, 7.4)] + [('perceived', 'seen', time, (time, 2., 3.), 5., 0) for time in (7.1, 7.2, 7.3, 7.45)] + [
        ('window', name, time) for name in ('own', 'seen') for time in (7.05, 7.15, 7.2, 7.3, 7.44, 7.5)]
    # A sighting so old that it has no slot any more, and one a hair before the border of a slot, with the twin a hair before one as well.
    yield 512, [('observe', 7., 0, [flying('own')]), *(('perceived', f'seen {time}', time, (1., 2., 3.), 5., 0) for time in (-2.5, -2.500001, -2.9, -3., -3.0001))]
    yield 512, [('observe', 7.49999999, 0, [flying('own')]), *(('perceived', f'seen {time}', time, (1., 2., 3.), 5., 0) for time in (7.49999999, 7.4999, -2., -2.00000001, -2.1, -2.5)),
                *(('window', f'seen {time}', end) for time in (7.49999999, -2., -2.5) for end in (7.4, 7.49999999, 7.5))]
    # Back in time, another epoch later, and the same epoch again (a picture of the twin always has a number for it).
    yield 512, [('observe', 5., 3, [flying('own')]), ('lease', ['own'], 3), ('observe', 5.5, 3, [flying('own')]), ('observe', 4., 3, [flying('own')]), ('observe', 4.5, 0, [flying('own')]),
                ('windows', ['own'], 5., 3), ('windows', ['own'], 5., 0), ('observe', 5., 3, [flying('own')])]
    # What a navigation filter accepted has a time of its own; what the simulation flies has the time of its state, whoever tells it.
    yield 512, [('observe', moment, 0, [
        flying('filter', derivation='observed', source='gnss', observation_time=seen, pose=dict(context='ekf', observation_time=accepted, position_ecef_m=(1., 2., moment))),
        flying('told', derivation='simulated', source='feed', observation_time=seen), flying('native', derivation='observed', source='native', observation_time=seen),
        flying('sensor', derivation='observed', source='adsb', observation_time=seen)])
        for moment, seen, accepted in ((7., None, 6.9), (7.2, 7.2, 6.9), (7.6, 7.2, 7.5), (8., 8., 7.4), (8.4, 6.4, 8.4))]
    # Selections run out while nothing is observed, by a clock that starts at nought.
    yield 512, [('clock', -50.), ('observe', 0, 0, []), ('lease', ['a', 'b'], 0), ('clock', 14.), ('lease', ['b', 'c'], 0), ('clock', 1.), ('lease', ['d'], 0), ('clock', 14.), ('lease', [], 0)]
    for start in (0, .5, 100., 1.8e9, 1.8e9 + .1, 3):  # the borders of the slots
        for off in (0, 1e-9, -1e-9, 4.9e-8, -4.9e-8, 5.1e-8, -5.1e-8, 1e-7, -1e-7, .25):
            yield 512, [('observe', start + k * .5 + off * (k % 2), 0, [flying('own')]) for k in range(1, 24)] + [('window', 'own', start + 11 + off), ('window', 'own', start + 11.5)]
    while True:
        yield rng.choice((512, 512, 1, 2, 3, 5, 0)), list(steps(rng))


def flying(name, **changes):
    return dict(entity_id=name, kind='uam', **changes)


def steps(rng):
    moment, epoch = rng.choice((0, 0., 100., 7, 1.8e9 + rng.random(), rng.uniform(0, 9e4))), rng.choice((0, 0, 1))
    pace = rng.choice(((.2,), (.5,), (.2, .3, .1), (1, 1.), (.5, 2.5, 5), (.25, 0., .7, 0), (.05,)))
    names = NAMES[:rng.choice((1, 2, 4, len(NAMES)))]
    habits = {name: habit(rng) for name in names}
    for _ in range(rng.choice((2, 5, 12, 40))):
        pick = rng.random()
        if pick < .6:
            shown = [dict(entity(rng, name, moment, habits[name])) for name in names if rng.random() < .93]
            if rng.random() < .03 and shown:
                shown.append(dict(rng.choice(shown)))  # the same name twice
            yield 'observe', moment, epoch, shown
            moment += rng.choice(pace)
            if rng.random() < .02:
                moment -= rng.choice((.3, 1, 60))
            if rng.random() < .02:
                epoch += 1
        elif pick < .72:
            yield perceived(rng, moment, epoch, names)
        elif pick < .82:
            yield 'window', rng.choice((*names, 'nobody')), moment - rng.choice((0, 0, .1, .2, .5, .6, 1, 3., 9.4, 12, -1))
        elif pick < .88:
            yield 'windows', rng.choices((*names, 'nobody'), k=rng.randrange(5)), moment - rng.choice((0, 0, .1, .5, 2)), rng.choice((epoch, epoch, epoch, epoch + 1, None))
        elif pick < .93:
            yield 'lease', rng.choices((*names, 'nobody'), k=rng.randrange(6)), rng.choice((epoch, epoch, epoch, epoch - 1, None))
        elif pick < .97:
            yield 'clock', rng.choice((.5, 7.5, 14.999, 15., 15.001))
        elif pick < .98:
            yield 'observe', rng.choice((math.nan, math.inf, -math.inf, None, 'now')), epoch, []
        elif names:
            habits[rng.choice(names)] = habit(rng)


def habit(rng):
    """How one object is shown from moment to moment: flown by the simulation, or followed by a sensor that is late or gone at times."""
    kind = rng.choice(KINDS)
    simulated = rng.random() < .5
    changes = {'kind': kind, 'continuity_id': rng.choice((0, 0, 1, 7)), 'provenance': rng.choice(('live', 'live', 'camera_ai')),
               'derivation': 'simulated' if simulated and rng.random() < .8 else rng.choice(('observed', 'observed', 'estimated', 'propagated')),
               'source': rng.choice(('scenario', 'simulation', 'native')) if simulated else rng.choice(('adsb', 'perception', 'gnss'))}
    return changes, rng.random() < .4, rng.random() < .4, rng.choice((0, 0, .2, .9, 1., 1.05, 2.))


def entity(rng, name, moment, ways):
    changes, posed, estimated, late = ways
    row = dict(changes, entity_id=name, state_time=moment, observation_time=moment - late, position_ecef_m=position(rng))
    if posed:
        row['pose'] = dict(context=rng.choice(('ekf', 'ekf', 'ekf', 'ekf', 'ekf', 'ekf', 'gnss')), observation_time=moment - late - rng.choice((0, 0, 0, .1)), position_ecef_m=position(rng))
    if estimated:
        row['estimation'] = dict(observation_age_s=rng.choice((0, .2, .5, 1, 1., 1.0001, 3, math.nan)) if rng.random() < .3 else .2,
                                 horizontal_sigma_m=rng.choice((3, 2.5, .01, .0099, 0, -1, math.nan, math.inf, None, 40.)))
    if rng.random() < .04:
        row['discontinuity'] = True
    if rng.random() < .08:
        row['quality'] = rng.choice(('stale', 'frozen', 'unavailable', 'invalid', 'degraded'))
    if rng.random() < .15:
        row['valid_until'] = rng.choice((moment, moment - .001, moment - 5, moment + 3, math.nan))
    if rng.random() < .1:
        row['state_time'] = rng.choice((moment - 1, moment - 1.001, moment + 1.5, moment - .3, math.nan))
    if rng.random() < .08:
        time = rng.choice((None, math.nan, math.inf, 'x', moment - .2, moment - .2, int(moment) if math.isfinite(moment) else 0, moment - 30))
        row['observation_time'] = time
        if posed:
            row['pose'] = dict(row['pose'], observation_time=time)
    if rng.random() < .02:
        row['continuity_id'] = row['continuity_id'] + 1
    return row


def position(rng):
    if rng.random() < .04:
        return rng.choice(((1., 2.), (), (1., math.nan, 3.), (1., 2., math.inf), (1., None, 3.), (1., 2., 3., 4.), [1., 2., '3']))
    if rng.random() < .1:
        return (6378137, rng.randrange(-900, 900), 0)
    return (6378137. + rng.gauss(0, 50), rng.uniform(-9e3, 9e3), rng.uniform(-9e3, 9e3))


def perceived(rng, moment, epoch, names):
    context = rng.choice(((), (), (1, 'perception', 'camera_ai', None), (1, 'perception', 'camera_ai', None), (2, 'perception', 'camera_ai', None),
                          ('injected', 'own'), ('injected', 'a'), (0, 'adsb', 'live', None), (0, 'scenario', 'live', None), (0, 'scenario', 'live', 'ekf')))
    time = moment + rng.choice((0, 0., .2, .5, -.2, -.5, -1, -3, 1, 1.5, 1.9, 2., 2.1, -9.9, -10, -10.1, -10.5, rng.uniform(-11, 3)))
    if rng.random() < .05:
        time = rng.choice((math.nan, math.inf, None, 'x'))
    return ('perceived', rng.choice(names), time, position(rng), rng.choice((12., 12, .001, 0, -3., math.nan, 500.)),
            rng.choice((epoch, epoch, epoch, epoch, epoch + 1, None)), context,
            rng.choice(('camera_detection_estimate', 'camera_detection_estimate', 'injected_test_state', '카메라')))


def run(case):
    try:
        return played(case)
    except TypeError:  # Python names the operator that failed, the C++ module the argument
        return 'TypeError'


def played(case):
    from types import SimpleNamespace
    from data.simulation.risk_history import RiskHistory
    from engine.contracts.live import DisplayObservation, TwinEntity
    max_entities, todo = case
    clock, answers = [50.], []
    history = RiskHistory(clock=lambda: clock[0], **({} if max_entities is None else {'max_entities': max_entities}))

    def made(row, moment):
        if not isinstance(row, dict):
            return row
        row = dict(row)
        pose, estimation = row.pop('pose', None), row.pop('estimation', None)
        name = row.pop('entity_id')
        fields = dict(velocity_ecef_mps=None, latitude_deg=37.5, longitude_deg=127., altitude_m=300., heading_deg=None, state_time=moment, observation_time=moment,
                      received_time=0., orbit_epoch=None, derivation='simulated', quality='nominal', source='scenario', model_id='m', visual_asset_id='v',
                      position_ecef_m=(6378137., 1., 2.))
        fields.update(row)
        if pose:
            fields['display_observation'] = DisplayObservation(time=0., clock='c', velocity_ecef_mps=(0., 0., 0.), heading_deg=None, pitch_deg=None, roll_deg=None,
                                                               tilt_deg=None, rotor_radps=None, **pose)
        return TwinEntity(name, name, **fields, estimation=SimpleNamespace(**estimation) if estimation else None)

    for name, *arguments in todo:
        if name == 'clock':
            clock[0] += arguments[0]
        elif name == 'observe':
            moment, epoch, rows = arguments
            entities = rows and [made(row, moment) for row in rows]
            history.observe(SimpleNamespace(state_time=moment, epoch=epoch, sequence=1, entities=tuple(entities) if entities is not None else None))
        elif name == 'perceived':
            who, moment, place, sigma, epoch, *words = arguments
            answers.append(history.observe_perceived(who, moment, place, sigma, epoch=epoch, **dict(zip(('context', 'basis'), words))))
        elif name == 'lease':
            history.lease(arguments[0], epoch=arguments[1])
        elif name == 'window':
            answers.append([shown(row) for row in history.window(*arguments)])
        elif name == 'windows':
            answers.append([(key, [shown(row) for row in rows]) for key, rows in history.windows(*arguments).items()])
        answers.append(picture(history))
    return answers


def shown(row):
    return row if row is None else (row.time, row.position_ecef_m, row.sigma_m, row.covariance_basis, row.basis, row.age_steps)


def picture(history):
    tracks = [(name, track.context, track.first_time, track.last_token, [(slot, [shown(row) for row in rows]) for slot, rows in track.samples.items()])
              for name, track in history.entries.items()]
    return tracks, list(history._leases.items()), history.epoch, history.generation, history.last_time, history.max_entities
