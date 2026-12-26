"""The cables between battery and speed controllers of the VDT delivery (harness.py) over flights made of random loads."""
import math
from pathlib import Path
import runpy

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount = VDT['amount']


def loads(rng, count):
    volts, amps = rng.uniform(18, 30), rng.uniform(0, 250)
    steps = []
    for _ in range(count):
        kind = rng.random()
        if kind < 0.03:
            steps.append(('initialize',))
        elif kind < 0.1:
            # The cable takes 180 J per degree: only long steps bring it to its warning.
            steps.append(('step', rng.choice((0.0025, 0.004, 0.02, 1.0, 20.0, amount(rng, 0, 60)))))
        volts, amps = volts - rng.uniform(0, 0.02), amps + rng.gauss(0, 5)
        odd = rng.random() < 0.15
        source, load = (amount(rng, 0, 30), amount(rng, 0, 3000)) if odd else (volts, amps)
        steps.append(('behind', source))
        steps.append(('run', source, load, rng.choice((None, amount(rng, 0, 40), 2.5 + rng.uniform(0, 9)))))
    return steps


def cases(rng, count):
    # A cable at its limits. 90 degrees are reached exactly: 585 W take 25 degrees to 90 in 20 s, with 0 W of cooling at first.
    yield [('step', 20.0), ('run', 1000.0, math.sqrt(585 / 0.0045), 0.0), ('behind', 1000.0), ('run', 0.0, 0.0, None),
           ('initialize',), ('behind', 20.0)]
    yield [('step', math.nan), ('run', 25.0, 80.0, None), ('behind', 25.0), ('run', 25.0, 80.0, None)]
    yield [('run', 25.0, math.inf, math.nan), ('run', math.nan, 80.0, math.inf), ('run', -5.0, math.nan, -1.0),
           ('behind', math.inf), ('behind', -5.0)]
    while True:
        yield loads(rng, rng.choice((1, 5, 40)))


class Delivered:
    def __init__(self):
        self.harness = VDT['delivery']('physic.propulsion.harness').PowerHarness()
        self.initialize, self.behind = self.harness.reset, self.harness.compute_load_voltage

    def step(self, seconds):
        self.harness.dt = seconds

    def run(self, source, current, aux):
        self.harness.run(source, current, dt=self.harness.dt, aux_current=aux)

    def readings(self):
        flat = dict(self.harness.vars)
        flat |= {f'converter/{name}': value for name, value in flat.pop('converter').items()}
        return {name: VDT['ordinary'](value) for name, value in flat.items()}


class Twin:
    def __init__(self):
        self.harness = harness = VDT['native']('vdt_aircraft').Harness()
        self.step, self.initialize, self.behind = harness.set_time_step, harness.initialize, harness.voltage_behind

    def run(self, source, current, aux):
        self.harness.run(source, current, *(() if aux is None else (aux,)))

    def readings(self):
        return {name: value for name, value in self.harness.readings().items() if not name.startswith('wiring_')}


def run(steps):
    harness = (Twin if VDT['native']('vdt_aircraft') else Delivered)()
    answers = [harness.readings()]
    for name, *values in steps:
        answer = getattr(harness, name)(*values)
        if name == 'behind':
            answers.append(float(answer))
        elif name != 'step':
            answers.append(harness.readings())
    return answers
