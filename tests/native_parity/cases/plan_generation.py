"""solutions/aam/integrated_operations/mission/plan_generation.py: a request checked, its aircraft, how long each leg takes, and
whole days made of it. PlanGenerator, the thread around them, stays Python.

`world` makes decks with a drawn network between them, also for cases/turnaround_planning.py.
"""
from copy import deepcopy
from functools import lru_cache
import importlib.util
import json
from pathlib import Path
import random
import sys


def neighbour(name):
    known = f'parity_{name}'
    if known not in sys.modules:
        spec = importlib.util.spec_from_file_location(known, Path(__file__).with_name(f'{name}.py'))
        module = sys.modules[known] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return sys.modules[known]


SITES, deck = neighbour('network_slots').SITES, neighbour('network_slots').deck
NAMES = 'ABCDEFGH'


def world(rng):
    """One of a hundred: its decks take far longer to lay out than a question to them takes."""
    return drawn_world(random.Random(rng.randrange(100)))


def drawn_world(rng):
    """Definitions of decks and the links between their pads and some waypoints: a hub, a ring or whatever comes."""
    names = NAMES[:rng.choice((2, 2, 3, 3, 4))]
    decks = {}
    for name, site in zip(names, rng.sample(SITES, len(names))):
        decks[name] = {**deck(rng, site), 'name': rng.choice(('여의도', '봉천', name)), 'platform_height_m': rng.choice((0, 20, 35.5))}
    centre = [sum(site[axis] for site in ((d['latitude'], d['longitude']) for d in decks.values())) / len(decks) for axis in (0, 1)]
    nodes = [dict(id=f'W{i}', name=rng.choice((f'지점 {i}', '')), latitude=centre[0] + rng.uniform(-.03, .03), longitude=centre[1] + rng.uniform(-.04, .04),
                  altitude_m=rng.choice((304.8, 450, 600.)), altitude_reference=rng.choice(('agl', 'agl', 'msl'))) for i in range(rng.choice((1, 2, 3)))]
    links, missing = [], rng.choice((0., 0., .1, .4))

    def link(a, b, segment, **more):
        if rng.random() >= missing:
            links.append(dict(id=f'L{len(links)}', width_m=rng.choice((None, 300., 200)), name='', segment=segment, **{'from': a, 'to': b}, **more))

    for name, drawn in decks.items():
        for i, pad in enumerate(drawn['fatos'], 1):
            near = rng.choice(nodes)['id']
            if pad['role'] != 'landing':
                link(f'fato:{name}:F{i}', near, 'C')
            if pad['role'] != 'takeoff':
                link(near, f'fato:{name}:F{i}', 'G')
    for a, b in zip(nodes, nodes[1:]):
        link(a['id'], b['id'], 'F', **({'direction': 'forward'} if rng.random() < .15 else {}))
    return dict(decks=decks, nodes=nodes, links=links, odd=odd_layout(rng, list(decks)))


def odd_layout(rng, names):
    """What layouts of earlier days, or of an editor, leave out."""
    if rng.random() > .25:
        return None
    return rng.choice(names), rng.choice(('no gates', 'no pads', 'no layout', 'no charger', 'no role', 'loud role', 'other role', 'no name', 'no edges',
                                          'no boarding', 'large aircraft', 'small stand', 'small pad', 'one way', 'one way'))


@lru_cache(maxsize=100)
def built(text):
    from models.route_network import network
    from models.vertiport_layout import generate_layout, validate_definition
    given = json.loads(text)
    ports = []
    for name, drawn in given['decks'].items():
        definition = validate_definition(drawn)
        ports.append({**definition, 'id': name, 'layout': generate_layout(definition)})
    drawn = network(given['nodes'], given['links'], ports)
    if given['odd']:
        name, what = given['odd']
        port = next(p for p in ports if p['id'] == name)
        layout = port['layout']
        if what == 'no gates':
            layout['gates'] = []
        elif what == 'no pads':
            layout['fatos'] = []
        elif what == 'no layout':
            port['layout'] = None
        elif what == 'no charger':
            layout['chargers'] = []
        elif what == 'no role':
            layout['fatos'][0].pop('role')
        elif what in ('loud role', 'other role'):
            layout['fatos'][0]['role'] = 'BOTH' if what == 'loud role' else 'parking'
        elif what == 'no name':
            port['name'] = None
        elif what == 'no edges':
            layout['edges'] = []
        elif what == 'one way':
            for edge in layout['edges'][::3]:
                edge['direction'] = 'forward'
        elif what == 'no boarding':
            layout.pop('boarding_points', None)
        elif what == 'large aircraft':
            layout['dimensions']['vehicle_d_m'] = 11
        elif what == 'small stand':
            layout['gates'][0]['radius_m'] = 3
        elif what == 'small pad':
            layout['fatos'][-1]['radius_m'] = 6
    return ports, drawn


