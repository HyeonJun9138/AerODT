"""engine/simulation/uam_energy.py: what a flight draws from its battery, and the battery's account."""
import copy
import json
import math
from pathlib import Path

DEFINITION = Path('models/packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/energy.json')
PHASES = ('parked', 'gate_out', 'gate_in', 'takeoff', 'climb', 'cruise', 'descent', 'landing', 'hold', 'hold_exit', 'hold_return', 'manual', 'charge')
NUMBERS = ('soc_pct', 'used_kwh', 'charged_kwh', 'grid_kwh', 'deficit_kwh', 'power_kw', 'charge_power_kw', 'last_sample_s',
           'flight_start_used', 'flight_start_deficit', 'flight_start_charged', 'flight_start_grid')
CONNECTION = {'charger_id': 'C1', 'vertiport_id': 'VP1', 'longitude_deg': 127.01, 'latitude_deg': 37.51, 'altitude_m': 31.1,
              'port_forward_m': 0., 'port_right_m': .9, 'port_height_m': 1.25}


def pack_of(seats):
    pack = json.loads(DEFINITION.read_text(encoding='utf-8'))
    pack['capacity_kwh'] = pack['capacity_kwh_by_seats'][str(seats)]
    return pack


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 900 --call engine.simulation.uam_energy:demand_kw ...:BatteryState.discharge ...
    yield from ((name, arguments, named) for name, arguments, named in captured('uam_energy') if name != 'charge_step')
    packs = [pack_of(seats) for seats in (2, 4, 6)]
    for phase in PHASES:
        yield from (('demand_kw', (packs[1], phase, speed, climb, tilt, people), {}) for speed, climb, tilt, people in (
            (0, 0, 0, 0), (.05, 0., 90., 4), (math.nextafter(.05, 1), 3., 45, 2), (25., 3.0000001, 90, 4), (66.9, -4., 90., 1), (300., 9., 120., 40),
            (25., 0., -20., 4), (-3., 0., 90., 4), (math.nan, 0., 90., 4), (40., math.nan, 90., 4), (40., 0., math.nan, 4)))
    for people in (0, 1, 2):  # an airframe that is much lighter without its passengers
        yield 'demand_kw', (dict(packs[0], passenger_mass_kg=700.), 'hold', 0., 0., 0., people), {}
    yield 'demand_kw', ({}, 'parked', 0., 0., 0., 0), {}
    yield 'demand_kw', ({}, 'hold', 0., 0., 0., 0), {}
    yield 'demand_kw', ({key: value for key, value in packs[0].items() if key != 'auxiliary_kw'}, 'gate_in', 0., 0., 0., 0), {}
    yield 'demand_kw', (dict(packs[0], power_kw={'cruise': 100.}), 'hold', 0., 0., 0., 0), {}
    yield 'demand_kw', (dict(packs[0], power_kw={'hold': 300}), 'cruise', 40., 0., 60., 0), {}
    yield 'account', (packs[1], [])
    # Exactly half of the last shown digit.
    yield 'account', (dict(packs[0], capacity_kwh=.25), [
        ('set', 'power_kw', 3.0625), ('set', 'charge_power_kw', 5.0625), *(('set', name, 2.015625) for name in ('used_kwh', 'grid_kwh', 'deficit_kwh')),
        ('set', 'charged_kwh', 1.015625), ('set', 'soc_pct', 12.0625), ('set', 'soc_pct', 12.5)], 12.5)
    yield 'account', (packs[0], [('discharge', math.nan, 60.), ('discharge', 90., math.nan), ('charge', math.nan)], 30.)
    for soc in (-5, 0, 10., 10.0000001, 20., 20.0000001, 55, 100, 130., math.nan, None):
        yield 'account', (packs[0], [('charge', 0), ('discharge', 0., 0.), ('charge', 5.)], *(() if soc is None else (soc,)))
    yield 'account', (packs[0], [('discharge', -5., 60.), ('discharge', 90., -60.), ('discharge', 9e4, 3600.), ('charge', 60.), ('charge', -1)], 30.)
    while True:
        pack = rng.choice(packs)
        if rng.random() < .3:
            pack = dict(pack, charger_kw=rng.uniform(20, 900), low_pct=rng.uniform(5, 40), critical_pct=rng.uniform(1, 12))
        if rng.random() < .5:
            yield 'demand_kw', (pack, rng.choice(PHASES), rng.choice((0., rng.uniform(0, 3), rng.uniform(0, 80))), rng.gauss(0, 4),
                                rng.choice((0., 90., rng.uniform(-5, 95))), rng.randrange(0, 8)), {}
            continue
        steps, now = [], rng.uniform(2e4, 6e4)
        for _ in range(rng.randrange(1, 25)):
            now += rng.uniform(0, 60)
            steps.append(rng.choice((('discharge', rng.choice((rng.uniform(0, 400), rng.uniform(0, 9000))), rng.choice((.2, 1, rng.uniform(0, 200)))),
                                     ('discharge', rng.uniform(80, 330), .2), ('charge', rng.choice((.2, 1, rng.uniform(0, 900)))),
                                     ('set', rng.choice(NUMBERS), rng.uniform(0, 90)), ('depart', f'F{rng.randrange(9)}', now), ('arrive', now),
                                     ('connect', rng.random() < .8), ('warn', rng.choice(('low', 'critical', 'depleted'))),
                                     ('phase', rng.choice(PHASES), now), ('state', rng.choice(('charging', 'complete', 'unavailable'))), ('copy',))))
        yield 'account', (pack, steps, rng.choice((100, 100., rng.uniform(0, 100), rng.uniform(5, 25))))


