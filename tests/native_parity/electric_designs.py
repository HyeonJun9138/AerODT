"""Aircraft as a person may draw them in the flight lab, for the comparison cases of the electric laboratory."""
import json
import math
from pathlib import Path

BOOK = json.loads((Path(__file__).resolve().parents[2] / 'models/packages/electric_lab/family.json').read_text(encoding='utf-8'))
PRESETS = [dict(preset['design']) for preset in BOOK['presets']]
SHELLS = {design['shell']: design['airframe'] for design in PRESETS if 'shell' in design}
LENGTHS = ('length_m', 'width_m', 'span_m', 'diameter_m')
FREE = ('fin_ratio', 'dihedral_deg', 'wing_pct', 'wing_height', 'sweep_deg', 'tail_ratio', 'cg_pct', 'incidence_deg', 'response',
        'damping', 'velocity_gain', 'tilt_rate')


def written(rng, value):
    """A number as it arrives: typed with a few digits, whole, or straight from a calculation."""
    kind = rng.random()
    if kind < .3:
        return value
    if kind < .45:
        return int(value)
    return float(f'{value:.{rng.choice((2, 3, 4, 7))}g}')


def inside(name, value):
    low, high = BOOK['limits'][name]
    return min(high, max(low, value))


def anywhere(rng, name):
    low, high = BOOK['limits'][name]
    if low > 0 and high/low > 20:
        return math.exp(rng.uniform(math.log(low), math.log(high)))
    return rng.uniform(low, high)


def drawn(rng):
    """A design the rules accept, near one of the presets or anywhere within the limits."""
    design = dict(rng.choice(PRESETS))
    if rng.random() < .1:
        return design
    if rng.random() < .35:
        design['airframe'] = rng.choice(tuple(BOOK['layouts']))
        design.pop('shell', None)
    if rng.random() < .3:
        design.pop('shell', None)
    if rng.random() < .15:
        design['airframe'], design['shell'] = (SHELLS[shell := rng.choice(tuple(SHELLS))], shell)
    winged = design['airframe'].startswith('vtol-')
    if winged and not design['area_m2']:
        design['area_m2'] = design['span_m']**2/rng.uniform(4, 14)
    if rng.random() < .2:
        for name in BOOK['limits']:
            design[name] = anywhere(rng, name)
    else:
        size, spread = math.exp(rng.gauss(0, .5)), rng.choice((0., .03, .15, .4))
        for name in ('mtow_kg', 'area_m2', 'motor_kw', 'battery_kwh', 'cruise_mps', *LENGTHS):
            power = 1 if name in LENGTHS else 2 if name == 'area_m2' else .5 if name == 'cruise_mps' else 3
            design[name] = inside(name, design[name]*size**power*math.exp(rng.gauss(0, spread)))
        for name in FREE:
            if rng.random() < .6:
                design[name] = anywhere(rng, name)
    design['seats'] = rng.choice((0, 0, 1, 2, 4, 5, 9, 18, design['seats']))
    for name in BOOK['limits']:
        if name in design and name != 'seats':
            design[name] = inside(name, written(rng, design[name]))
    if winged:
        design['area_m2'] = max(.025, design['area_m2'])
    if rng.random() < .1:
        design['seats'] = float(design['seats'])
    if rng.random() < .2:
        design['skin'] = rng.choice(('#FFFFFF', '#0a1b2C'))
    if rng.random() < .25:
        design['blade_set'] = rng.choice(('kp2a', 'kp2c', 'urban', 'tilt'))
    if rng.random() < .25 and design['seats'] and 'shell' not in design:
        design['body_style'] = rng.choice(('kp2a', 'kp2a_skid', 'urban', 'cruise', 'tilt'))
    names = list(design)
    rng.shuffle(names)
    return {name: design[name] for name in names}


def odd(rng):
    """A winged aircraft of unlikely proportions: what clears the wing, the boom or the tail then decides where a drive sits."""
    design = {**BOOK['defaults'], **rng.choice([preset for preset in PRESETS if preset['area_m2'] and 'shell' not in preset])}
    span = math.exp(rng.uniform(math.log(1.5), math.log(20)))
    design.update(span_m=span, length_m=span*rng.uniform(.2, 1.2), width_m=rng.uniform(.3, 5),
                  area_m2=span**2/rng.choice((rng.uniform(2, 8), rng.uniform(8, 60))),
                  diameter_m=span*rng.choice((rng.uniform(.02, .15), rng.uniform(.15, .4), rng.uniform(.4, 1.4))),
                  wing_height=rng.choice((.07, .94, rng.uniform(.07, .94))))
    for name in ('tail_ratio', 'dihedral_deg', 'incidence_deg', 'sweep_deg', 'wing_pct'):
        design[name] = anywhere(rng, name)
    for name in ('span_m', 'length_m', 'width_m', 'area_m2', 'diameter_m'):
        design[name] = max(.025, inside(name, design[name])) if name == 'area_m2' else inside(name, design[name])
    return design


