"""A crowd of arrivals that run low, drawn by lot, another one for every number: `reserve_drawn-1`, `reserve_drawn-2` and so on.

Drawn are the plan (four vertiports of the example that a crowd flies to, or the first hour of the operator's day), the rules of the
order of landing and of the pads, the charges, when a flight loses its charge and whether it loses more later on, wind, pads that close
under a reported approach, pilots who refuse another pad, a crew that flies by hand and asks for the aircraft that has just been given
another pad, and a day put back to its beginning. The other days of this group are made for one rule each. This one is for all at once.
"""
import random

from day import day_file
from reserve_day import earliest, rush, seen  # noqa: F401 - day.py calls `seen`

NUMBER = globals().get('NUMBER', 0)  # day.py puts it here before this file runs
dice = random.Random(f'reserve day {NUMBER}')


def chance(share):
    return dice.random() < share


SCHEDULE = 'example' if chance(.6) else 'real'
PHYSICAL, LOOKS_BACK = True, True
CLOCK = 'advance' if chance(.2) else 'playback'
MINUTES = 40
FLEET = dice.choice((20, 28, 36))
PORTS = tuple(dice.sample(('VP001', 'VP002', 'VP009', 'VP011', 'VP012', 'VP013', 'VP014', 'VP015', 'VP016', 'VP017'), 4))
SPACING_S, TOGETHER = dice.choice((30., 60., 120.)), dice.choice((1, 1, 2, 3))
CHARGES = tuple(dice.choice((None, 46., 40., 36., 33., 30., 28., 26., 24., 22., 20., 17., 14.)) for _ in range(dice.randrange(4, 9)))
WAITS_S = tuple(dice.choice((0., 0., 15., 60., 150., 300.)) for _ in range(5))  # from the request to the loss
SECOND = dice.choice((0., 0., 2., 5.))  # percent it loses once more, a minute later
CLOSES, REFUSES = chance(.5), dice.choice((0., 0., .3))
CREWS = dice.choice((0, 0, 1))
RESET_S = 60.*dice.randrange(12, 26) if chance(.2) else 0.
WIND = dice.choice((None, (6., -5.), (-9., 3.)))
POLICY = {'psu': {'entry_spacing_s': dice.choice((60., 60., 150.)), 'fato_landing_separation_s': dice.choice((45., 60., 90., 150.)),
                  'departure_fato_reserve_ratio': dice.choice((0., .5, .5, 1.)), 'prediction_buffer_s': dice.choice((0., 12., 30.)),
                  'approach_headway_s': dice.choice((10., 30.)), 'approach_capacity': dice.choice((1., 3., 6.)),
                  'arrival_sequence_policy': dice.choice(('balanced', 'balanced', 'reserve', 'eta')),
                  'release_pad_at_touchdown': chance(.7), 'direct_approach': chance(.75), 'progressive_approach': chance(.85),
                  'assume_mixed_separated': chance(.85), 'assume_distinct_fatos_separated': chance(.75),
                  'terminal_separation': chance(.9), 'pad_clear_radius_m': dice.choice((25., 40.))},
          'pilot': {'arrival_request_lead_s': dice.choice((180., 420., 900.)), 'traffic_horizontal_m': dice.choice((120., 120., 180.)),
                    'pilot_self_hold': chance(.8)}}
MUST_HAPPEN = ('arrival_priority', 'touchdown')

way = {}


def begin(engine):
    way.update(engine=engine, last=engine.time_s, lost={}, more={}, shut={}, crews=[], asked=set(), told=set(), changed=set(), events=0,
               lot=random.Random(f'reserve way {NUMBER}'))


def given(arguments):
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    by_hand = day_file('by_hand')
    way.clear()
    way['hand'] = by_hand
    by_hand.given(arguments)
    if SCHEDULE == 'example':
        rush(arguments, PORTS, SPACING_S, TOGETHER)
    else:
        earliest(arguments, FLEET)
    lot = random.Random(f'reserve pilots {NUMBER}')

    class Doubtful(ScenarioPilots):
        def replace_arrival(self, aircraft_id, route):
            return lot.random() >= REFUSES and super().replace_arrival(aircraft_id, route)

    arguments['pilots'].policy = dict(arguments['pilots'].policy or {}, **POLICY['pilot'])
    if REFUSES:
        arguments['pilots'].__class__ = Doubtful
    return arguments


