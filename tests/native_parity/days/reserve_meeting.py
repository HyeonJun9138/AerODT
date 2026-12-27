"""Departures meet a crowd that arrives at the same vertiports, drawn by lot: `reserve_meeting-1`, `reserve_meeting-2` and so on.

They wait on the pad for somebody who is in the air already, or on their stand for an arrival that will need their pad. From `-20` on the
crowd flies to vertiports whose pads serve both, from `-40` on nobody's charge runs low, from `-60` on
they also fly between real buildings, where an arrival turns to its bay on the way down. `-101` to `-107` are the first one with one of the rules switched off that this depends on.
"""
import random

from day import day_file
import reserve_day
from reserve_day import drain, meet

NUMBER = globals().get('NUMBER', 1)  # day.py puts it here before this file runs
OFF = {101: ('pilot', 'traffic_avoidance', False), 102: ('pilot', 'pilot_self_hold', False), 103: ('psu', 'terminal_separation', False),
       104: ('psu', 'predictive_arrivals', False), 105: ('psu', 'assign_gate_after_touchdown', False),
       106: ('psu', 'arrival_sequence_policy', 'eta'), 107: ('psu', 'arrival_sequence_policy', 'reserve')}
dice = random.Random(f'reserve meeting {1 if NUMBER in OFF else NUMBER}')

SHARED, CALM, SURVEYED = 20 <= NUMBER < 40, 40 <= NUMBER < 100, 60 <= NUMBER < 100
SCHEDULE = 'example' if NUMBER % 3 or NUMBER in OFF or SHARED else 'real'
if SURVEYED:
    SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 40
PORTS = tuple(dice.sample(('VP001', 'VP002', 'VP009', 'VP011', 'VP012', 'VP013', 'VP014', 'VP015', 'VP016', 'VP017'), 3))
if SHARED:
    PORTS = ('VP015', 'VP011', PORTS[0])[:dice.choice((1, 2, 3))]
SPACING_S, LEAVES_S, TOGETHER = dice.choice((30., 60., 90.)), dice.choice((240., 420., 600.)), dice.choice((1, 1, 2))
CHARGES = tuple(dice.choice((None, None, 40., 34., 31., 28., 25., 22., 18.)) for _ in range(dice.randrange(4, 9)))
POLICY = {'psu': {'entry_spacing_s': dice.choice((60., 60., 90., 150.)), 'fato_landing_separation_s': dice.choice((45., 60., 90.)),
                  'departure_fato_reserve_ratio': dice.choice((0., .5, 1.)), 'approach_capacity': dice.choice((1., 3., 6.))},
          'pilot': {'arrival_request_lead_s': dice.choice((180., 420., 900.))}}
if SHARED:
    CHARGES = tuple(dice.choice((None, None, None, 44., 41., 38., 36., 34., 32., 30.)) for _ in range(9))
    POLICY['psu']['approach_capacity'] = dice.choice((6., 12.))
if CALM:
    CHARGES, SPACING_S = (None,), dice.choice((20., 30., 45.))
if NUMBER in OFF:
    group, name, value = OFF[NUMBER]
    POLICY[group][name] = value
MUST_HAPPEN = ('takeoff', *{
    1: ('touchdown', 'entry_merge', 'arrival_fix', 'approach_crossing', 'route_crossing', 'shared_leg', 'climb_merge'),
    2: ('touchdown', 'pad_merge', 'entry_merge'),
    25: ('touchdown', 'reserve_arrival_priority', 'arrival_wait_budget', 'arrival_on_approach', 'too late to climb away before an arrival',
         'leaves a pad that is needed'),
    60: ('touchdown', 'leaves before an arrival comes back from its bay',),
}.get(NUMBER, ()))
drained, passing = {}, set()


def given(arguments):
    drained.clear(), passing.clear()
    meet(arguments, PORTS, SPACING_S, LEAVES_S, TOGETHER)
    arguments['pilots'].policy = dict(arguments['pilots'].policy or {}, **POLICY['pilot'])
    return day_file('surveyed').given(arguments) if SURVEYED else arguments


def act(engine, now, note):
    drain(engine, CHARGES, drained, note)
    if CALM:  # the gap behind an arrival is open for a second or two
        passing.update(reserve_day.leaves_nevertheless(engine))


def seen(engine):
    yield from reserve_day.seen(engine)
    yield from passing
    passing.clear()
