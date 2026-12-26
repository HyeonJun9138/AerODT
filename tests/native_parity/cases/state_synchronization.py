"""engine/live_twin/composition/state_synchronization.py: the live tick over provider aircraft and satellites, tick after tick.

A case is a run of the synchronizer: what the providers have delivered at each tick, what the operator has chosen, and which of
the entities of the tick before come back.
"""
import importlib.util
import math
from pathlib import Path
from types import SimpleNamespace

_spec = importlib.util.spec_from_file_location('state_synchronization_orbits', Path(__file__).with_name('satellite_trajectory.py'))
orbits = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(orbits)

MODELS = ('constant_velocity_v1', 'coordinated_turn_v1', 'coordinated_turn_v1', None, 'gone_v1')
EXAMPLE = dict(entity_id='test:a', name='A', kind='aircraft', position_ecef_m=(-3e6, 4e6, 3.9e6), velocity_ecef_mps=(10., 200., -30.), latitude_deg=37.5,
               longitude_deg=127., altitude_m=9000., heading_deg=90., state_time=100., observation_time=95., received_time=96., orbit_epoch=None,
               derivation='observed', quality='valid', source='test', model_id='m', visual_asset_id='v', valid_until=155.)


def cases(rng, count):
    while True:
        yield ('pieces', pieces(rng)) if rng.random() < .3 else ('run', watched(rng) if rng.random() < .15 else flight(rng))


def pieces(rng):
    """One prior state carried on, and two headings."""
    entity = dict(EXAMPLE, kind=rng.choice(('aircraft', 'aircraft', 'satellite', 'uam')), heading_deg=rng.choice((None, 0, 359.5, rng.uniform(0, 360))),
                  velocity_ecef_mps=rng.choice((None, (0., 0., 0.), (0, 0, 0), tuple(rng.uniform(-300, 300) for _ in range(3)))),
                  valid_until=rng.choice((None, 100., 99., 100, 155., rng.uniform(80, 160))), discontinuity=rng.random() < .3,
                  latitude_deg=rng.choice((90., -90., rng.uniform(-90, 90))), longitude_deg=rng.uniform(-180, 180), continuity_id=rng.randrange(3))
    heading = lambda: rng.choice((None, 0., 180, 359., 1., rng.uniform(0, 360)))
    return entity, rng.choice((100., 100, 99., 155., 160, rng.uniform(90, 200))), rng.choice((None, 0., 0, 3., -2.5, rng.uniform(-3, 3))), \
        rng.random() < .8, heading(), heading(), rng.choice((0., 1., rng.random()))


class Plane:
    def __init__(self, rng, name, start):
        self.rng, self.id, self.at = rng, name, start
        self.latitude, self.longitude, self.altitude = rng.uniform(33, 39), rng.uniform(124, 131), rng.uniform(0, 12000)
        if rng.random() < .05:
            self.latitude, self.longitude = rng.choice((89.9, -89.9, 0.)), rng.choice((179.99, -180., 0.))
        self.speed, self.track, self.climb, self.turn = rng.uniform(0, 260), rng.uniform(0, 360), rng.uniform(-10, 10), rng.choice((0., 0., 1., 3., -3., 4.))

    def report(self, now):
        rng, dt = self.rng, now - self.at
        self.at = now
        self.track = (self.track + self.turn*dt) % 360
        self.latitude = max(-90., min(90., self.latitude + math.cos(math.radians(self.track))*self.speed*dt/111320))
        self.longitude = (self.longitude + math.sin(math.radians(self.track))*self.speed*dt/88000 + 180) % 360 - 180
        row = dict(id=self.id, name=rng.choice(('KAL1', '', None, '대한 1')), latitude=self.latitude, longitude=self.longitude, altitude_m=self.altitude,
                   speed_mps=self.speed, track_deg=rng.choice((self.track, self.track, round(self.track), 360.)), vertical_rate_mps=self.climb,
                   observed_at=now - rng.choice((0., 0., 1., 4.5, 12)))
        trouble = rng.random()
        if trouble < .03:
            row['latitude'] = min(90., row['latitude'] + rng.choice((.03, .044, .046, .05, 1.)))
        elif trouble < .05:
            row['speed_mps'] = rng.choice((450, 450.0001, 451, 0))
        elif trouble < .07:
            row['vertical_rate_mps'] = rng.choice((150, -150, 150.1, -151))
        elif trouble < .12:
            row['observed_at'] = now + rng.choice((-20., -60., -75., -300., -301, -400, 2., 1.5, 3., 5.))
        elif trouble < .13:
            row['track_deg'] = rng.choice((None, 'nan', '90'))
        return row


