"""solutions/aam/integrated_operations/mission/scenario_observation.py: the panels of a day, asked of a small one that flies.

A case is a day of a few aircraft between two decks and a row of moments at which a browser asks. The ground crew remember when
they were asked before, so the questions come in rows, with small and large steps, with a clock that is put back in between and
with another day after it. The answers are compared as the browser gets them: as text.
"""
import functools
import json
import re

STRICT_NUMBERS = True
COMMAS = True
COMPARE_INPUTS = False

HEADER = ('flight_plan_id,aircraft_id,seat_capacity,passenger_count,origin_vertiport_id,destination_vertiport_id,'
          'departure_stand_id,departure_fato_id,arrival_stand_id,arrival_fato_id,off_block_time,touchdown_time,flight_status,'
          'scenario_date')
PATTERNS = (None, None, 'row', 'double', 'court')
STEPS = (.2, 1., 1.6, 5., 12., 12., 30., 60., 150.)
# An aircraft that waits for a carrier: only here the reference wrote the time first. A record has one order (session_day.py).
WAITS = re.compile(r'("action": "ground_wait", )("updated_s": [-+.0-9eE]+)(, )("reason": "(?:[^"\\]|\\.)*", "blocked_by": \[[^\]]*\])')
PANELS = ('passengers', 'vertiports', 'pilots', 'vertiport', 'aircraft')


def cases(rng, count):
    for _ in range(count):
        ports = [dict(pattern=rng.choice(PATTERNS), gates=rng.choice((4, 4, 6)), heading_deg=rng.choice((0, 0, 37.5)),
                      platform_height_m=rng.choice((20, 8.5)), robots=rng.choice((None, None, 1))) for _ in range(2)]
        seats = [rng.choice((2, 4, 4, 6, 8)) for _ in range(rng.choice((1, 2, 3, 4)))]
        rows, serial = [], 0
        rush, together = rng.choice((900, 900, 30)), rng.random() < .3  # all at once and from one deck: some have to wait
        for index, seat in enumerate(seats):
            off, here = 6*3600+rng.randrange(0, rush), 0 if together else rng.randrange(2)
            stands = [f'G{index+1}', f'G{index+1}']
            for _ in range(rng.choice((1, 2, 2))):
                serial += 1
                rows.append([f'F{serial}', f'A{index+1}', seat, rng.randrange(0, seat+1), f'VP{here+1}', f'VP{2-here}', stands[0],
                             'F1', stands[1], 'F2', off, off+rng.randrange(700, 1000)])
                here, off = 1-here, off+rng.randrange(1300, 2400)
        moments = []
        for _ in range(rng.choice((8, 14, 20))):
            what = rng.random()
            moments.append(['reset' if what < .04 else 'day' if what < .07 else rng.choice(STEPS),
                            rng.sample(PANELS, rng.choice((1, 2, 3)))+['passengers'], rng.randrange(8), rng.random() < .3])
        yield dict(ports=ports, rows=rows, moments=moments, start=rng.choice((0., 0., 400., 900.)),
                   ground=rng.random() < .7, operators=rng.random() < .5, state=rng.choice(('playing', 'paused')))


@functools.lru_cache(maxsize=64)
def deck(identifier, latitude, longitude, settings):
    from models.vertiport_layout import generate_layout, validate_definition
    settings = dict(settings)
    robots, pattern = settings.pop('robots'), settings.pop('pattern')
    if pattern:
        settings['pattern'] = pattern
    definition = validate_definition({'name': '여의도' if identifier == 'VP1' else '봉천', 'latitude': latitude, 'longitude': longitude,
                                      'fatos': [{'role': 'takeoff'}, {'role': 'landing'}], **settings})
    layout = generate_layout(definition)
    if robots:
        layout['carrier_count'] = robots
    return {**definition, 'id': identifier, 'layout': layout}


def day_of(case):
    from engine.simulation.scenario_engine import ScenarioEngine
    from models import flight_schedule, route_network
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
    from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
    ports = [deck(name, latitude, longitude, tuple(sorted(settings.items(), key=lambda item: item[0]))) for (name, latitude, longitude), settings
             in zip((('VP1', 37.525, 126.920), ('VP2', 37.478, 126.941)), case['ports'])]
    nodes = [{'id': 'WP1', 'name': '영등포', 'latitude': 37.515, 'longitude': 126.925, 'altitude_m': 304.8, 'altitude_reference': 'agl'}]
    links = [{'id': f'L{i}', 'from': start, 'to': end, 'segment': kind, 'width_m': None, 'name': ''} for i, (start, end, kind) in enumerate((
        ('fato:VP1:F1', 'WP1', 'C'), ('WP1', 'fato:VP2:F2', 'G'), ('fato:VP2:F1', 'WP1', 'C'), ('WP1', 'fato:VP1:F2', 'G')))]
    clock = flight_schedule.clock_text
    text = '\n'.join([HEADER, *(','.join(map(str, [*row[:10], clock(row[10]), clock(row[11]), 'ready', '2026-10-10'])) for row in case['rows'])])
    schedule = flight_schedule.read_schedule(text+'\n', vertiports=ports)
    engine = ScenarioEngine(schedule, vertiports=ports, network=route_network.network(nodes, links, ports),
                            ground_control=VertiportGroundControl() if case['ground'] else None,
                            vertiport_operators=VertiportOperators(ports) if case['operators'] else None)
    engine.advance(engine.time_s+case['start'])
    return engine


def run(case):
    from solutions.aam.integrated_operations.mission.scenario_observation import ScenarioObservation
    text = lambda answer: WAITS.sub(r'\1\4\3\2', json.dumps(answer, ensure_ascii=False, allow_nan=False))  # noqa: E731
    view, told = ScenarioObservation(), []
    view.engine, view.state = day_of(case), case['state']
    for step, panels, turn, inner in case['moments']:
        engine = view.engine
        if step == 'reset':
            engine.reset()
        elif step == 'day':  # the next day has other crew
            engine = view.engine = day_of(case)
        else:
            engine.advance(engine.time_s+step)
        fleet = list(engine.aircraft)
        for panel in panels:
            if panel == 'vertiport':
                told.append(text(view.vertiport(('VP1', 'VP2', 'VP1', 'VP2', 'VP9')[turn % 5])))
            elif panel == 'aircraft':
                name = fleet[turn % len(fleet)]
                told.append(text(view.aircraft((name, f'scenario:{name}', 'A9')[turn % 3])))
            else:
                told.append(text(getattr(view, {'vertiports': 'vertiport_summary', 'pilots': 'pilot_operations'}.get(panel, panel))()))
        if inner:
            told.append(text(view._gathering(engine.time_s-turn*100.)))
            told.append(text([view._movement(aircraft, port) for aircraft in engine.aircraft.values() for port in ('VP1', 'VP2')]))
    return told
