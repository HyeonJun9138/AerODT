"""A day drawn by lot, another one for every number: `drawn-1`, `drawn-2` and so on. `drawn` alone is number 0.

Drawn are the plan (the example or the operator's day, how many aircraft, from which hour on, flights moved or taken out), the rules of
all four charts within their limits, whether flight models, operators and ground robots take part, buildings and hills, the way
the clock is moved, pads and stands that close and open again, crews who fly by hand, and a day put back to its beginning. The other
days say what they are for. This one is for what nobody thought of. A day that stops with an error has to stop with the same one at the
same moment in both programs.
"""
import importlib.util
import itertools
import math
from pathlib import Path
import random

NUMBER = globals().get('NUMBER', 0)  # day.py puts it here before this file runs
dice = random.Random(f'drawn day {NUMBER}')  # a text as the seed gives the same numbers in every Python


def chance(share):
    return dice.random() < share


SCHEDULE = 'real' if chance(.65) else 'example'
PHYSICAL = chance(.35)
OPERATORS = chance(.85)
GROUND_CONTROL = chance(.9)
CLOCK = 'advance' if chance(.3) else 'playback'
FLEET = dice.choice((8, 16, 24, 40) if PHYSICAL else (12, 24, 48, 107))
MINUTES = dice.choice((4, 6, 8, 12) if PHYSICAL else (10, 15, 25, 40))
FROM_S = dice.choice((None, None, None, 25200., 27000., 32400., 43200., 61200., 72000.))  # the hour the operator's day begins at
RESET_S = 60.*dice.randrange(1, 4) if chance(.08) else 0.
CREWS = dice.randrange(1, 4) if chance(.3) else 0
ROOFS, HILLS = chance(.35), chance(.35)
MOVED, LEFT_OUT = (.25 if chance(.4) else 0.), (.08 if chance(.25) else 0.)  # shares of the flights
CLOSES_EVERY_S = dice.choice((0., 0., 45., 120.)) if OPERATORS else 0.
# Rules that the old program shows and never reads; the new one has them no longer.
UNREAD = {('airline', 'turnaround_scale'), ('airline', 'departure_lead_s'), ('vertiport', 'alighting_min_s'), ('vertiport', 'turnaround_scale')}
WILD_RULES = dice.choice((0., .15, .4))  # the share of the rules that are not as delivered
LOOKS_BACK = chance(.3)  # compares too what somebody kept of a hold, a seat, an instruction or a permit since the last block
TIMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s')

wall, closed, crews = {'now': 0.}, {}, []


def __getattr__(name):
    """The rules need the charts of the program, which only the two programs can read, not the one that compares them."""
    if name != 'POLICY' or not WILD_RULES:
        raise AttributeError(name)
    from engine.simulation import decision_policy
    lot, rules = random.Random(f'rules {NUMBER}'), {}
    for chart, parameters in (('psu', decision_policy.PSU_PARAMETERS), ('pilot', decision_policy.PILOT_PARAMETERS),
                              ('airline', decision_policy.AIRLINE_PARAMETERS), ('vertiport', decision_policy.VERTIPORT_PARAMETERS)):
        for parameter in sorted(parameters, key=lambda row: row['id']):
            if (chart, parameter['id']) in UNREAD:
                continue
            wanted, value = lot.random() < WILD_RULES*(.35 if chart == 'pilot' else 1.), drawn(lot, parameter)
            if wanted and not parameter.get('source'):
                rules.setdefault(chart, {})[parameter['id']] = value
    if OPERATORS:
        rules.get('psu', {}).pop('assign_gate_after_touchdown', None)  # with operators the old program stops at such a gate
    if CREWS and not PHYSICAL:
        rules.setdefault('psu', {})['predictive_arrivals'] = False  # nobody predicts an arrival then, and a hand-flown one would wait for ever
    return rules


def drawn(lot, parameter):
    way = lot.random()
    if parameter.get('kind') == 'toggle':
        return not parameter['default']
    if parameter.get('kind') == 'choice':
        return lot.choice(sorted(parameter['choices']))
    least = 10 if parameter['id'] == 'reverse_margin_m' else parameter['min']  # the reference still allows 0, which nobody can fly
    low, high, step = least, parameter['max'], parameter.get('step') or 1
    if way < .15:
        return lot.choice((low, high))
    if way < .7:  # not far from what is delivered
        low, high = max(low, parameter['default']*.5), min(high, parameter['default']*2.)
    return min(parameter['max'], max(least, round(lot.uniform(low, high)/step)*step))


def given(arguments):
    from engine.contracts import pilot_psu
    from engine.simulation import manual_procedure, manual_takeover
    numbers = itertools.count(1)
    for module in (pilot_psu, manual_procedure, manual_takeover):
        module.new_message_id = lambda prefix: f'{prefix}-{next(numbers):06d}'

    class Wall:
        monotonic = staticmethod(lambda: wall['now'])
    manual_procedure.time = Wall
    arguments['schedule'] = plan(arguments['schedule'], arguments['vertiports'])
    if ROOFS:
        from models.operations_buildings import OperationsBuildings
        arguments['obstacles'] = OperationsBuildings(Path('data/simulation/operations_buildings.zip').resolve(), arguments['vertiports'])
    if HILLS:
        arguments['elevation'] = lambda longitude, latitude: (30.+18.*math.sin(longitude*431.)*math.cos(latitude*389.), 1.)
    return arguments