def make(given):
    return built(json.dumps(given))


def request(rng, names, **changes):
    """What demand_setup.buildRequest sends."""
    pairs = [{'from': a, 'to': b} for i, a in enumerate(names) for b in names[i + 1:] if rng.random() < .85] or [{'from': names[0], 'to': names[1]}]
    mode = rng.choice(('direct', 'direct', 'baseline', 'window', 'window', 'capacity', 'capacity'))
    demand = dict(mode=mode, distribution=dict(basis='weight_pct', vertiports=[
        dict(vertiport=name, departure_share=rng.choice((.2, .5, rng.random(), 0)), arrival_share=rng.choice((.2, .5, rng.random()))) for name in names]))
    demand['distribution']['vertiports'][0]['departure_share'] = .4
    if mode == 'capacity':
        demand['capacity_pct'] = rng.choice((100, 80, 50, 1, 33))
    else:
        demand['window_trips' if mode == 'window' else 'daily_trips'] = rng.choice((1, 40, 200, 700))
    if rng.random() < .5:
        demand['objective'] = rng.choice(('passengers', 'max_flights'))
    if rng.random() < .3:
        demand['od_timing'] = rng.choice(('proportional', 'compare'))
    start = rng.choice((390, 420, 1380))
    end = (start + rng.choice((45, 90, 150))) % 1440
    body = dict(version=1, vertiports=list(names), pairs=pairs, demand=demand,
                operating=dict(start=f'{start // 60:02d}:{start % 60:02d}', end=f'{end // 60:02d}:{end % 60:02d}', minutes=90),
                seed=dict(mode='fixed', value=rng.choice((1, 42, 2 ** 31 - 1))),
                fleet=[dict(vertiport=name, gates=3, aircraft=2, seats=10, aircraft_by_class={
                    size: rng.choice((0, 0, 1, 1, 2, 3)) for size in ('seat2', 'seat4', 'seat6')}) for name in names],
                scenario_date=rng.choice(('2026-09-11', '')))
    if rng.random() < .3:
        body['fleet_policy'] = rng.choice(('aam_mix', 'aam_mix', None))
    if rng.random() < .6:
        body['review_only'] = True
    if rng.random() < .3:
        body['demand_release'] = rng.choice(('spread', 'hour_start'))
    if rng.random() < .3:
        body['planning'] = rng.choice((dict(fato_headway_s=75), dict(phase_floor_s=dict(gate_out=205)), dict(native_air_allowance_s=0, turnaround_recovery_s=30.5)))
    if rng.random() < .25:
        body['manual'] = dict(want=rng.choice((True, True, False)), seats=rng.choice((None, '', 2, 4, '6')), vertiport=rng.choice((None, '', names[0])))
    if rng.random() < .2:
        body['pairs'] = odd_pairs(rng, pairs)
    if rng.random() < .2:
        body['fleet'] = odd_fleet(rng, body['fleet'])
    body.update(changes)
    return body


def odd_pairs(rng, pairs):
    """The same connections written the other way round, twice, to a deck itself or to one nobody knows."""
    pair = rng.choice(pairs)
    turned = {'from': pair['to'], 'to': pair['from']}
    return rng.choice(([*pairs, turned], [*pairs, dict(pair)], [turned], pairs[::-1], [*pairs, {'from': pair['from'], 'to': pair['from']}],
                       [{'from': 'Z', 'to': pair['to']}, *pairs], [{**pair, 'enabled': False}]))


