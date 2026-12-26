"""engine/contracts/vertiport_resources.py: what a vertiport operator reports about its pads, stands and chargers.

A count given as text, as a fraction or as True is held as the whole number it is read as. The Python classes kept what
they were given and only made it whole in the message, so for such counts the messages are compared (`odd`).
"""
import copy
import json
import math
import pickle


WRONG_IN_A_STATE = {
    'resource_id': ('', None), 'resource_type': ('gate', '', None, 'FATO'), 'operational_state': ('open', None, ''),
    'revision': (-1, True, False, -1.5, 'x', None)}
WRONG_IN_A_REPORT = {
    'schema_version': (2, 0, None, 'x'), 'vertiport_id': ('', None), 'operator_id': ('', None), 'sequence': (0, -3, True, None, 'x', .5),
    'observed_s': (math.nan, math.inf, None, 'x', '4.5', 1e6), 'valid_until_s': (math.nan, -math.inf, None, -1., 'x')}


def cases(rng, count):
    # Every wrong value once, so that a short run has seen them all.
    for name, values in WRONG_IN_A_STATE.items():
        for value in values:
            yield 'state', {**state(rng, 1), name: value}
    for name, values in WRONG_IN_A_REPORT.items():
        for value in values:
            yield 'report', {**report(rng), name: value}, True
            yield 'report', {**report(rng), name: value}, False
    while True:
        yield rng.choice((whole, whole, whole, whole, broken, wire, odd))(rng)


def state(rng, index):
    kind = rng.choice(('fato', 'stand', 'stand', 'charger'))
    given = dict(resource_id=f'{kind[0].upper()}{index}', resource_type=kind)
    if rng.random() < .6:
        given.update(operational_state=rng.choice(('available', 'available', 'closed', 'maintenance', 'unknown')),
                     occupant_id=rng.choice((None, None, 'UAM0004', 'FPL000012', '')), reservation_id=rng.choice((None, 'FPL000031')),
                     revision=rng.choice((0, 1, 17)))
    return given


def report(rng):
    observed = rng.choice((0, 0., 23400.2, rng.uniform(0., 90000.)))
    given = dict(vertiport_id='VP001', operator_id='vertiport:VP001', sequence=rng.choice((1, 5, 900)), observed_s=observed,
                 valid_until_s=observed + rng.choice((0., 10., 10)), resources=[state(rng, index) for index in range(rng.choice((0, 1, 4, 28)))])
    if rng.random() < .3:
        given['schema_version'] = 1
    return given


def odd(rng):
    given = report(rng)
    given.update(sequence=rng.choice(('5', 7.9, 2., 3)), schema_version=rng.choice((1.5, '1', 1., True, 1)))
    for item in given['resources']:
        item['revision'] = rng.choice(('7', 3.7, 2., 12))
    return 'odd', given


def whole(rng):
    given = report(rng)
    asked = [(rng.choice(('fato', 'stand', 'charger', 'gate', None)), f'{rng.choice("FSC")}{rng.randrange(0, 30)}') for _ in range(6)]
    return 'whole', given, asked + [(item['resource_type'], item['resource_id']) for item in given['resources'][:2]]


def broken(rng):
    """One thing wrong, or everything missing."""
    given = report(rng)
    if rng.random() < .5:
        name = rng.choice(sorted(WRONG_IN_A_STATE))
        return 'state', {**state(rng, 1), name: rng.choice(WRONG_IN_A_STATE[name])}
    name = rng.choice((*sorted(WRONG_IN_A_REPORT), 'resources', 'nothing'))
    if name == 'nothing':
        return 'report', {}, True
    if name == 'resources':
        given['resources'] = [state(rng, 1), state(rng, 2)]
        given['resources'].append(dict(given['resources'][0], revision=9))
    else:
        given[name] = rng.choice(WRONG_IN_A_REPORT[name])
    return 'report', given, rng.random() < .5


def wire(rng):
    """The message as it arrives from another program."""
    given = {**report(rng), 'message_type': 'vertiport_resource_report', 'schema_version': 1}
    for item in given['resources']:
        item.setdefault('operational_state', 'available')
        item.setdefault('revision', 0)
        if rng.random() < .1:
            item['note'] = 'ignored'
    change = rng.random()
    if change < .1:
        given['message_type'] = rng.choice(('vertiport_report', None, ''))
    elif change < .2:
        del given['message_type']
    elif change < .25 and given['resources']:
        del given['resources'][0][rng.choice(sorted(given['resources'][0]))]
    elif change < .3:
        del given['resources']
    return 'wire', given


def run(case):
    from engine.contracts import vertiport_resources as module
    names = ('resource_id', 'resource_type', 'operational_state', 'occupant_id', 'reservation_id', 'revision')
    fields = ('vertiport_id', 'sequence', 'observed_s', 'valid_until_s', 'operator_id', 'schema_version')

    def shown(item):
        return item and (type(item).__name__, *(getattr(item, name) for name in names), item.usable, item.as_dict())

    def told(item):
        return (type(item).__name__, *(getattr(item, name) for name in fields), type(item.resources).__name__,
                [shown(one) for one in item.resources], item.as_dict(), json.dumps(item.as_dict()))

    kind, given, *more = case
    if kind == 'state':
        return shown(module.VertiportResourceState(**given))
    if kind == 'wire':
        made = module.VertiportResourceReport.from_dict(given)
        return told(made), made == module.VertiportResourceReport.from_dict(json.loads(json.dumps(made.as_dict())))
    if kind == 'report' and more[0]:
        return told(module.VertiportResourceReport.from_dict(given))
    resources = [module.VertiportResourceState(**item) for item in given['resources']]
    made = module.VertiportResourceReport(**dict(given, resources=tuple(resources)))
    if kind == 'odd':
        return made.as_dict(), [item.as_dict() for item in made.resources]
    if kind == 'report':
        return told(made)
    same = module.VertiportResourceReport(**dict(given, resources=list(resources)))
    later = module.VertiportResourceReport(**dict(given, resources=resources, sequence=given['sequence'] + 1))
    return (told(made), [shown(made.resource(*asked)) for asked in more[0]], made == same, made == later, made != same, made == made.as_dict(),
            hash(made) == hash(same), len({*resources, *resources}), repr(made), [one == resources[0] for one in resources],
            type(made).__module__, [(other == made, hash(other) == hash(made), told(other)) for other in
                                    (copy.copy(made), copy.deepcopy({'kept': [made]})['kept'][0], pickle.loads(pickle.dumps(made)))],
            [shown(other) for one in resources[:2] for other in (copy.copy(one), copy.deepcopy(one), pickle.loads(pickle.dumps(one)))],
            module.SCHEMA_VERSION, sorted(module.RESOURCE_TYPES), sorted(module.OPERATIONAL_STATES), type(module.RESOURCE_TYPES).__name__)
