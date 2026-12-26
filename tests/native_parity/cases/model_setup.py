"""engine/live_twin/domains/aircraft/model_setup.py: the model of a kind of object, and the complete policy of the operator."""
MODELS = [{'model_id': 'constant_velocity_v1', 'label': '등속 외삽', 'turn': False},
          {'model_id': 'coordinated_turn_v1', 'turn': True, 'max_turn_rate_dps': 3.0, 'turn_blend': .6, 'max_climb_mps': 90},
          {'model_id': '', 'label': 'no name'}, {'label': 'no id'}, {'model_id': None}, {'model_id': 'constant_velocity_v1', 'second': 1},
          {'model_id': 7, 'number': True}, {'model_id': 7.0, 'other': 1}, {'model_id': True, 'yes': 1}]
IDS = (None, 'constant_velocity_v1', 'coordinated_turn_v1', 'gone_v1', '', 7, 7.0, 1, True)
PARTS = {'enabled': (True, False, 0), 'model': IDS, 'prediction': (True, False), 'prediction_seconds': (15, 30., 0), 'prediction_model': IDS,
         'uam_prediction': (True, False), 'uam_prediction_seconds': (60, 12.5), 'uam_prediction_model': IDS, 'extra': ([1, {'a': None}], 'x')}


def cases(rng, count):
    while True:
        base = {'max_speed_mps': 450, 'model_id': rng.choice(IDS), 'visual_asset_id': rng.choice(('amvlab_a320', '')), 'correction_seconds': 3}
        for name in ('model_id', 'visual_asset_id'):
            if rng.random() < .2:
                del base[name]
        definitions = {'aircraft': base, 'satellite': {'model_id': 'sgp4_v1'}, 'uam': {'visual_asset_id': 'kp2a'}}
        if rng.random() < .9:
            definitions['aircraft_models'] = rng.choice((None, [], rng.sample(MODELS, rng.randrange(1, len(MODELS) + 1)),
                                                         rng.sample(MODELS, rng.randrange(1, len(MODELS) + 1))))
        if rng.random() < .05:
            del definitions['aircraft']
        given = rng.choice((None, {}, *({name: rng.choice(PARTS[name]) for name in rng.sample(list(PARTS), rng.randrange(1, 9))} for _ in range(4))))
        yield definitions, rng.choice(IDS), rng.choice(('aircraft', 'satellite', 'uam', 'ship')), given, rng.random() < .5


def run(case):
    from engine.live_twin.domains.aircraft import model_setup
    definitions, model_id, kind, given, asked = case
    answers = [model_setup.load_definitions(), model_setup.DEFAULT_ESTIMATION, model_setup.estimation_policy(),
               model_setup.estimation_policy((lambda: given) if asked else given), model_setup.aircraft_models(definitions)]
    for ask in (lambda: model_setup.aircraft_model(definitions, model_id), lambda: model_setup.aircraft_model(definitions),
                lambda: model_setup.select_model(kind, definitions)):
        try:
            answers.append(ask())
        except KeyError as error:
            answers.append(error.args)
    return answers