def odd_fleet(rng, fleet):
    """A deck twice, left out or unknown, and counts as forms may send them."""
    row = rng.choice(fleet)
    counts = rng.choice((dict(seat4=9), dict(seat6=1, seat2=1, seat4=1), dict(seat4=-2, seat2=1), dict(seat4=None, seat6=2), dict(seat4='2'), dict(seat4=2.7),
                         dict(seat4=True), {}, None))
    changed = {**row, 'aircraft_by_class': counts}
    return rng.choice(([*fleet, dict(row)], [other for other in fleet if other is not row] or fleet, [*fleet, {**row, 'vertiport': 'Z'}], [{**row, 'vertiport': None}, *fleet],
                       *[[changed if other is row else other for other in fleet]] * 4))


BAD = [('vertiports', v) for v in ([], ['A'], None, [1, 2], ['A', 'B', None])]
BAD += [('pairs', v) for v in ([], None, [1, 'A'], [{}], [{'from': 1, 'to': 'B'}, 5])]
BAD += [('demand', v) for v in (None, {}, 5)]
BAD += [('demand.mode', v) for v in (None, 'x', 5, 'capacity', 'window', 'direct')]
BAD += [('demand.objective', v) for v in (None, 'speed', 'max_flights')]
BAD += [('demand.capacity_pct', v) for v in (0, 101, 50., True, '50', None, -3)]
BAD += [('demand.window_trips', v) for v in (0, 5., True, '7', None, -3, 2 ** 53)]
BAD += [('demand.daily_trips', v) for v in (0, 5., True, '7', None, -3, 2 ** 53, 2 ** 53 - 1)]
BAD += [('demand.od_timing', v) for v in (None, 'x', 'compare', 'proportional')]
BAD += [('demand.distribution', v) for v in (None, {}, dict(vertiports=[]), dict(vertiports=[1]), dict(vertiports=[dict(vertiport='A', departure_share=1)]),
        dict(vertiports=[dict(vertiport='A', departure_share=1), dict(vertiport='A', arrival_share=1)]),
        dict(vertiports=[dict(vertiport='A', departure_share='1.5'), dict(vertiport='B', arrival_share=' 2 ')]),
        dict(vertiports=[dict(vertiport='A', departure_share=1), dict(vertiport='B', arrival_share=-1)]),
        dict(vertiports=[dict(vertiport='A', departure_share=True, arrival_share='nan'), dict(vertiport=5, arrival_share=1)]),
        dict(vertiports=[dict(vertiport='A', departure_share=float('inf')), dict(vertiport='B', arrival_share=1)]),
        dict(vertiports=[dict(vertiport='A', departure_share=1, arrival_share=-.5), dict(vertiport=None, arrival_share=1)]))]
BAD += [('operating', v) for v in (None, {}, 7)]
BAD += [(f'operating.{end}', v) for end in ('start', 'end') for v in
        (None, '', '7:5', ' 08:00 ', '24:00', '23:60', '-1:00', '08:00:00', '0800', 800, 'a:b', '8:', '٠٨:٣٠', '00008:01', '99999999999999999999:00', '06:30')]
BAD += [('seed', v) for v in (None, {}, dict(mode='random', value=None), dict(mode='fixed'), 5)]
BAD += [('seed.value', v) for v in (0, -1, 1.5, True, '5', None, 7)]
BAD += [('fleet', v) for v in ([], None, [1], [{}], [dict(vertiport='A', aircraft_by_class=dict(seat8=2, seat4=1)), 'x'])]
BAD += [('fleet_policy', v) for v in ('', 'x', None, 'aam_mix', 5, False)]
BAD += [('review_only', v) for v in (True, False, 1, 'yes', None)]
BAD += [('demand_release', v) for v in (None, 'x', 'spread', 'hour_start')]
BAD += [('planning', v) for v in (None, {}, 5, [], dict(fato_headway_s=-1), dict(fato_headway_s='x'), dict(phase_floor_s=dict(climb=9999)), dict(other=1),
        dict(phase_floor_s=5), dict(arrival_entry_headway_s=0))]