def on_the_line():
    """Aircraft whose numbers lie on a limit to the last bit, or one unit in the last place above it."""
    lumi, kite, terra = (dict(BOOK['defaults'], **next(p for p in PRESETS if p['name'] == name)) for name in ('LUMI 2', 'KITE VT', 'TERRA 5'))
    yield dict(kite, mtow_kg=50)
    for span, diameter in ((2.04, 1.18), (10.2, 5.9)):  # 1.02 diameters apart
        yield dict(terra, span_m=span, diameter_m=diameter, length_m=14)
    for length, width in ((5, 4), (.5, .4), (1.13, .904), (.57, .456)):
        yield dict(lumi, length_m=length, width_m=width)
    for width, span in ((2.5, 4.5), (.5, .9)):
        yield dict(terra, width_m=width, span_m=span, area_m2=span**2/6)
    for seats, length in ((1, 2.19), (3, 2.93), (5, 3.67)):
        yield dict(lumi, seats=seats, length_m=length, width_m=.9)
    yield dict(lumi, seats=1, length_m=3, width_m=.72)
    for span, area in ((6, 12), (11, 5.5)):  # aspect ratio 3 and 22
        yield dict(terra, span_m=span, area_m2=area)
    for mass, power, battery in ((4, 1.35, .4851), (7, 2.7, .787675), (10, 1.35, 1.58025)):  # nothing left over
        yield dict(lumi, seats=0, mtow_kg=mass, motor_kw=power, battery_kwh=battery)


def edges():
    """Aircraft a hair to either side of each limit a report looks at, and of the weight from which a rotor counts as better."""
    alto, kite, lumi, han, terra = ({**BOOK['defaults'], **next(p for p in PRESETS if p['name'] == name)}
                                    for name in ('ALTO 5', 'KITE VT', 'LUMI 2', 'HAN 4', 'TERRA 5'))
    yield from on_the_line()
    for near in (1 - 2e-4, 1 + 2e-4):
        yield dict(kite, mtow_kg=50*near)
        for design in (lumi, dict(lumi, airframe='hexarotor-x')):
            yield dict(design, diameter_m=design['span_m']*math.sin(math.pi/BOOK['layouts'][design['airframe']][0])/1.02*near)
        yield dict(lumi, width_m=.8*lumi['length_m']*near)
        for design in (lumi, alto):
            yield dict(design, width_m=.72*near)
            for seats in (1, 2, 3, 4):
                yield dict(design, seats=seats, length_m=(1.45 + .74*((seats + 1)//2))*near)
        for airframe, across in (('vtol-quad-tiltrotor', .295), ('vtol-octo-tiltrotor', .185)):
            # The disk of a rear tilting drive begins where the tail ends: under a tall body the tail then says how low it hangs.
            tall = dict(alto, airframe=airframe, span_m=12, length_m=9, width_m=3.5, wing_height=.94, area_m2=11, tail_ratio=.2, dihedral_deg=2)
            tail_span = math.sqrt(tall['area_m2']*tall['tail_ratio']*4.1)
            yield dict(tall, diameter_m=2*(across*tall['span_m'] - tail_span*.5*near))
        for design in (alto, han, terra, kite, lumi):
            lifting, tilting, pusher = BOOK['layouts'][design['airframe']]
            weight, wing = 9.80665*design['mtow_kg'], design['area_m2']
            disk = math.pi*design['diameter_m']**2/4
            figure = .67 if design['mtow_kg'] < 50 else .74
            thrust = (1000*design['motor_kw']*.915*figure*math.sqrt(2*1.225*disk))**(2/3)
            hover = weight*math.sqrt(weight/(lifting*disk)/(2*1.225))/(1000*figure*.915)
            yield dict(design, mtow_kg=lifting*thrust/(1.12*9.80665)*near)
            spare = design['mtow_kg']*(.7 if wing else .745) - design['seats']*84 - (lifting + pusher)*design['motor_kw']/5.4
            yield dict(design, battery_kwh=spare*.245*near)
            height = design['width_m']*(.94 if design['seats'] else .79)
            pressure = 1.225*design['cruise_mps']**2/2
            if not wing:
                drag = pressure*(design['width_m']*height*.66 + .023*design['span_m']**2)
                yield dict(design, motor_kw=(drag*design['cruise_mps']/(1000*.79*.915) + hover*.89)/lifting*near)
                continue
            parasite = .018 + .008*(design['fin_ratio'] + design['tail_ratio']) + .084*design['width_m']*height/wing + .0015*lifting
            lift = weight/(pressure*wing)
            drag = pressure*wing*(parasite + lift**2/(math.pi*.81*design['span_m']**2/wing))
            yield dict(design, motor_kw=drag*design['cruise_mps']/(1000*.79*.915)/(tilting or (1 if pusher else lifting))*near)
            yield dict(design, span_m=design['width_m']*1.8*near)
            sweep = math.radians(design['sweep_deg'])
            yield dict(design, cruise_mps=1.15*math.sqrt(2*weight/(1.225*wing*1.47*math.cos(sweep)))*near)
            for ratio in (3, 22):
                yield dict(design, area_m2=design['span_m']**2/ratio*near)
            for margin in (.02, .40):  # the centre of gravity that gives it
                tail, chord = .44*design['tail_ratio'], wing/design['span_m']
                behind = (margin*near + .042)*chord - .215*design['span_m']*math.tan(sweep)
                yield dict(design, cg_pct=100*(tail*.89 + design['wing_pct']/100 - behind/design['length_m'])/(1 + tail))