def plan(schedule, ports):
    """Fewer aircraft, from a later hour on, some flights earlier or later, some not at all."""
    lot = random.Random(f'plan {NUMBER}')
    opens = schedule['window']['start_s'] if FROM_S is None or SCHEDULE == 'example' else FROM_S
    rows = {row['flight_id']: row for row in schedule['flights'] if row['off_block_s'] >= opens or FROM_S is None}
    for name in sorted(rows):
        if lot.random() < LEFT_OUT:
            del rows[name]
        elif lot.random() < MOVED:
            later = lot.choice((-240, -90, 60, 300, 900))
            if rows[name]['off_block_s']+later >= opens:
                rows[name] = dict(rows[name], **{key: rows[name][key]+later for key in TIMES if rows[name].get(key) is not None})
    layouts, fleet, taken = {port['id']: port.get('layout') or {} for port in ports}, [], set()
    for aircraft in schedule['aircraft']:
        own = sorted((rows[name] for name in aircraft['flights'] if name in rows), key=lambda row: (row['off_block_s'], row['flight_id']))
        if own:
            fleet.append((aircraft, own))
    first = sorted(fleet, key=lambda entry: (entry[1][0]['off_block_s'], entry[0]['aircraft_id']))[:FLEET]
    names = {aircraft['aircraft_id'] for aircraft, _ in first}
    kept, moved = [], {}
    for aircraft, own in fleet:
        if aircraft['aircraft_id'] not in names:
            continue
        home, stand = own[0]['origin'], own[0]['departure_stand']
        if (home, stand) in taken or own[0]['flight_id'] != aircraft['flights'][0]:  # it stands where its first flight leaves from
            free = [gate['id'] for gate in layouts[home].get('gates', ()) if (home, gate['id']) not in taken]
            stand = stand if stand in free or not free else free[0]
        if sum(port == home for port, _ in taken) >= len(layouts[home].get('gates', ())):
            continue  # no gate is left for it
        taken.add((home, stand))
        kept.append(dict(aircraft, home=home, stand=stand, first_off_block_s=own[0]['off_block_s'], flights=[row['flight_id'] for row in own]))
        moved.update({row['flight_id']: row for row in own})
        moved[own[0]['flight_id']] = dict(own[0], departure_stand=stand)
    kept, moved = with_room(kept, moved, {name: len(layout.get('gates', ())) for name, layout in layouts.items()})
    return dict(schedule, aircraft=kept, flights=[moved[row['flight_id']] for row in schedule['flights'] if row['flight_id'] in moved],
                window=dict(schedule['window'], start_s=int(opens)))


def with_room(fleet, rows, gates):
    """Last flights left out until every port ends the day with no more aircraft than it has gates."""
    flown = {aircraft['aircraft_id']: list(aircraft['flights']) for aircraft in fleet}
    while True:
        last = {name: rows[flights[-1]] for name, flights in flown.items() if flights}
        ends = [last[aircraft['aircraft_id']]['destination'] if aircraft['aircraft_id'] in last else aircraft['home'] for aircraft in fleet]
        full = next((port for port in sorted(set(ends)) if port in gates and ends.count(port) > gates[port]), None)
        if full is None:
            break
        late = [(row['off_block_s'], name) for name, row in last.items() if row['destination'] == full]
        if not late:
            break
        flown[max(late)[1]].pop()
    fleet = [dict(aircraft, flights=flown[aircraft['aircraft_id']]) for aircraft in fleet if flown[aircraft['aircraft_id']]]
    named = {name for aircraft in fleet for name in aircraft['flights']}
    return fleet, {name: row for name, row in rows.items() if name in named}


def careful():
    spec = importlib.util.spec_from_file_location('day_by_hand', Path(__file__).with_name('by_hand.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.Hand


def begin(engine):
    """The crews, and the lots of the way. Again when the day is put back to its beginning."""
    crews.clear()
    closed.clear()
    due = sorted((row['off_block_s'], row['flight_id'], row['aircraft_id']) for row in engine.flights.values() if row['off_block_s'] >= engine.time_s+60.)
    names = [name for name in dict.fromkeys(name for _, _, name in due) if engine.aircraft[name].flight or engine.aircraft[name].flights]
    crews.extend(careful()(engine, name) for name in names[:CREWS])
    begin.lot, begin.closes, begin.engine, begin.last = random.Random(f'way {NUMBER}'), engine.time_s+CLOSES_EVERY_S, engine, engine.time_s


def act(engine, now, note):
    if getattr(begin, 'engine', None) is not engine or now < begin.last:
        begin(engine)
    wall['now'], begin.last = now, now
    for crew in crews:
        try:
            crew.fly(now, lambda *told, name=crew.name: note(name, *told))
        except (ValueError, KeyError) as error:  # refused: he looks on from now on
            note(crew.name, type(error).__name__, str(error))
            crews.remove(crew)
            break
    if CLOSES_EVERY_S:
        doors(engine, now, note)


def doors(engine, now, note):
    """A pad or a stand closes for a while. The last one of a port stays open."""
    operators, lot = engine.vertiport_operators, begin.lot
    for (port, kind, name), until in list(closed.items()):
        if now >= until:
            del closed[port, kind, name]
            operators.set_operational_state(port, kind, name, 'available', now_s=now)
    if now < begin.closes:
        return
    begin.closes = now+CLOSES_EVERY_S*lot.uniform(.5, 1.5)
    port, kind = lot.choice(sorted(engine._vertiports)), lot.choice(('fato', 'stand', 'stand'))
    names = [name for name in operators.resource_ids(port, kind) if (port, kind, name) not in closed]
    if len(names) > 1:
        name = lot.choice(sorted(names))
        closed[port, kind, name] = now+lot.uniform(30., 900.)
        operators.set_operational_state(port, kind, name, 'closed', now_s=now)
        note('closed', port, kind, name)
