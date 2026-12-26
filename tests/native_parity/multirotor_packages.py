"""Made-up multirotor packages for the comparisons: the VoloCity's two documents, and random aircraft of the same form.

The random ones have what the VoloCity has not: canted rotors, every shape of a mass item, other numbers of rotors, hubs
given as `xyz_m`, spins in capital letters, off-centre masses that give a full inertia tensor.
"""
import copy
import json
from math import cos, pi, sin
from pathlib import Path

FOLDER = Path('models/packages/vehicles/air/multirotor/volocity')
_documents = {}


def volocity():
    """The two documents of the package, private copies. The current folder is the program under test."""
    if not _documents:
        for name in ('airframe', 'profile'):
            _documents[name] = json.loads((FOLDER / f'{name}.json').read_text(encoding='utf-8'))
    return copy.deepcopy(_documents['airframe']), copy.deepcopy(_documents['profile'])


def _layout(rng, count, canted):
    radius, height = rng.uniform(.5, 6), rng.uniform(.3, 3)
    rotors = []
    for i in range(count):
        angle = 2*pi*i/count + rng.choice((0., .1, rng.uniform(0, 6)))
        x, y, z = radius*cos(angle), radius*sin(angle)*rng.choice((1, 1, .4)), height + rng.choice((0, 0, rng.uniform(-.3, .3)))
        item = {'id': f'R{i+1:02d}'}
        if rng.random() < .25:
            item['xyz_m'] = [round(x, 3), round(y, 3), round(z, 3)]
        else:
            item.update(x_m=round(x, 4), y_m=round(y, 4), z_m=round(z, 4))
        item['spin'] = ('ccw', 'cw')[i % 2] if rng.random() < .8 else rng.choice(('cw', 'ccw', 'CW', 'CCW', 'Ccw'))
        if canted:
            if rng.random() < .8:
                item['cant_deg'] = rng.choice((5, 8., rng.uniform(-30, 30)))
            if rng.random() < .8:
                item['cant_toward_deg'] = rng.choice((0, 90., rng.uniform(-360, 360)))
        rotors.append(item)
    return rotors


def _place(rng, spread=.8):
    return [rng.choice((0., 0, round(rng.uniform(-spread, spread), 3))) for _ in range(2)] + [round(rng.uniform(0, 2.5), 3)]


def _item(rng, shape, kg):
    entry = {'name': f'{shape} item', 'kg': kg}
    if shape != 'point' or rng.random() < .5:
        entry['shape'] = shape
    if shape == 'per_rotor':
        if rng.random() < .7:
            entry['offset_m'] = [0., rng.choice((0., .02)), round(rng.uniform(-.3, .1), 3)]
        if rng.random() < .5:
            entry['disc_m'] = rng.choice((2, 2.3, rng.uniform(.2, 3)))
        return entry
    if rng.random() < .9:
        entry['at_m'] = _place(rng)
    if shape == 'box':
        entry['size_m'] = [rng.choice((1, round(rng.uniform(.05, 3), 3))) for _ in range(3)]
    elif shape == 'ring':
        entry['radius_m'] = rng.choice((1, rng.uniform(.2, 6)))
    elif shape == 'spokes':
        entry.update(count=rng.randrange(1, 9), from_m=rng.choice((0, .35)), to_m=rng.uniform(1, 6))
        if rng.random() < .7:
            entry['start_deg'] = rng.choice((30, 30., rng.uniform(-180, 180)))
    elif shape == 'skids':
        entry.update(track_m=rng.uniform(.3, 3), length_m=rng.uniform(.3, 4))
    return entry


