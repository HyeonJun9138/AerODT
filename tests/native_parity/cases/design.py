"""models/packages/electric_lab/design.py: the rules an aircraft is drawn by, its motors, coefficients and report."""
from decimal import Decimal
from pathlib import Path
import runpy

DESIGNS = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'electric_designs.py'))
BOOK, PRESETS = DESIGNS['BOOK'], DESIGNS['PRESETS']
ALTO, NORI, KITE, HAN, KP2A = (next(design for design in PRESETS if design['name'] == name)
                               for name in ('ALTO 5', 'NORI S', 'KITE VT', 'HAN 4', 'KP-2A'))
NAN, INF = float('nan'), float('inf')
# The report is shown and saved with a design: 420 has to stay 420 and 420.0 to stay 420.0.
STRICT_NUMBERS = True


COMMAS = True


def cases(rng, count):
    yield 'names',
    yield 'presets',
    for preset in PRESETS:
        yield 'report', preset, 1.225
        yield 'report', preset, .9
    for design in DESIGNS['edges']():
        yield 'report', design, 1.225
    for _ in range(80):
        yield 'report', DESIGNS['odd'](rng), 1.225
    for raw in refused():
        yield 'design', raw
    for preset in (ALTO, NORI, KITE, HAN, KP2A):
        for name in (*BOOK['limits'], 'airframe', 'shell', 'name', 'skin'):
            yield 'without', preset, name
    for given in ((), (0,), (0, 15), (4500, 50), (0., -30.), (1200.5, 21), (44330,), (-100., 0)):
        yield 'air', given
    while True:
        kind = rng.random()
        if kind < .8:
            yield 'report', DESIGNS['odd' if kind < .2 else 'drawn'](rng), rng.choice((1.225, 1., rng.uniform(.6, 1.45)))
        elif kind < .95:
            yield 'design', spoiled(rng, DESIGNS['drawn'](rng))
        else:
            yield 'air', (rng.uniform(0, 4500), rng.uniform(-30, 50))


def refused():
    yield from (None, [], 'ALTO', 5, {}, dict(name='X'), dict(airframe='quadrotor-x'), dict(name='X', airframe='quadrotor-x'), {1: 2})
    for name in BOOK['limits']:
        low, high = BOOK['limits'][name]
        for value in (low, high, float(low), float(high), low - 1e-9, high + 1e-9, -INF, INF, NAN, None, '3', True, False, [], Decimal(3),
                      10**400, -10**30, -0., low + (high - low)*.123456789012, int(low + (high - low)/2)):
            yield dict(ALTO, **{name: value})
            yield dict(NORI, **{name: value})
        yield {key: value for key, value in ALTO.items() if key != name}
    for seats in (1.5, 4., 0., 17.999999999999999, 18):
        yield dict(HAN, seats=seats)
    for name in ('', ' ', ' ab ', 'a'*32, 'a'*33, '한글 이름', 'KP-2A · V+1.0_x', 'a/b', 'x\n', '\u00e9\u0663', '\u2460', 5, None, b'x'):
        yield dict(KITE, name=name)
    for colour in ('#ABCDEF', '#abcde', '#abcdefa', 'abcdef', '#abcdeg', '', None, 5, '#ABCDEF\n'):
        yield dict(KITE, skin=colour)
        yield dict(KITE, accent=colour)
    yield {key: value for key, value in KITE.items() if key != 'accent'}
    for airframe in ('quadrotor', '', None, 5, 'vtol-joby-tiltrotor', 'hexarotor-x'):
        yield dict(KITE, airframe=airframe)
        yield dict(KP2A, airframe=airframe)
    for shell in (*DESIGNS['SHELLS'], '', None, 5, 'alto', ['kp2a']):
        yield dict(KP2A, shell=shell)
        yield dict(NORI, shell=shell)
        yield dict(HAN, shell=shell)
    for part in ('kp2a', 'kp2a_skid', 'kp2c', 'urban', 'cruise', 'tilt', '', None, 5, 'alto', ['kp2a']):
        for name in ('body_style', 'blade_set'):
            for preset in (HAN, KITE, KP2A, NORI):
                yield dict(preset, **{name: part})
    yield dict(HAN, body_style='alto', blade_set='alto', shell='alto', seats=99)  # the first of several things that are wrong
    yield dict(HAN, body_style='kp2a', blade_set='alto', shell='kp2a')
    yield dict(HAN, body_style='kp2a', shell='kp2a', area_m2=.001)
    yield dict(HAN, body_style='kp2a', seats=0, area_m2=.001)
    for area in (0, .02, .0249999999, .025, .02499999, 1e-9):
        yield dict(HAN, area_m2=area)
        yield dict(NORI, area_m2=area)
    yield dict(HAN, wheels=3)
    yield dict(HAN, wheels=3, airframe=None)
    yield dict(HAN, area_m2=NAN, length_m=99)


def spoiled(rng, design):
    for _ in range(rng.choice((0, 1, 1, 2))):
        name = rng.choice(tuple(BOOK['limits']))
        low, high = BOOK['limits'][name]
        design[name] = rng.choice((low - .01, high + .01, high, low, rng.uniform(low, high), None, '1'))
    return design


def run(case):
    from models.packages.electric_lab import design as electric
    kind, *given = case
    if kind == 'names':
        return electric.G, electric.RHO, electric.VISUAL_PARTS, electric.family()
    if kind == 'presets':
        return electric.presets()
    if kind == 'design':
        return electric.design(*given)
    if kind == 'air':
        return electric.air_density(*given[0])
    d = electric.design(given[0])
    if kind == 'without':  # saved before the design had this item
        d.pop(given[1], None)
        try:
            return electric.report(d)
        except KeyError as error:
            return 'KeyError', error.args
    geometry = electric.geometry(d)
    return (d, geometry, electric.coefficients(d, geometry), electric.power_limits(d, geometry, given[1]), electric.report(d),
            electric.report(d, given[1]))