def flight(rng):
    start = rng.choice((0., 1000., orbits.EPOCH_ZERO_S + 28010*86400. + rng.uniform(0, 3e5)))
    planes = {source: [Plane(rng, f'{source[:2]}{index}', start) for index in range(rng.randrange(0, 5))] for source in ('opensky', 'saved')}
    catalogues = []
    if rng.random() < .4:
        start = 1788912000. + rng.uniform(0, 5e5)
        for plane in (*planes['opensky'], *planes['saved']):
            plane.at = start
        for _ in range(rng.choice((1, 1, 2))):
            entries = [entry(rng, index) for index in range(rng.choice((0, 1, 6, 20)))]
            if rng.random() < .3:
                entries += [rng.choice((None, {}, dict(orbits.message(rng, 5), **rng.choice(orbits.BAD_FIELDS)))) for _ in range(3)]
            catalogues.append(rng.choice((list, list, tuple))(entries) if rng.random() < .97 else {'not': 'a list'})
    settings = dict(retention_seconds=rng.choice((300, 300., 30)), sweep_seconds=rng.choice((20., 20, 2., 0.)), history=rng.random() < .5,
                    wanted=rng.choice((None, None, True, True, False)), view=rng.random() < .7)
    if rng.random() < .3:
        settings['aircraft'] = rng.choice(({'correction_seconds': 0}, {'correction_seconds': 1.5, 'max_innovation_m': 200}, {'innovation_gap_fraction': 0},
                                           {'max_bridge_gap_seconds': 10}, {'max_extrapolation_seconds': 5, 'visual_asset_id': 'other'}))
    if rng.random() < .2:  # another library: how a turn is measured, how far around the view a satellite is carried
        settings['turning'], settings['margin'] = {'max_turn_rate_dps': 1.5, 'turn_blend': rng.choice((.3, 1))}, rng.choice((0, 15.))
    if rng.random() < .1:
        settings['left out'] = rng.sample(('max_turn_rate_dps', 'turn_blend', 'innovation_gap_fraction', 'view_margin_deg', 'visual_asset_id'), 2)
    if rng.random() < .2:  # what a synchronizer does when nobody says anything
        del settings['retention_seconds'], settings['sweep_seconds']
    exact = rng.random() < .25  # whole seconds, so that ages and gaps are exactly as large as the rules just allow
    if exact:
        start = float(round(start))
        for plane in (*planes['opensky'], *planes['saved']):
            plane.at = start
    now, ticks, records = start, [], {}
    policy = policy_of(rng)
    view = rng.choice(orbits.VIEWS)
    for index in range(rng.randrange(2, 16)):
        now += rng.choice((.2, 1., 1, 5., 5., 10., rng.uniform(0, 30))) if rng.random() < .94 else rng.choice((-3., 0., 61., 76., 200., 301., 400.))
        if exact:
            now = round(now) + rng.choice((0., 0., 0., 60., 63., 75., 300.))
        for source, fleet in planes.items():
            if fleet and rng.random() < .5:
                rows = [plane.report(now) for plane in fleet if rng.random() < .85]
                if source == 'opensky':
                    rows = {'time': now, 'states': [[row['id'], row['name'], 'x', row['observed_at'], now, row['longitude'], row['latitude'], 1., False,
                                                     row['speed_mps'], row['track_deg'], row['vertical_rate_mps'], None, row['altitude_m'], None, False, 0]
                                                    for row in rows]}
                records[source] = (f'{source}:{index}', 'opensky_states' if source == 'opensky' else 'aircraft_v1', now - .5, rows)
        if catalogues and (index == 0 or rng.random() < .1):
            records['celestrak'] = (f'celestrak:{index}', 'celestrak_gp', now, rng.choice(catalogues))
        if rng.random() < .1:
            policy = policy_of(rng)
        if rng.random() < .1:
            view = rng.choice(orbits.VIEWS)
        moment = now if rng.random() < .99 else rng.choice((math.nan, math.inf))
        ticks.append(dict(target=moment, records=list(records.values()), policy=policy, view=view if settings['view'] else None,
                          previous=rng.choice(('all', 'all', 'all', 'all', 'all', 'none', 'reversed', 'some', 'renewed', 'twice', 'moved'))
                          if rng.random() < .995 else 'unseen', order=rng.choice(('as they came',) * 8 + ('again', 'last first')),
                          paths=rng.choice((None, None, 0., 3., 61., math.nan)) if rng.random() < .5 else 'none'))
    return settings, ticks