def made_up(rng, *, canted=None, count=None):
    """(airframe document, profile document) of an aircraft that was never built."""
    data, profile = volocity()
    count = count or rng.choice((1, 3, 4, 4, 6, 7, 8, 9, 12, 18, 20))
    canted = rng.random() < .4 if canted is None else canted
    data.update(id=f'made_up_{count}', name=rng.choice(('Made up', '만든 기체')))
    shapes = ['box'] + [rng.choice(('point', 'box', 'ring', 'spokes', 'skids', 'per_rotor')) for _ in range(rng.randrange(1, 9))]
    items = [_item(rng, shape, rng.choice((round(rng.uniform(.5, 120), 2), rng.randrange(1, 90)))) for shape in shapes]
    payload = [entry for entry in items if 'at_m' in entry][:rng.randrange(1, 4)]
    for entry in payload:
        entry['payload'] = True
    rng.shuffle(items)
    total, carried = sum(entry['kg'] for entry in items), sum(entry['kg'] for entry in payload)
    data['mass'] = {'empty_kg': round(total-carried, 2), 'payload_kg': carried, 'maximum_kg': round(total*rng.uniform(1.05, 1.6), 1),
                    'breakdown': items}
    share = total*9.80665/count
    data['rotors'].update(layout=_layout(rng, count, canted), diameter_m=rng.choice((2, 2.3, rng.uniform(.3, 4))),
                          solidity=rng.uniform(.05, .2), lift_slope_per_rad=rng.choice((5.73, 6)), pitch_75_deg=rng.uniform(5, 18),
                          profile_drag=rng.uniform(.008, .03), induced_power_factor=rng.uniform(1.05, 1.5),
                          inertia_kgm2=rng.uniform(.02, 1.5), descent_limit_mps=rng.choice((3, rng.uniform(.5, 6))))
    data['motor'].update(rotor_inertia_kgm2=rng.uniform(.001, .05), speed_time_constant_s=rng.uniform(.04, .3),
                         torque_constant_nm_per_a=rng.uniform(.3, 3), resistance_ohm=rng.uniform(.02, .6),
                         peak_torque_nm=rng.uniform(.05, .4)*share, modulation=rng.choice((1, .95)),
                         drag_nm_per_radps=rng.choice((0., .0098, rng.uniform(0, .05))), controller_efficiency=rng.uniform(.8, 1))
    knots = rng.randrange(2, 21)
    soc = sorted({0., 1., *(round(rng.random(), 3) for _ in range(knots-2))})
    volts = [3.0]
    for _ in soc[1:]:
        volts.append(round(volts[-1]+rng.choice((0., rng.uniform(0, .2))), 3))
    data['battery'].update(cells_series=rng.choice((108, 60, 200)), parallel_strings=rng.choice((38, 10, 7)),
                           capacity_ah=rng.choice((187.18, 40, rng.uniform(10, 300))), cell_resistance_ohm=rng.uniform(.002, .03),
                           cutoff_cell_v=rng.choice((3, 3.2)), design_soc_for_limits=rng.choice((.1, .2)), soc=soc, cell_ocv_v=volts)
    data['drag'] = {'area_x_m2': rng.uniform(.1, 4), 'area_y_m2': rng.choice((3, rng.uniform(.1, 4))), 'area_z_m2': rng.uniform(.1, 6),
                    'centre_m': _place(rng, .4)}
    data['download'] = {'share': rng.choice((0, .04, .1)), 'fade_mps': rng.choice((8, 8., rng.uniform(3, 20)))}
    data['skids'] = {'track_m': rng.uniform(.4, 3), 'contact_x_m': sorted(rng.uniform(-2, 2) for _ in range(rng.choice((1, 2, 2, 3)))),
                     'stiffness_n_m': rng.choice((75000, 90.*share*count/4)), 'damping_n_s_m': rng.choice((4000, 4.*share*count/4)),
                     'friction': rng.uniform(.1, 1), 'slip_regularisation_mps': rng.choice((.25, rng.uniform(.05, 1)))}
    data['hotel_load_w'] = rng.choice((1500, 0, rng.uniform(0, 3000)))
    profile['step_s'] = rng.choice((.01, .01, .005, .02))
    return data, profile