BAD += [('manual', v) for v in (None, {}, [], [1], 5, 'x', dict(want=1), dict(want=True))]
BAD += [('manual', dict(want=True, seats=seats, vertiport=port)) for seats, port in
        ((3, None), (True, None), (2., 'A'), ('4', 'Z'), (6, 5), ([], ''), ('', 'B'), (None, 'A'), ('8', None), (4.5, None))]
BAD += [('scenario_date', v) for v in (None, 5, 0, '2026-12-25')]


def changed(rng, body):
    body = deepcopy(body)
    for path, value in rng.sample(BAD, rng.choice((1, 1, 2, 3))):
        at, *names = body, *path.split('.')
        for name in names[:-1]:
            at = at.get(name) if isinstance(at, dict) else None
        if isinstance(at, dict):
            if rng.random() < .1:
                at.pop(names[-1], None)
            else:
                at[names[-1]] = value
    return body


def summary(rng):
    keys = ('routed_pairs', 'initial_free_stands', 'arrival_gate_rejections', 'energy_rejected_options', 'energy_spill_events', 'closing_rejections',
            'network_schedulable_demand_passengers')
    given = {key: rng.choice((0, 0, 3)) for key in keys if key in ('initial_free_stands',) or rng.random() < .8}
    if rng.random() < .3:
        given['capacity'] = rng.choice(({}, dict(percent=5)))
    return given


def fleet_now(rng, given, ports=NAMES):
    """The aircraft as a day left them: some moved, some nearly empty."""
    rows, chosen = [], rng.random() < .4  # the aircraft of a day have a model, all or none
    for name, drawn in given['decks'].items():
        for i in range(rng.randrange(0, drawn['gates'])):
            row = dict(aircraft_id=f'UAM{len(rows) + 1:04d}', vertiport=name, stand=rng.choice((f'G{i + 1}', f'G{i + 1}', None, 'G9')), seats=rng.choice((2, 4, 6)))
            if rng.random() < .8:
                row['soc_pct'] = rng.choice((100., 60, 5., 0., rng.uniform(0, 100)))
            if chosen:
                row['asset_id'] = rng.choice(('joby_s4', 'x_57', 'kp2a', 'kp2a_skid'))
            rows.append(row)
    rng.shuffle(rows)
    return rows


def roofs(rng):
    """No buildings and no ground, or a plain one under every place."""
    if rng.random() < .6:
        return None
    return dict(ground=rng.choice((None, 0., 35.5, 'slope')), pad=rng.choice((0, 0, 20, 120)), lane=rng.choice((None, 0, 60, 200)),
                pilot=rng.choice(({}, dict(landing_rate_mps=.6, turn_capture_m=80.), dict(landing_rate_mps=.05), dict(landing_rate_mps=3.))),
                profile=rng.choice((None, dict(cruise_kt=90), dict(vertical_speed_fpm=100, landing_vertical_fpm=50), dict(vertical_speed_fpm=1500, landing_vertical_fpm=1000))))


class Roofs:
    def __init__(self, pad, lane):
        self.pad, self.lane = pad, lane

    def top_agl(self, latitude, longitude, radius):
        return self.pad if radius <= 15 else self.lane


def survey_of(records, given):
    from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey

    def slope(longitude, latitude):
        return 40 * abs(longitude - 126.9) + 300 * abs(latitude - 37.5)

    ground = given['ground']
    elevation = slope if ground == 'slope' else None if ground is None else (lambda longitude, latitude: ground)
    return PlanningSurvey(records, elevation, Roofs(given['pad'], given['lane']), given['pilot'], given['profile'])


COMMAS = True


