"""solutions/aam/integrated_operations/stakeholders/psu_rulebook.py: rulebooks right and wrong, and what a seat answers."""
import copy
import math

SITUATIONS = {'departure_fato': ('ground_wait', 'other_fato', 'cancel'), 'arrival_entry': ('ground_wait', 'cancel'),
              'in_trail': ('ground_wait', 'air_hold', 'slow_down', 'reroute', 'change_level', 'cancel'),
              'crossing': ('ground_wait', 'air_hold', 'slow_down', 'reroute', 'change_level', 'cancel'),
              'arrival_fato': ('air_hold', 'ground_wait', 'slow_down', 'other_fato', 'divert', 'cancel'),
              'no_stand': ('air_hold', 'wait_on_fato', 'ground_wait', 'slow_down', 'divert', 'cancel'), 'late': ('carry_on', 'cancel')}
LIMITS = {'ground_wait': (30, 7200), 'air_hold': (20, 7200), 'wait_on_fato': (1, 90), 'slow_down': (2, 40), 'reroute': (30, 3600)}
FIELDS = {'needed_s': 7200, 'delay_s': 14400, 'held_s': 7200, 'ground_wait_s': 14400, 'reserve_s': 36000, 'passengers': 30, 'distance_km': 500, 'alternatives': 8, 'hour': 23,
          'landing_only_fato': 1}
OPS = ('>=', '>', '<', '<=')
ODD = (None, '', ' ', 0, 1, -1, 2.5, 1e300, True, False, 'x', math.nan, math.inf, 'otherwise', '가' * 80, '가' * 81, ' 역 ', 'request', 'distance', 'late')


def outcome(rng, situation, valid=True):
    actions = SITUATIONS[situation] if valid or rng.random() < .8 else tuple(LIMITS) + ('fly',)
    action = rng.choice(actions)
    then = {'action': action}
    if rng.random() < .6:
        low, high = LIMITS.get(action, (0, 10))
        then['limit'] = rng.choice((low, high, rng.uniform(low, high), rng.randint(low, high))) if valid or rng.random() < .8 else rng.choice((low - 1, high + 1, 'x', None))
    return then


def condition(rng, valid=True):
    field = rng.choice(tuple(FIELDS))
    high = FIELDS[field]
    if field == 'landing_only_fato' and (valid or rng.random() < .5):
        return {'field': field, 'op': rng.choice(('>=', '<')), 'value': 1}
    return {'field': field, 'op': rng.choice(OPS), 'value': rng.choice((0, high, rng.randint(0, high), rng.uniform(0, min(high, 200)), 60, 120))}


def rulebook(rng, valid=True):
    situations = {}
    for name in SITUATIONS:
        if rng.random() < .75:
            entry = situations[name] = {}
            if rng.random() < .85:
                entry['rules'] = [{**({'id': f'{rng.choice("abcdef")}{k}'} if rng.random() < .8 else {}), 'when': [condition(rng, valid) for _ in range(rng.randint(1, 3))],
                                   'then': outcome(rng, name, valid)} for k in range(rng.randint(0, 5))]
            if rng.random() < .7:
                entry['otherwise'] = outcome(rng, name, valid)
    book = {'name': rng.choice(('규칙', ' a ', 'x' * 80)), 'situations': situations}
    if rng.random() < .7:
        book['order'] = {'key': rng.choice(('request', 'passengers', 'distance')), 'window_s': rng.choice((0, 120, 1800, rng.uniform(0, 900)))}
    if rng.random() < .3:
        book.update(id='b1', created_at='2026-01-01', updated_at=None if rng.random() < .5 else 'z', more=1)
    return book


def context(rng):
    full = {field: rng.choice((0, high, rng.randint(0, high), rng.uniform(0, min(high, 200)), 60, 120)) for field, high in FIELDS.items()}
    return {k: v for k, v in full.items() if rng.random() < .85} | ({'needed_s': None} if rng.random() < .05 else {}) | {'levels': 2, 'airborne': True}


