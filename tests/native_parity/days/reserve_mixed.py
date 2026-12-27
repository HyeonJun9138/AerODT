"""Departures meet arrivals as in `reserve_meeting` while everything of `reserve_drawn` happens, drawn by lot: `reserve_mixed-1` and so on.

Wind, closed pads, refused pads, a day put back to its beginning, and separation settings on and off. In some lots a crew flies one of the
departures by hand out of the crowd, the pilots keep other distances and times than the usual ones, or the buildings are real ones.
"""
import random

from day import day_file
import reserve_day
from reserve_day import meet

NUMBER = globals().get('NUMBER', 1)  # day.py puts it here before this file runs
drawn = day_file(f'reserve_drawn-{1000+NUMBER}')
dice = random.Random(f'reserve mixed {NUMBER}')


def chance(share):
    return dice.random() < share


SURVEYED = chance(.3)
SCHEDULE = 'real' if SURVEYED else drawn.SCHEDULE
PHYSICAL, LOOKS_BACK, CLOCK, MINUTES, RESET_S = True, True, drawn.CLOCK, drawn.MINUTES, drawn.RESET_S
PORTS = ('VP015', 'VP011', drawn.PORTS[0]) if chance(.4) else drawn.PORTS[:3]  # the first two have pads that serve both
SPACING_S, LEAVES_S, TOGETHER = dice.choice((20., 30., 60., 90.)), dice.choice((240., 420., 600.)), dice.choice((1, 1, 2))
CHARGES = tuple(dice.choice((None, None, None, 44., 40., 36., 34., 32., 30., 26., 20.)) for _ in range(8))
BY_HAND = chance(.4)
PILOT = dict(traffic_vertical_m=dice.choice((45., 45., 30., 60.)), traffic_lookahead_s=dice.choice((35., 35., 20., 60.)),
             traffic_clear_s=dice.choice((8., 8., 4.)), approach_horizontal_speed_mps=dice.choice((10., 10., 8.)), traffic_avoidance=chance(.95))
POLICY = {'psu': dict(drawn.POLICY['psu'], predictive_arrivals=chance(.93), assign_gate_after_touchdown=chance(.9)),
          'pilot': dict(drawn.POLICY['pilot'], **PILOT)}
MUST_HAPPEN = ('takeoff', *(('somebody flies by hand',) if BY_HAND else ()))


def given(arguments):
    drawn.SCHEDULE, drawn.POLICY, drawn.CHARGES, drawn.CREWS = SCHEDULE, POLICY, CHARGES, BY_HAND or drawn.CREWS
    drawn.rush = drawn.earliest = lambda day, *_: meet(day, PORTS, SPACING_S, LEAVES_S, TOGETHER)
    arguments = drawn.given(arguments)
    return day_file('surveyed').given(arguments) if SURVEYED else arguments


def act(engine, now, note):
    fresh = drawn.way.get('engine') is not engine or now < drawn.way['last']
    drawn.act(engine, now, note)
    if fresh and BY_HAND:  # the crew asks for it at the next look
        leaving = [flight for flight in engine.flights.values() if flight['origin'] in PORTS]
        drawn.way['changed'].add(min(leaving, key=lambda flight: (flight['off_block_s'], flight['flight_id']))['aircraft_id'])


def seen(engine):
    yield from reserve_day.seen(engine)
    if any(aircraft.external and aircraft.airborne for aircraft in engine.aircraft.values()):
        yield 'somebody flies by hand'