def lose(engine, now, note):
    """Little charge some time after the request, and for some still less a minute later."""
    lost, more = way['lost'], way['more']
    for aircraft in engine.aircraft.values():
        permit = aircraft.clearance
        if permit is None or not aircraft.airborne or permit.used_s is not None:
            continue
        owner = permit.flight_id
        if owner not in lost:
            lost[owner] = now+WAITS_S[len(lost) % len(WAITS_S)], CHARGES[len(lost) % len(CHARGES)]
        due, charge = lost[owner]
        if charge is not None and now >= due:
            lost[owner] = due, None
            if aircraft.energy.soc_pct > charge:
                aircraft.energy.soc_pct = charge
                more[owner] = now+60.
                note('drained', owner, charge)
        if SECOND and now >= more.get(owner, float('inf')):
            del more[owner]
            aircraft.energy.soc_pct = max(1., aircraft.energy.soc_pct-SECOND)


def doors(engine, now, note):
    """The pad under a reported arrival closes for a while, when it is not the last one of its port."""
    shut, operators = way['shut'], engine.vertiport_operators
    for pad, until in list(shut.items()):
        if until is not None and now >= until:
            shut[pad] = None
            operators.set_operational_state(pad[0], 'fato', pad[1], 'available', now_s=now)
    for aircraft in engine.aircraft.values():
        permit = aircraft.clearance
        if permit is None or not aircraft.airborne or permit.final_authorized_s or not engine.psu.reserve_priority.level(permit.flight_id):
            continue
        port, pad = permit.vertiport, permit.fato
        if (port, pad) in shut or len(shut) >= 10 or sum(p == port and until is not None for (p, _), until in shut.items()):
            continue
        if len(operators.resource_ids(port, 'fato')) > 1:
            shut[port, pad] = now+way['lot'].uniform(60., 400.)
            note('closed', port, pad, bool(operators.set_operational_state(port, 'fato', pad, 'closed', now_s=now)))


def visitor(engine, now, note):
    """Wants the aircraft that has just been given another pad: refused in the air, and tried again when it is parked."""
    from engine.simulation import manual_takeover
    way['changed'].update(event['aircraft_id'] for event in engine.events[way['events']:] if event['kind'] == 'arrival_reassigned')
    way['events'] = len(engine.events)
    for name in sorted(way['changed']-way['asked']):
        try:
            note('taken', name, manual_takeover.hand_over(engine, name))
            way['asked'].add(name)
            crew = way['hand'].Hand(engine, name)
            way['hand'].pilot = crew
            way['crews'].append(crew)
        except ValueError as error:
            if name not in way['told']:
                way['told'].add(name)
                note('not taken', name, str(error))
        if len(way['crews']) >= 2:
            break
    for crew in list(way['crews']):
        try:
            crew.fly(now, lambda *told, name=crew.name: note(name, *told))
        except (ValueError, KeyError) as error:
            note(crew.name, type(error).__name__, str(error))
            way['crews'].remove(crew)


def act(engine, now, note):
    if way.get('engine') is not engine or now < way['last']:
        begin(engine)
        if WIND:
            weather = {'version': 1, 'temperature_c': 12., 'pressure_hpa': 1013., 'wind_north_mps': WIND[0], 'wind_east_mps': WIND[1],
                       'rain_mm_h': 0., 'snow_water_mm_h': 0.}
            engine.pilots.set_departure_weather(weather, [aircraft.asset_id for aircraft in engine.aircraft.values()])
    way['last'] = now
    lose(engine, now, note)
    if CLOSES:
        doors(engine, now, note)
    if CREWS:
        visitor(engine, now, note)