def places(value, path=()):
    yield path
    for key, item in value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ():
        yield from places(item, (*path, key))


def edited(raw, path, value, drop=False):
    raw = copy.deepcopy(raw)
    if not path:
        return value
    inside = raw
    for key in path[:-1]:
        inside = inside[key]
    if drop and isinstance(inside, dict):
        del inside[path[-1]]
    else:
        inside[path[-1]] = value
    return raw


def cases(rng, count):
    yield 'words', None
    for raw in (None, [], 'x', {}, {'name': 'n'}, {'name': None}, {'name': ''}, {'name': '가' * 81}, {'order': []}, {'order': [1]}, {'order': 'x'}, {'situations': [1]}, {'situations': []},
                {'situations': {'late': []}}, {'situations': {'late': [1]}}, {'situations': {'late': {'rules': [{}] * 9}}}, {'situations': {'late': {'rules': 'x'}}},
                {'situations': {'late': {'rules': [1]}}}, {'situations': {'late': {'rules': [], 'otherwise': 1}}}, {'situations': {'nothing': 1}}):
        yield 'validate', raw
    when = [{'field': 'needed_s', 'op': '>=', 'value': 0}]
    for rules in (8, 9):
        yield 'validate', {'name': 'n', 'situations': {'late': {'rules': [{'id': f'r{k}', 'when': rng.choice((None, [], 5)) if k == 7 else [], 'then': {'action': 'carry_on'}} for k in range(rules)]}}}
    book = {'name': 'n', 'order': {'key': 'distance', 'window_s': 5}, 'situations': {'no_stand': {'rules': [
        {'id': 'a', 'when': [*when, {'field': 'landing_only_fato', 'op': '>=', 'value': 1}], 'then': {'action': 'wait_on_fato', 'limit': 30}}, {'when': when, 'then': {'action': 'divert'}}],
        'otherwise': {'action': 'cancel'}}}}
    for path in places(book):
        for value in ODD:
            if path and path[-1] in ('key', 'field', 'op', 'action') and isinstance(value, (list, dict)):
                continue
            yield 'validate', edited(book, path, value)
        if path:
            yield 'validate', edited(book, path, None, drop=True)
    for name in ('r1', 'r2', 5, 2.5, True, 'b' * 24, 'b' * 25, '규' * 30, 'otherwise'):
        yield 'validate', edited(book, ('situations', 'no_stand', 'rules', 1, 'id'), name)
        yield 'validate', edited(edited(book, ('situations', 'no_stand', 'rules', 0, 'id'), 'b' * 24), ('situations', 'no_stand', 'rules', 1, 'id'), name)
    for value in ODD:
        for op in OPS:
            yield 'validate', edited(book, ('situations', 'no_stand', 'rules', 0, 'when', 1), {'field': 'landing_only_fato', 'op': op, 'value': value})
    while True:
        if rng.random() < .3:
            yield 'validate', rulebook(rng, valid=False)
        else:
            asked = []
            for _ in range(12):
                situation = rng.choice(tuple(SITUATIONS)) if rng.random() < .97 else 'nothing'
                asked.append((situation, context(rng), rng.choice(((), [], ('a0',), ['r1', 'r2'], ('otherwise',), (None, 'b1', 'r1')))))
            yield 'seat', (rulebook(rng), asked)


def run(case):
    from solutions.aam.integrated_operations.stakeholders import psu_rulebook as module
    name, given = case
    if name == 'validate':
        return module.validate(given)
    if name == 'words':
        return module.describe(), module.templates(), list(module.SITUATIONS)
    book, asked = given
    seat = module.RulebookSeat(book)
    answers = []
    for situation, context, refused in asked:
        tried = list(refused)
        while len(tried) < 14:
            answer = seat.decide(situation, context, refused if tried == list(refused) else tuple(tried))
            answers.append(answer)
            if answer is None:
                break
            tried.append(answer['rule'])
    return seat.rulebook, answers, seat.decide('late', {})