def cases(rng, count):
    for index in range(count):
        kind = rng.random()
        if kind < .5:
            body = request(rng, NAMES[:rng.choice((2, 3))])
            yield 'validate', rng.choice((None, [], 5, 'x', {})) if rng.random() < .02 else body if rng.random() < .15 else changed(rng, body)
        elif kind < .6:
            yield 'empty', summary(rng)
        elif kind < .7:
            given = world(rng)
            yield 'fleet', given, request(rng, list(given['decks'])), rng.choice((None,) * 9 + ('seat8', 'seat6'))
        elif kind < .85:
            given = world(rng)
            pairs = [dict(zip(('from', 'to'), rng.sample([*given['decks'], *(['Z'] if rng.random() < .05 else [])], 2))) for _ in range(rng.choice((1, 2, 3)))]
            if rng.random() < .1:
                pairs.append({'from': 'A', 'to': 'A'})
            yield 'timings', given, pairs, dict(all_options=rng.random() < .6, planning=rng.choice((None, dict(phase_floor_s=dict(takeoff=90)), dict(native_air_allowance_s=10)))), \
                rng.choice((None, None, dict(cruise_kt=80), dict(taxi_out_kt=5))), roofs(rng)
        else:
            given = world(rng)
            while given['odd'] and given['odd'][1] == 'no layout':  # nothing is dispatched from a deck without one
                given = world(rng)
            names = list(given['decks'])
            asked = request(rng, names)
            if rng.random() < .05:
                asked['vertiports'] = [*names, 'Z'] if rng.random() < .5 else ['Z', *names[:1]]
                if rng.random() < .5:
                    asked['demand']['distribution']['vertiports'].append(dict(vertiport='Z', departure_share=1, arrival_share=1))
            yield 'generate', given, asked, fleet_now(rng, given) if rng.random() < .25 else None, roofs(rng), rng.choice((False, False, True)), \
                [rng.choice((100, 95, 80, 60, 40, 20, 7)) for _ in range(rng.choice((0, 1, 2, 4, 6)))]


def refused(action):
    from solutions.aam.integrated_operations.mission.plan_generation import GenerationError
    try:
        return action()
    except GenerationError as error:
        return 'refused', str(error), error.field


def run(case):
    from solutions.aam.integrated_operations.mission import plan_generation
    what, *given = case
    if what == 'validate':
        raw = given[0]
        asked = refused(lambda: plan_generation.validate_request(raw))
        seed = raw.get('seed') if isinstance(raw, dict) else None
        if isinstance(asked, dict) and not (isinstance(seed, dict) and seed.get('mode') == 'fixed'):
            assert type(asked['seed']) is int and 1 <= asked['seed'] < 2 ** 31
            asked['seed'] = 'drawn'
        return asked
    if what == 'empty':
        return plan_generation._empty_reason(given[0])
    ports, network = make(given[0])
    if what == 'fleet':
        _, asked, partial = given
        stands = {p['id']: [g['id'] for g in (p['layout'] or {}).get('gates') or ()] for p in ports}
        layouts = {p['id']: p['layout'] for p in ports if p['layout']}
        if partial:  # what an older request may still say
            fleet = [{**row, 'aircraft_by_class': {**row['aircraft_by_class'], partial: 2}} for row in asked['fleet']]
            return plan_generation._fleet_rows({'fleet': fleet}, stands)
        checked = refused(lambda: plan_generation.validate_request(asked))
        return refused(lambda: plan_generation._fleet_rows(checked, stands, layouts)) if isinstance(checked, dict) else checked
    if what == 'timings':
        _, pairs, options, profile, over = given
        steps = []
        found = plan_generation.build_timings(pairs, ports, network, profile, on_step=lambda *step: steps.append(step),
                                              survey=survey_of(ports, over) if over else None, **options)
        return list(found[0].items()), found[1], list(found[2].items()), steps
    _, asked, fleet, over, preview, shares = given
    checked = refused(lambda: plan_generation.validate_request(asked))
    if not isinstance(checked, dict):
        return checked
    cache, answers = {}, []
    for share in [None, *(shares if checked['demand_mode'] == 'capacity' else ())]:
        body = checked if share is None else {**checked, 'capacity_pct': share}
        said = []
        answers.append(refused(lambda: plan_generation.generate(
            body, vertiports=lambda: list(ports), network=lambda: network, on_progress=lambda *step: said.append(step), fleet_override=deepcopy(fleet),
            capacity_cache=cache if shares else None, preview=preview, survey_factory=(lambda records: survey_of(records, over)) if over else None)))
        answers.append(said)
        if isinstance(answers[-2], dict) and 'review' in answers[-2]:
            made = answers[-2]
            assert made['summary'] is made['answer']['summary'] is made['review']['summary'] and made['notes'] is made['answer']['notes']
    return answers