def watched(rng):
    """One catalogue under a view for a minute or two in small steps: the sweep goes around it more than once."""
    names = rng.sample(range(1, 339999), rng.randrange(3, 60)) + rng.choice(([], [339999, 340000]))
    healthy = lambda name: dict(orbits.message(rng, name), EPOCH=f'2026-09-{rng.randrange(6, 9):02d}T{rng.randrange(24):02d}:10:{rng.uniform(0, 59.9):09.6f}')
    catalogues = [[healthy(name) for name in names] for _ in range(2)]
    settings = dict(history=False, wanted=None, view=True)
    if rng.random() < .5:
        settings.update(retention_seconds=300, sweep_seconds=rng.choice((20., 7, 60.)))
    if rng.random() < .3:
        settings['turning'], settings['margin'] = {}, rng.choice((0, 15., -5.))
    elif rng.random() < .5:
        settings['left out'] = ('view_margin_deg',)
    now, view, chosen, ticks = 1788912000. + rng.uniform(0, 4e4), rng.choice(orbits.VIEWS[2:]), 0, []
    for index in range(rng.randrange(8, 30)):
        now += rng.choice((1., 2.5, 5., 5., rng.uniform(.1, 9), 0. if index % 5 else -4.))
        if rng.random() < .06:
            view = rng.choice(orbits.VIEWS)
        if rng.random() < .04:
            chosen = 1 - chosen
        ticks.append(dict(target=now, records=[(f'celestrak:{chosen}', 'celestrak_gp', 1788912000., catalogues[chosen])], policy=None, view=view,
                          previous='all', paths='none'))
    return settings, ticks


def entry(rng, index):
    message = orbits.message(rng, rng.choice((25544, 1000 + index, 1000 + index, 339999 + index % 2, 0, 1, 999999999, 1000000000)))
    if rng.random() < .1:  # an orbit that ends in the air
        message.update(MEAN_MOTION=17.1, ECCENTRICITY=.02, BSTAR=.1)
    return message


def policy_of(rng):
    if rng.random() < .15:
        return None
    policy = dict(enabled=rng.random() < .85, model=rng.choice(MODELS), prediction=rng.random() < .8, prediction_seconds=rng.choice((15., 30, 60.)),
                  prediction_model=rng.choice((None, 'same_as_estimation', *MODELS, *MODELS, 'unknown', 'gru_direct_v1_1')), uam_prediction=rng.random() < .8,
                  uam_prediction_seconds=rng.choice((60., 20)), uam_prediction_model=rng.choice((None, 'uam_intent', 'unknown', *MODELS)))
    return {name: policy[name] for name in policy if rng.random() < .85}


def run(case):
    kind, given = case
    return run_pieces(*given) if kind == 'pieces' else run_flight(*given)


def run_pieces(fields, target, turn, extrapolate, before, after, gain):
    from engine.contracts.live import TwinEntity
    from engine.live_twin.composition import state_synchronization as module
    entity = TwinEntity(**fields)
    return (module.carry_seconds(entity, target), module.predicted_state(entity, target, turn, extrapolate), module.predicted_position(entity, target),
            module.advance_previous(entity, target, turn, extrapolate), module.advance_previous(entity, target), module.blend_heading(before, after, gain))


