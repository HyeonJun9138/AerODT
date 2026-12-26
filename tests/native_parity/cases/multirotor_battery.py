"""engine/dynamics/multirotor/battery.py: the pack through whole discharges, the table looked up at its ends and knots."""
import math

VOLOCITY = dict(packs=9, nominal_kwh=75., cells_series=108, parallel_strings=38, capacity_ah=187.18, cell_resistance_ohm=.015,
                cutoff_cell_v=3., design_soc_for_limits=.1, soc=[0., .05, .1, .2, .3, .4, .5, .6, .7, .8, .9, 1.],
                cell_ocv_v=[3., 3.3, 3.42, 3.53, 3.6, 3.65, 3.7, 3.76, 3.84, 3.93, 4.04, 4.17])
STATE = ('soc', 'energy_wh', 'charge_ah', 'current_a', 'power_w', 'voltage_v', 'cell_v', 'enabled')


def _pack(rng):
    if rng.random() < .4:
        return VOLOCITY
    # numpy adds an area in blocks of eight and halves it above 128 knots.
    knots = rng.choice((1, 2, 3, 8, 9, 10, 12, 17, 40, 129, 130, 137, 145, 200, 300))
    soc = sorted(rng.uniform(-.1, 1.1) for _ in range(knots))
    if rng.random() < .2 and knots > 2:
        soc[1] = soc[2]  # a step in the table
    return dict(cells_series=rng.choice((108, 108.9, 14)), parallel_strings=rng.choice((38, 7, 2.5)), capacity_ah=rng.uniform(1, 300),
                cell_resistance_ohm=rng.uniform(.001, .05), cutoff_cell_v=rng.choice((3, 3.3)), soc=soc,
                cell_ocv_v=sorted(rng.uniform(2.8, 4.2) for _ in range(knots)))


def _steps(rng, pack):
    for _ in range(rng.randrange(1, 40)):
        kind = rng.random()
        if kind < .1:
            yield 'reset', rng.choice((1., 1, 0., .5, -.2, 1.3, rng.random(), rng.choice(pack['soc'])))
        elif kind < .3:
            yield 'ocv', rng.choice((None, 0, 1, -.5, 2., math.nan, rng.random(), rng.choice(pack['soc'])))
        elif kind < .35:
            yield 'copy', rng.uniform(0, 3e4)
        else:
            yield 'draw', rng.choice((0., rng.uniform(0, 2e5), rng.uniform(0, 2e5), 1e9, -rng.uniform(0, 5e4))), rng.choice((.01, 1., 60., 1200.))


def cases(rng, count):
    draws = [('draw', 1.2e5, .01)]*3 + [('draw', 1.2e5, 60.)]*40
    yield VOLOCITY, draws
    yield VOLOCITY, [('reset', .001), ('draw', 1.2e5, 1.), ('draw', 1.2e5, 1.), ('draw', 0., 1.), ('draw', 5e6, 1.)]
    yield dict(VOLOCITY, cutoff_cell_v=2.5), [('reset', 5e-324), ('draw', 1.2e5, 1.), ('reset', 0.)]       # the smallest charge that is not empty
    yield VOLOCITY, [('draw', math.nan, 1.), ('draw', 1., 1.)]
    yield VOLOCITY, [('reset', math.nan), ('draw', 1., 1.)]
    yield VOLOCITY, [('set', 'soc', .4), ('ocv', None), ('draw', 1e5, 1.), ('set', 'soc', 0.), ('draw', 1e5, 1.)]
    for key in ('cells_series', 'parallel_strings', 'capacity_ah', 'cell_resistance_ohm', 'cutoff_cell_v', 'soc', 'cell_ocv_v'):
        yield {name: value for name, value in VOLOCITY.items() if name != key}, []
    yield dict(VOLOCITY, parallel_strings=0), []
    yield dict(VOLOCITY, capacity_ah=0), draws[:2]
    yield dict(VOLOCITY, cell_resistance_ohm=0), draws[:2]
    yield dict(VOLOCITY, cells_series=0), draws[:2]
    yield dict(VOLOCITY, soc=[], cell_ocv_v=[]), []
    yield dict(VOLOCITY, soc=[0., 1.]), []
    yield dict(VOLOCITY, soc=[0., 1.], cell_ocv_v=[3., 3.]), [('ocv', None), ('draw', 0., 1.), ('draw', 100., 1.)]   # exactly at the cut-off
    yield dict(VOLOCITY, soc=[0., 1.], cell_ocv_v=[-1., -1.]), draws[:2]                                             # no voltage below zero
    while True:
        pack = _pack(rng)
        yield pack, list(_steps(rng, pack))


def run(case):
    import numpy as np
    from engine.dynamics.multirotor.battery import Battery
    np.seterr(all='ignore')
    pack, steps = case
    try:
        battery = Battery(**pack)
    except TypeError:
        return 'TypeError'
    answer = [battery.cells, battery.capacity_ah, battery.resistance, battery.cutoff_v, [column.tolist() for column in battery.table],
              battery.nominal_kwh(), [getattr(battery, name) for name in STATE]]
    for name, *given in steps:
        if name == 'copy':
            other = battery.copy()
            other.draw(given[0], 5.)
            answer.append([getattr(other, field) for field in STATE])
        elif name == 'set':
            setattr(battery, *given)
        elif name == 'ocv':
            answer.append(battery.ocv() if given[0] is None else battery.ocv(given[0]))
        else:
            getattr(battery, name)(*given)
            answer.append([getattr(battery, field) for field in STATE])
    return answer