def seen(battery):
    return ([getattr(battery, name) for name in NUMBERS], battery.charge_state, battery.connection, battery.parked_at, battery.flight_id,
            battery.last_phase, [name in battery.warned for name in ('low', 'critical', 'depleted', 'other')], battery.snapshot())


def account(uam_energy, pack, steps, *soc):
    """A battery through a day as the engine keeps it: attributes written from outside between the calls."""
    battery = uam_energy.BatteryState(pack, *soc)
    assert battery.profile is battery.profile and battery.profile == pack
    rows = [seen(battery)]
    for kind, *values in steps:
        if kind in ('discharge', 'charge'):
            assert getattr(battery, kind)(*values) is None
        elif kind == 'set':
            setattr(battery, *values)
        elif kind == 'depart':
            battery.flight_id, battery.last_sample_s, battery.last_phase, battery.connection, battery.parked_at = values[0], values[1], None, None, None
            battery.charge_state, battery.charge_power_kw = 'disconnected', 0.
            battery.flight_start_used, battery.flight_start_deficit = battery.used_kwh, battery.deficit_kwh
            battery.flight_start_charged, battery.flight_start_grid = battery.charged_kwh, battery.grid_kwh
            battery.warned = ()
        elif kind == 'arrive':
            battery.parked_at, battery.charge_state = values[0], 'connecting'
            battery.power_kw = battery.charge_power_kw = 0.
        elif kind == 'connect':
            battery.connection = dict(CONNECTION) if values[0] else None
        elif kind == 'warn':
            battery.warned = {*battery.warned, values[0]}
        elif kind == 'phase':
            battery.last_phase, battery.last_sample_s = values
        elif kind == 'state':
            battery.charge_state = values[0]
        elif kind == 'copy':  # another battery with the same history
            former, battery = battery, copy.deepcopy(battery)
            former.discharge(90., 60.)
        battery.charged_kwh += .25  # manual_takeover adds to it directly
        rows.append(seen(battery))
    return rows


def rebuilt(uam_energy, fields):
    battery = uam_energy.BatteryState(fields['profile'], fields['soc_pct'])
    for name, value in fields.items():
        if name == 'warned':
            battery.warned = set(value)
        elif name not in ('profile', 'soc_pct'):
            setattr(battery, name, value)
    battery.soc_pct = fields['soc_pct']
    return battery


def run(case):
    from engine.simulation import uam_energy
    name, arguments, *named = case
    if name == 'account':
        return account(uam_energy, *arguments)
    if name == 'demand_kw':
        return uam_energy.demand_kw(*arguments)
    battery, *rest = rebuild(tuple(arguments), BatteryState=lambda fields: rebuilt(uam_energy, fields))
    return getattr(battery, name.partition('.')[2])(*rest, **named[0]), seen(battery)
