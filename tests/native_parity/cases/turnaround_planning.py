"""solutions/aam/integrated_operations/mission/turnaround_planning.py: heights over the pads and lanes, walks and carriers at the stands."""
import importlib.util
from pathlib import Path
import sys


def neighbour(name):
    known = f'parity_{name}'
    if known not in sys.modules:
        spec = importlib.util.spec_from_file_location(known, Path(__file__).with_name(f'{name}.py'))
        module = sys.modules[known] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return sys.modules[known]


requests = neighbour('plan_generation')
make, roofs, survey_of, world = requests.make, requests.roofs, requests.survey_of, requests.world


COMMAS = True


def cases(rng, count):
    for _ in range(count):
        given = world(rng)
        names = list(given['decks'])
        if rng.random() < .5:
            questions = []
            for _ in range(rng.choice((4, 8, 12))):
                port, inbound = rng.choice(names), rng.random() < .5
                gate, pad = f"G{rng.randint(1, given['decks'][port]['gates'])}", f"F{rng.randint(1, len(given['decks'][port]['fatos']))}"
                seats = rng.choice((1, 2, 4, 4, 5, 6, 8))
                asset = rng.choice((None, '', 'joby_s4', 'x_57', 'kp2a', 'kp2a_skid', 'amvlab_evtol', 'nobody' if rng.random() < .1 else None))
                questions.append(rng.choice((
                    ('fits', port, asset, rng.choice((None, gate)), rng.choice((None, pad))),
                    ('skid', seats, f'UAM{rng.randrange(40):04d}', asset), ('speed', rng.choice((1., 2.5, 4.)), rng.random() < .5),
                    ('walk', port, gate, seats, inbound), ('service', port, (gate, pad), seats, rng.random() < .7, inbound),
                    ('service', port, (gate, pad), seats, True, inbound), ('access', port, (gate, pad), inbound))))
            yield 'visits', given, questions
        else:
            over = roofs(rng) or dict(ground=0., pad=0, lane=0, pilot={}, profile=None)
            pairs = [rng.sample(names, 2) for _ in range(rng.choice((1, 2, 3)))]
            yield 'survey', given, over, pairs, rng.choice((0., 0., 45.5, 90))


def path_over(layout, start, goal):
    from models.flight_plan import taxi_path
    found = taxi_path(layout, start, goal)
    return tuple(found['nodes']) if found else (start, goal)


def run(case):
    from models import flight_plan
    from solutions.aam.integrated_operations.mission import turnaround_planning
    what, given, *rest = case
    ports, network = make(given)
    answers = []

    def ask(action):
        try:
            answers.append(action())
        except (ValueError, KeyError) as error:
            answers.append((type(error).__name__, str(error)))

    if what == 'visits':
        layouts = {p['id']: p['layout'] for p in ports if p['layout'] and p['layout']['gates'] and p['layout']['fatos']}
        visits = turnaround_planning.GroundVisits(layouts)
        for name, *arguments in rest[0]:
            if name not in ('skid', 'speed') and arguments[0] not in layouts:
                continue
            if name in ('service', 'access'):
                port, (gate, pad), *more = arguments
                inbound = more[-1]
                nodes = path_over(layouts[port], *((pad, gate) if inbound else (gate, pad)))
                if gate in ('G1', 'G3', 'G4'):  # a part of the way, down to nothing
                    kept = 1 if gate == 'G3' else 2
                    nodes = nodes[:kept] if inbound else nodes[-kept:]
                arguments = [port, nodes, *more]
            ask(lambda: getattr(visits, name)(*arguments))
        return answers
    over, pairs, layer = rest
    ports = [p for p in ports if p['layout']]
    survey = survey_of(ports, over)
    ask(lambda: list(survey.blocked_pads(network).items()))
    for a, b in pairs:
        for start in sorted(flight_plan.linked_fatos(network, a, 'takeoff')) or ['F1']:
            for goal in sorted(flight_plan.linked_fatos(network, b, 'landing')) or ['F1']:
                found = flight_plan.air_path(network, f'fato:{a}:{start}', f'fato:{b}:{goal}')
                route = found['nodes'] if found else [f'fato:{a}:{start}', f'fato:{b}:{goal}']
                leg = dict(takeoff_s=13.7, landing_s=400. if layer == 90 else 22.8, other='kept')
                ask(lambda: survey.protect(leg, network, route, a, b, layer_m=layer))
                answers.append(leg)
    return answers
