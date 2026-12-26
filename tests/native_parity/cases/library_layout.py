"""models/packages/electric_lab/library_layout.py: motor places and booms of a design on one of the program's own shells."""
from pathlib import Path
import runpy

DESIGNS = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'electric_designs.py'))
STRICT_NUMBERS = True
KP2A = dict(span_m=10., diameter_m=2.288, area_m2=17.6311, incidence_deg=2., dihedral_deg=0., length_m=6.83, width_m=1.58, wing_pct=32.,
            sweep_deg=12., shell='kp2a')


def cases(rng, count):
    yield 'tables',
    for shell in (*DESIGNS['SHELLS'], 'kp2b', '', None, 3):
        yield 'all', dict(KP2A, shell=shell), 1.6253, .4
    for name in KP2A:
        yield 'all', {key: value for key, value in KP2A.items() if key != name}, -1.6253, .4
    for lateral in (0, 0., -0., 4.9, -4.9, 1e-300):
        yield 'all', KP2A, lateral, -.1
    while True:
        design = DESIGNS['drawn'](rng)
        d = {name: float(design.get(name, DESIGNS['BOOK']['defaults'].get(name))) for name in KP2A if name != 'shell'}
        d['shell'] = design.get('shell') or rng.choice(tuple(DESIGNS['SHELLS']))
        yield 'all', d, rng.uniform(-.5, .5)*d['span_m'], rng.gauss(0, .3)*d['width_m']


def run(case):
    from models.packages.electric_lab import library_layout as layout
    if case[0] == 'tables':
        return layout.MULTI, layout.JOINED, layout.CONFIG
    _, d, lateral, wing_z = case

    def attempt(calculation):
        try:
            return calculation()
        except KeyError as error:
            return 'KeyError', error.args
    return (attempt(lambda: layout.boom_fit(d, lateral)), attempt(lambda: layout.dimensions(d)), attempt(lambda: layout.boom_offsets(d)),
            attempt(lambda: list(layout.stations(d, wing_z))))