def run_flight(settings, ticks):
    from dataclasses import replace
    from data.ingestion.aircraft_prediction_history import AircraftPredictionHistory
    from engine.contracts.live import TwinEntity
    from engine.live_twin.composition.state_synchronization import LiveSynchronizer
    from engine.live_twin.domains.aircraft.model_setup import load_definitions
    from models.ai_models import SAME_AS_ESTIMATION
    from models.uam_intent_model import MODEL_ID
    names = {'uam_intent': MODEL_ID, 'same_as_estimation': SAME_AS_ESTIMATION}
    definitions, history = load_definitions(), AircraftPredictionHistory() if settings['history'] else None
    definitions['aircraft'].update(settings.get('aircraft', {}))
    if 'turning' in settings:
        definitions['aircraft_models'][1].update(settings['turning'])
        definitions['satellite']['view_margin_deg'] = settings['margin']
    for part in (definitions['aircraft'], definitions['satellite'], *definitions['aircraft_models']):
        for name in settings.get('left out', ()):
            part.pop(name, None)
    now = {}
    view = {'view': lambda: now['view']} if settings['view'] else {}
    wanted = settings['wanted'] if settings['wanted'] is None else lambda kind: settings['wanted']
    twin = LiveSynchronizer(definitions, **{name: settings[name] for name in ('retention_seconds', 'sweep_seconds') if name in settings},
                            estimation=lambda: now['policy'], prediction_history=history, wanted=wanted, **view)
    made, entities, answers = {}, (), []
    uam = TwinEntity(**dict(EXAMPLE, entity_id='scenario:U1', kind='uam', altitude_m=300., velocity_ecef_mps=(-30., -20., 5.)))
    for tick in ticks:
        now = dict(tick, policy=tick['policy'] and {key: names.get(value, value) if isinstance(value, str) else value for key, value in tick['policy'].items()})
        for key, style, received, payload in tick['records']:
            made.setdefault(key, SimpleNamespace(source=key.partition(':')[0], format=style, received_time=received, provenance='live', payload=payload))
        sources = [made[record[0]] for record in tick['records']]
        if tick.get('order') == 'again':  # a source of aircraft twice in a tick; a catalogue comes once (SourceRecords keeps one record of a source)
            sources += [record for record in sources if record.format != 'celestrak_gp'][:2]
        elif tick.get('order') == 'last first':
            sources = sources[::-1]
        try:
            entities = twin.synchronize(sources, tick['target'], previous(tick['previous'], entities, replace))
        except (ValueError, ZeroDivisionError, KeyError, TypeError) as error:
            # An error in the middle of a tick; the synchronizer goes on with the next one.
            answers.append((type(error).__name__, str(error) if isinstance(error, ValueError) else ''))
            if not isinstance(error, ValueError):
                break
            continue
        answers.append((entities, dict(sorted(twin._turn.items())), {name: set(held) for name, held in twin._overhead.items() if held}))
        if tick['paths'] != 'none':
            asked = [*entities[:3], *entities[-2:], uam]
            answers.append([twin.trajectory(entity, None if tick['paths'] is None else entity.state_time + tick['paths']) for entity in asked])
            answers.append([twin.trajectory(replace(uam, kind='ship')), twin.trajectory(replace(uam, kind='satellite', entity_id='celestrak:none')),
                            twin.trajectory(replace(uam, kind='satellite', entity_id='nobody:1'))])
            policy, drawing = twin.policy(), twin.prediction_model()
            # A network says in which folder it lies, and that is another one on each side.
            answers.append((policy, twin.aircraft_model(), drawing if drawing is None or 'directory' not in drawing else drawing['model_id'],
                            twin.uam_prediction_model(policy)))
        if history is not None:
            answers.append([history.read(entity.entity_id) for entity in entities])
    return answers


def previous(style, entities, replace):
    if style == 'none':
        return ()
    if style == 'reversed':
        return entities[::-1]
    if style == 'some':
        return entities[1::2]
    if style == 'twice':  # the later one counts, in the place of the first
        return [*entities, *(replace(entity, continuity_id=entity.continuity_id + 5) for entity in entities[:2])]
    if style == 'moved':  # as the World might correct them, and entities of another kind
        return [*(replace(entity, state_time=entity.state_time - 1, velocity_ecef_mps=None, heading_deg=None) for entity in entities),
                *(replace(entity, kind='uam', entity_id='x' + entity.entity_id) for entity in entities[:2]),
                *(replace(entity, observation_time=None, entity_id='y' + entity.entity_id) for entity in entities[:2])]
    if style == 'unseen':  # an aircraft without the time of its observation is an error as soon as somebody reports it
        return [replace(entity, observation_time=None) for entity in entities]
    if style == 'renewed':
        return [replace(entity) for entity in entities]
    return entities
