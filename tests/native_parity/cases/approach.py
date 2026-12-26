"""engine/simulation/landing_assist/approach.py: the times of an approach, its poses and its track."""

SETTINGS = ('course_deg', 'start_distance_m', 'start_height_m', 'start_speed_mps', 'decision_height_m', 'glide_end_m', 'glide_end_speed_mps',
            'hover_s', 'descent_mps', 'flare_height_m', 'flare_mps', 'after_s', 'wind_mps', 'wind_phase')
TIMES = ('glide_length_m', 'glide_s', 'reposition_s', 'decision_s', 'descent_start_s', 'touchdown_s', 'duration_s')


def cases(rng, count):
    yield {}, [0, 1, 40, 100], .05, 1.
    yield {'glide_end_speed_mps': 0.}, [1.], .05, 1.
    yield {'descent_mps': 0.}, [1.], .05, 1.
    yield {'flare_mps': 0.}, [1.], .05, 1.
    yield {'start_speed_mps': -2.5}, [1.], .05, 1.
    yield {}, [3.], 0., 1.
    for t in (0., 3.):  # no glide at all: only its first moment cannot be answered
        yield {'start_distance_m': 12., 'start_height_m': 30.}, [t], .05, None
    yield {'wind_mps': 3.}, ['flare', ('flare', .3), 'touchdown_s', ('touchdown_s', -1.0005e-6)], 1e-7, 'touchdown_s'  # a step that ends exactly there
    hop = {'start_distance_m': 6., 'start_height_m': 1.5, 'start_speed_mps': 4., 'decision_height_m': 1.2, 'glide_end_m': .5, 'glide_end_speed_mps': 9., 'hover_s': 0.,
           'descent_mps': 4., 'flare_height_m': 1., 'flare_mps': 2., 'wind_mps': 5., 'wind_phase': .3}
    yield hop, [.6 + .02 * k for k in range(12)], .05, .1  # so short that the wind still grows and already dies down
    while True:
        settings = {'course_deg': rng.choice((0, 0., 90., rng.uniform(-180, 180))), 'wind_phase': rng.uniform(0, 6.3),
                    'wind_mps': rng.choice((0, 0., -1., -.5, 3., rng.uniform(0, 9)))}
        if rng.random() < .4:
            settings.update(start_distance_m=rng.uniform(20, 900), start_height_m=rng.uniform(20, 160), start_speed_mps=rng.uniform(3, 60),
                            decision_height_m=rng.choice((3., 5., rng.uniform(4, 60))), glide_end_m=rng.uniform(.5, 60), glide_end_speed_mps=rng.uniform(.3, 9),
                            hover_s=rng.choice((0., rng.uniform(0, 9))), descent_mps=rng.uniform(.3, 4), flare_height_m=rng.uniform(1, 9),
                            flare_mps=rng.uniform(.1, 2), after_s=rng.choice((0., rng.uniform(0, 5))))
        # A text stands for the moment of that name: one phase ends and the next begins there.
        moments = [rng.choice((rng.uniform(-3, 90), rng.uniform(20, 75), rng.randrange(0, 80), 0, -1., 1e4, *TIMES[1:], 'flare',
                               (rng.choice(TIMES[1:]), rng.choice((-1e-6, 1e-6, -1e-7, -.05, .05, -.1, .1, -1.5, 1., -3e-7, 1e-13, -1e-13)))))
                   for _ in range(rng.randrange(1, 9))]
        yield settings, moments, rng.choice((.05, .05, .01, .2, 1, 1e-6, 40.)), rng.choice((None, 1., 1, .25, rng.uniform(.1, 30), 500.))


def refuses(item, name):
    """Whether a value stays as it was made."""
    try:
        setattr(item, name, None)
    except AttributeError:
        return True
    return False


def run(case):
    from engine.simulation.landing_assist.approach import ApproachProfile
    settings, moments, dt, step_s = case
    approach = ApproachProfile(**settings)
    if len(settings) > 10:  # by place as well
        approach = ApproachProfile(*(getattr(approach, name) for name in SETTINGS))
    if step_s == 'touchdown_s':
        step_s = approach.touchdown_s

    def named(moment):
        if moment == 'flare':  # where the slow end of the descent begins
            return approach.descent_start_s + max(approach.decision_height_m - approach.flare_height_m, 0.) / approach.descent_mps
        return getattr(approach, moment)
    answers = [refuses(approach, 'hover_s'), [getattr(approach, name) for name in (*SETTINGS, *TIMES)]]
    for moment in moments:
        if isinstance(moment, tuple):
            moment = named(moment[0]) + moment[1]
        elif isinstance(moment, str):
            moment = named(moment)
        answers.append((approach.phase(moment), approach.pose(moment) if dt == .05 else approach.pose(moment, dt), approach.position(moment)))
    if step_s is not None:
        answers.append([tuple(point) for point in (approach.path() if step_s == 1. else approach.path(step_s))])
    return answers
