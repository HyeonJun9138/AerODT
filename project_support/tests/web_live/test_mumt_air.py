"""AirTeamingRun (digital_twin/runtime/mumt_air/run.py): the fighter–UAV teaming scenarios.

The shipped scenarios (data/simulation/examples/mumt_air) run on a synthetic ground: a 250 m plain
with one east-west ridge south of the breakthrough mission's type A site, so the runs are fast and the
terrain masking has something to hide behind. Small hand-made scenarios check the sensor physics
one effect at a time: jamming notch and burn-through, direction finding with and without GNSS
jamming, datalink loss and delegated authority.
"""
import copy
import json
import math
import re
import time
from pathlib import Path

import pytest

from digital_twin.contracts.mumt_air import AIRCRAFT_MODELS, EVENT_KINDS, ROLES
from digital_twin.runtime.mumt_air.run import AirTeamingRun
from digital_twin.simulation.mumt.geo import GeoConverter
from digital_twin.simulation.mumt_air import jamming as ew
from digital_twin.simulation.mumt_air.auction import Bid, run_auction
from digital_twin.simulation.mumt_air.geolocation import BearingFix
from digital_twin.simulation.mumt_air.terrain_masking import HorizonTable, MaskingGrid, exposure_seconds

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / 'data/simulation/examples/mumt_air'
SCENARIOS = ('air_defense_breakthrough', 'sky_patrol', 'moving_target_hunt')
HANGUL = re.compile('[가-힣]')


def ridge_ground(lat, lon):
    """A 250 m plain with an east-west ridge (700 m high, ~1.3 km wide) south of the breakthrough mission's type A site."""
    window = 0.5 * (math.tanh((lon - 127.40) / 0.01) - math.tanh((lon - 127.80) / 0.01))
    return 250.0 + 700.0 * window * math.exp(-((lat - 38.035) / 0.006) ** 2)


def flat_ground(lat, lon):
    return 200.0


def scenario(name):
    return json.loads((EXAMPLES / f'{name}.json').read_text(encoding='utf-8'))


_FINISHED = {}


def finished_run(name):
    """The scenario run to its end once (on the ridge ground, seed 0), with a snapshot every 5 s
    and the phase index seen at every slow tick."""
    if name not in _FINISHED:
        run = AirTeamingRun(ridge_ground, seed=0)
        run.load(scenario(name))
        snapshots, phase_indices = [run.snapshot()], []
        while not run.finished and run.sim_time_s < 2400.0:
            run.step()
            if run.step_count % 10 == 0:
                phase_indices.append(run.machine.index)
            if run.step_count % 50 == 0:
                snapshots.append(run.snapshot())
        snapshots.append(run.snapshot())
        _FINISHED[name] = (run, snapshots, phase_indices)
    return _FINISHED[name]


# ------------------------------------------------------------------- small scenarios


ORIGIN = (38.0, 127.5)
GEO = GeoConverter(ORIGIN[1], ORIGIN[0])


def at(east_m, north_m):
    """Latitude and longitude of a local point (the run uses the same flat frame about ORIGIN)."""
    lon, lat = GEO.xy_to_lonlat(east_m, north_m)
    return lat, lon


def plane(ident, model, role, east_m, north_m, altitude, **extra):
    lat, lon = at(east_m, north_m)
    entry = {'id': ident, 'callsign': ident, 'role': role, 'model': model,
             'start': {'latitude': lat, 'longitude': lon, 'altitude': altitude, 'heading': 0.0}}
    entry.update(extra)
    return entry


def mini(aircraft, threats=(), jammers=(), targets=(), tasks=(), phases=None, parameters=None):
    return {
        'id': 'mini', 'title': '시험', 'origin': {'latitude': ORIGIN[0], 'longitude': ORIGIN[1]}, 'maxS': 1800,
        'aircraft': list(aircraft), 'threats': list(threats), 'jammers': list(jammers), 'targets': list(targets),
        'tasks': list(tasks), 'parameters': parameters or {},
        'phases': phases or [{'id': 'wait', 'name': '대기', 'detail': '', 'until': {'after': 100000}, 'maxS': 100000}],
    }


# ------------------------------------------------------------------- scenarios end to end


@pytest.mark.parametrize('name', SCENARIOS)
def test_each_scenario_runs_to_finished_with_its_phases_in_order(name):
    run, snapshots, phase_indices = finished_run(name)
    assert run.finished, f'{name} stopped at {run.sim_time_s:.0f} s'
    last = snapshots[-1]
    assert last['finished'] and last['phase'] is None
    assert all(row['state'] == 'done' for row in last['phases'])
    starts = [row['startS'] for row in last['phases']]
    ends = [row['endS'] for row in last['phases']]
    assert starts == sorted(starts) and all(end >= start for start, end in zip(starts, ends))
    assert phase_indices == sorted(phase_indices), 'phases go forward only'
    assert set(range(len(last['phases']))) <= set(phase_indices) | {len(last['phases'])}
    assert 900.0 <= run.sim_time_s <= 1800.0, f'{name} lasted {run.sim_time_s:.0f} s (15–30 min wanted)'
    # The scenario ended by its own last phase (everyone home), not by the time limit.
    assert run._finish_reason == 'phases'
    blue = [a for a in last['aircraft'] if a['side'] == 'blue']
    assert all(a['state'] in ('done', 'lost') for a in blue)
    assert not any(a['state'] == 'lost' for a in blue if AIRCRAFT_MODELS[a['model']]['manned']), 'the manned lead comes home'
    assert sum(a['state'] == 'lost' for a in blue) <= 1
    assert last['metrics']['targetsDestroyed'] == last['metrics']['targetsTotal'] > 0


def check_snapshot(snapshot):
    """Keys and types of the contract (plus the fields the page asked for)."""
    number = (int, float)
    assert isinstance(snapshot['simTimeS'], number) and isinstance(snapshot['finished'], bool)
    assert set(snapshot['scenario']) == {'id', 'title', 'summary'}
    phase = snapshot['phase']
    if phase is not None:
        assert set(phase) == {'index', 'id', 'name', 'detail'} and isinstance(phase['index'], int)
        assert HANGUL.search(phase['name']) and HANGUL.search(phase['detail'])
    for row in snapshot['phases']:
        assert set(row) == {'id', 'name', 'state', 'startS', 'endS'} and row['state'] in ('pending', 'active', 'done')
    for a in snapshot['aircraft']:
        for key in ('id', 'callsign', 'role', 'side', 'model', 'latitude', 'longitude', 'altitude', 'heading', 'pitch',
                    'roll', 'speed', 'state', 'task', 'link', 'gnss', 'weapons', 'leaderID'):
            assert key in a, key
        assert a['role'] in ROLES and a['side'] in ('blue', 'red') and a['model'] in AIRCRAFT_MODELS
        assert a['state'] in ('flying', 'lost', 'rtb', 'done') and isinstance(a['task'], str) and a['task']
        assert all(isinstance(a[key], number) for key in ('latitude', 'longitude', 'altitude', 'heading', 'pitch', 'roll', 'speed'))
        assert 0.0 <= a['heading'] < 360.0
        manned = AIRCRAFT_MODELS[a['model']]['manned']
        if a['side'] == 'blue' and not manned:
            assert set(a['link']) == {'quality', 'state'} and 0.0 <= a['link']['quality'] <= 1.0
            assert a['link']['state'] in ('good', 'degraded', 'lost')
        else:
            assert a['link'] is None and a['leaderID'] is None
        assert a['gnss']['state'] in ('ok', 'jammed') and isinstance(a['gnss']['errorM'], number)
        assert all(isinstance(name, str) and isinstance(count, int) for name, count in a['weapons'].items())
    ids = {a['id'] for a in snapshot['aircraft']}
    manned_ids = {a['id'] for a in snapshot['aircraft'] if AIRCRAFT_MODELS[a['model']]['manned'] and a['side'] == 'blue'}
    for a in snapshot['aircraft']:
        if a['side'] == 'blue' and not AIRCRAFT_MODELS[a['model']]['manned'] and a['leaderID'] is not None:
            assert a['leaderID'] in manned_ids
    for th in snapshot['threats']:
        for key in ('id', 'type', 'name', 'latitude', 'longitude', 'altitude', 'state', 'estimate', 'radar', 'engagementRangeM'):
            assert key in th, key
        assert th['state'] in ('unknown', 'located', 'jammed', 'suppressed', 'destroyed')
        if th['estimate'] is not None:
            assert set(th['estimate']) == {'latitude', 'longitude', 'errorM', 'altitude'}
        if th['radar'] is not None:
            assert set(th['radar']) == {'on', 'rangeM', 'coverage'}
            if th['radar']['on']:
                coverage = th['radar']['coverage']
                assert len(coverage) == 72 and all(len(row) == 2 for row in coverage)
                bearings = [row[0] for row in coverage]
                assert bearings == sorted(bearings) and 0.0 <= bearings[0] and bearings[-1] < 360.0
    for j in snapshot['jammers']:
        assert {'id', 'side', 'kind', 'latitude', 'longitude', 'altitude', 'on'} <= set(j)
        assert j['kind'] in ('radar', 'datalink', 'gnss') and j['side'] in ('blue', 'red') and isinstance(j['on'], bool)
    for target in snapshot['targets']:
        assert {'id', 'type', 'name', 'latitude', 'longitude', 'altitude', 'state', 'assignedTo'} <= set(target)
        assert target['state'] in ('unknown', 'found', 'assigned', 'destroyed')
    for shot in snapshot['shots']:
        assert {'id', 'from', 'to', 'kind', 'latitude', 'longitude', 'altitude', 'state'} <= set(shot)
        assert shot['state'] in ('flying', 'hit', 'miss') and shot['from'] in ids | {th['id'] for th in snapshot['threats']}
    for row in snapshot['bearings']:
        assert set(row) == {'from', 'threat', 'bearingDeg', 'latitude', 'longitude'}
    assert len(snapshot['events']) <= 12
    for event in snapshot['events']:
        assert set(event) == {'t', 'kind', 'text'} and event['kind'] in EVENT_KINDS and HANGUL.search(event['text'])
    metrics = snapshot['metrics']
    for key in ('geolocErrorM', 'detectRangeKm', 'auctionRounds', 'exposureS', 'targetsDestroyed', 'targetsTotal', 'linkLossS'):
        assert key in metrics, key
    assert set(metrics['geolocErrorM']) == {'start', 'now'} and set(metrics['detectRangeKm']) == {'clear', 'jammed'}
    assert set(metrics['exposureS']) == {'straight', 'masked', 'flown'}
    json.dumps(snapshot)


@pytest.mark.parametrize('name', SCENARIOS)
def test_snapshots_keep_the_contract(name):
    _run, snapshots, _phases = finished_run(name)
    for snapshot in snapshots:
        check_snapshot(snapshot)
    seen = {key for snapshot in snapshots for key in ('shots', 'bearings') if snapshot[key]}
    assert 'shots' in seen
    if name == 'air_defense_breakthrough':
        assert 'bearings' in seen


def test_snapshots_are_fresh_and_fixed_things_carry_their_ground():
    run = AirTeamingRun(ridge_ground, seed=0)
    run.load(scenario('air_defense_breakthrough'))
    for _ in range(1500):
        run.step()
    first = run.snapshot()
    kept = copy.deepcopy(first)
    first['aircraft'][0]['latitude'] = 0.0
    first['threats'][0]['radar']['coverage'].clear()
    first['metrics']['exposureS']['straight'] = -1
    assert run.snapshot() == kept
    for th in kept['threats']:
        assert th['altitude'] == pytest.approx(ridge_ground(th['latitude'], th['longitude']), abs=1.0)
        if th['estimate'] is not None:
            assert th['estimate']['altitude'] == pytest.approx(
                ridge_ground(th['estimate']['latitude'], th['estimate']['longitude']), abs=1.0)
    for j in kept['jammers']:
        if 'carrier' not in j:
            assert j['altitude'] == pytest.approx(ridge_ground(j['latitude'], j['longitude']), abs=1.0)


# ------------------------------------------------------------------- jamming


def test_stand_off_jamming_opens_a_notch_and_barely_touches_the_sidelobes():
    jnr = ew.main_lobe_jnr(ew.db_to_lin(ew.DECK_JNR_REF_DB), 25_000.0, 25_000.0)
    jams = [(180.0, jnr)]
    assert ew.range_toward(11_000.0, jams, 180.0) == pytest.approx(3_300.0, abs=10.0)
    assert ew.range_toward(11_000.0, jams, 210.0) > 0.9 * 11_000.0
    assert ew.range_toward(11_000.0, jams, 0.0) == pytest.approx(11_000.0 / (1.0 + jnr * 10 ** -2.5) ** 0.25)
    coverage = ew.coverage(11_000.0, [(183.7, jnr)])
    assert len(coverage) == 72
    notch = min(coverage, key=lambda row: row[1])
    assert notch[0] == pytest.approx(183.7, abs=0.01) and notch[1] == pytest.approx(3_300.0, abs=10.0)
    # Twice as far, a quarter of the JNR: the notch is shallower.
    far = ew.main_lobe_jnr(ew.db_to_lin(ew.DECK_JNR_REF_DB), 25_000.0, 50_000.0)
    assert 3_300.0 < ew.range_toward(11_000.0, [(180.0, far)], 180.0) < 5_000.0


def test_burn_through_and_terrain_decide_what_a_jammed_radar_sees():
    """A type A site at the origin, jammed by an EW UAV 25 km south: a KF-21 at 2.8 km in the notch is seen
    (burn-through), one at 5 km in the notch is not, one at 9.5 km in the sidelobes is."""
    aircraft = [
        plane('ew', 'ew_uav', 'ew', 0.0, -25_000.0, 6000.0),
        plane('near', 'kf21', 'lead', 0.0, -2_800.0, 2000.0),
        plane('notch', 'kf21', 'lead', 0.0, -5_000.0, 2000.0),
        plane('side', 'kf21', 'lead', 9_500.0, 0.0, 2000.0),
    ]
    lat, lon = at(0.0, 0.0)
    threats = [{'id': 'site_a', 'type': 'SAM-A', 'latitude': lat, 'longitude': lon}]
    jammers = [{'id': 'jam', 'side': 'blue', 'kind': 'radar', 'carrier': 'ew', 'targetID': 'site_a', 'beamwidthDeg': 30,
                'on': True}]
    run = AirTeamingRun(flat_ground, seed=0)
    run.load(mini(aircraft, threats, jammers))
    tracked = {a['id']: a['tracked'] for a in run.snapshot()['aircraft']}
    assert tracked == {'ew': False, 'near': True, 'notch': False, 'side': True}
    radar = run.snapshot()['threats'][0]['radar']
    assert min(row[1] for row in radar['coverage']) == pytest.approx(3_300.0, abs=60.0)


def test_self_protection_jamming_is_burnt_through_at_18_km():
    run, snapshots, _phases = finished_run('sky_patrol')
    assert snapshots[-1]['metrics']['detectRangeKm'] == {'clear': 45.0, 'jammed': 18.0}
    seen = [float(re.search(r'재밍 돌파 (\d+) km', event['text']).group(1)) for event in run.event_log
            if '재밍 돌파' in event['text']]
    assert len(seen) == 2, 'each bandit is first seen through its jamming'
    # Never beyond burn-through; the first one as soon as it is reached (a radar looking elsewhere
    # may pick the other up closer).
    assert max(seen) <= 18.5 and max(seen) >= 17.0


def test_sead_deck_numbers_for_the_jamming_corridor():
    _run, snapshots, _phases = finished_run('air_defense_breakthrough')
    detect = snapshots[-1]['metrics']['detectRangeKm']
    assert detect['clear'] == 11.0 and 3.1 <= detect['jammed'] <= 3.6


# ------------------------------------------------------------------- direction finding


def test_the_swarm_fix_tightens_as_it_spreads():
    run, snapshots, _phases = finished_run('air_defense_breakthrough')
    geoloc = snapshots[-1]['metrics']['geolocErrorM']
    assert 450 <= geoloc['start'] <= 700, geoloc
    assert geoloc['now'] <= 110, geoloc
    locate_end = run.machine.ends[1]
    errors = [s['metrics']['geolocErrorM']['now'] for s in snapshots
              if s['metrics']['geolocErrorM']['now'] is not None and s['simTimeS'] <= locate_end]
    assert errors[0] > 4 * errors[-1]


def test_drone_position_error_feeds_the_fix():
    """Noiseless bearings from four spread observers: with their own position uncertain the error
    radius grows, and a common drift moves the fix with it."""
    target = (0.0, 0.0)
    observers = [(-9000.0, -6000.0), (-3000.0, -10000.0), (5000.0, -9000.0), (10000.0, -2000.0)]

    def fix(position_error, drift=(0.0, 0.0)):
        result = BearingFix(window_s=60.0, sigma_deg=2.0)
        for t in range(30):
            for index, (ox, oy) in enumerate(observers):
                truth = math.atan2(target[0] - ox, target[1] - oy)
                result.add(float(t), f'd{index}', ox + drift[0], oy + drift[1], truth, position_error)
        assert result.solve(29.0)
        return result

    clean, drifting = fix(3.0), fix(400.0, drift=(300.0, 0.0))
    assert drifting.error_m > clean.error_m + 150.0
    assert math.hypot(drifting.x - 300.0, drifting.y) < 1.0 and math.hypot(clean.x, clean.y) < 1.0


def test_gnss_jamming_raises_the_geolocation_error():
    """Three swarm drones 12 km round an emitting radar; with a GNSS jammer among them their INS
    drift grows and so does the fix's error radius."""
    lat, lon = at(0.0, 0.0)
    threats = [{'id': 'site_a', 'type': 'SAM-A', 'latitude': lat, 'longitude': lon}]
    drones = [plane(f'd{k}', 'swarm_drone', 'swarm', 12_000.0 * math.sin(math.radians(b)), 12_000.0 * math.cos(math.radians(b)),
                    4000.0) for k, b in enumerate((150, 210, 270))]
    jlat, jlon = at(-6_000.0, -9_000.0)

    def fitted(jammer_on):
        jammers = [{'id': 'gnss', 'side': 'red', 'kind': 'gnss', 'latitude': jlat, 'longitude': jlon, 'eirpDbm': 40,
                    'on': jammer_on}]
        run = AirTeamingRun(flat_ground, seed=3)
        run.load(mini(drones, threats, jammers))
        for _ in range(2400):
            run.step()
        snapshot = run.snapshot()
        jammed = [a['gnss'] for a in snapshot['aircraft'] if a['gnss']['state'] == 'jammed']
        return run.threats['site_a'].fix.error_m, jammed

    clear, none = fitted(False)
    jammed, drifting = fitted(True)
    assert not none and len(drifting) == 3 and min(g['errorM'] for g in drifting) > 500.0
    assert jammed > clear + 200.0


# ------------------------------------------------------------------- auction


def test_auction_rounds_settle_a_conflict():
    costs = {('a', 'x'): 10.0, ('a', 'y'): 30.0, ('b', 'x'): 12.0, ('b', 'y'): 15.0}
    result = run_auction('t', 'plan', 0.0, 'lead', ['a', 'b'], ['x', 'y'],
                         lambda bidder, task: Bid(bidder, task, costs[(bidder, task)]))
    assert result.round_count == 2 and list(result.rounds[0].conflicts) == ['x']
    assert {task: bid.bidder for task, bid in result.awards.items()} == {'x': 'a', 'y': 'b'}


def test_sead_allocation_takes_two_rounds_and_the_lead_approves():
    run, snapshots, _phases = finished_run('air_defense_breakthrough')
    first = next(auction for auction in run.auctions if auction.id == 'a_sead')
    assert first.round_count == 2 and 't_sa3' in first.rounds[0].conflicts
    assert set(first.awards) == {'t_sa3', 't_kn06'} and {bid.bidder for bid in first.awards.values()} == {'wing11', 'wing12'}
    approvals = [ap for ap in run.approvals if ap.auction == 'a_sead']
    assert approvals and all(ap.approver == 'lead1' and ap.approved_t - ap.requested == pytest.approx(4.0, abs=1.01)
                             for ap in approvals)
    assert all(s['metrics']['auctionRounds'] == 2 for s in snapshots if s['simTimeS'] > first.t)


def test_a_loss_puts_its_task_up_for_auction_again():
    run, _snapshots, _phases = finished_run('sky_patrol')
    lost = [a for a in run._fleet if a.side == 'blue' and a.state == 'lost']
    assert len(lost) == 1
    again = [auction for auction in run.auctions if auction.reason == 'loss']
    assert again, 'the loss was followed by a re-auction'
    reassigned = {task for auction in again for task in auction.awards}
    assert reassigned and all(auction.awards[task].bidder != lost[0].id for auction in again for task in auction.awards)
    assert any(event['kind'] == 'auction' and '남은 임무 재경매' in event['text'] for event in run.event_log)


def test_a_pop_up_threat_forces_a_replan_and_a_reauction():
    run, snapshots, _phases = finished_run('air_defense_breakthrough')
    assert snapshots[-1]['metrics']['replans'] >= 1
    assert any(auction.reason == 'popup' and 't_sa16' in auction.awards for auction in run.auctions)
    assert run.threats['team_p1'].state == 'destroyed'


# ------------------------------------------------------------------- terrain masking


def test_masked_route_hides_behind_the_ridge():
    """A radar at the origin sees 10 km; a 600 m ridge runs east-west 4 km south of it. Between two
    points 2 km south of the radar the straight way is in plain view; the plan crosses the ridge
    and flies in its shadow."""
    def height(x, y):
        return 600.0 * math.exp(-((y + 4000.0) / 600.0) ** 2)

    table = HorizonTable(height, 0.0, 0.0, 10.0, 14_000.0)
    sites = [(table, 10_000.0)]
    grid = MaskingGrid(height, (-22_000.0, -16_000.0, 22_000.0, 4_000.0), 400.0, 150.0)
    grid.mark(table, 10_000.0)
    start, goal = (-8_000.0, -2_000.0), (8_000.0, -2_000.0)
    path = grid.plan(start, goal, 25.0)
    straight = exposure_seconds([start, goal], 220.0, 150.0, height, sites)
    masked = exposure_seconds(path, 220.0, 150.0, height, sites)
    assert straight > 60.0 and masked < 0.35 * straight
    assert min(y for _x, y in path) < -4_000.0, 'the plan goes behind the ridge'


def test_sead_ingress_plan_on_the_ridge_ground():
    run, snapshots, _phases = finished_run('air_defense_breakthrough')
    exposure = snapshots[-1]['metrics']['exposureS']
    assert exposure['straight'] >= 10.0 and exposure['masked'] <= 0.25 * exposure['straight']


# ------------------------------------------------------------------- datalink


def test_datalink_loss_keeps_the_task_under_delegation_and_takes_no_new_engagement():
    """A wingman flies north past a datalink jammer toward a target it was cleared to strike; its
    lead is 30 km behind. The link drops, it carries on and releases; a second target given while
    the link is down waits for the link before it is approved or attacked."""
    lead = plane('lead', 'kf21', 'lead', 0.0, -45_000.0, 8000.0)
    wing = plane('wing', 'lowus', 'wingman', 0.0, -11_000.0, 2000.0, leader='lead', weapons={'BOMB': 2})
    jlat, jlon = at(0.0, 3_500.0)
    t1, t2 = at(0.0, 11_000.0), at(5_000.0, 13_000.0)
    targets = [{'id': 'cp', 'type': 'CP', 'latitude': t1[0], 'longitude': t1[1], 'known': True},
               {'id': 'lra', 'type': 'LRA', 'latitude': t2[0], 'longitude': t2[1], 'known': True}]
    tasks = [{'id': 'first', 'name': '1차 타격', 'steps': [{'weapon': 'BOMB', 'target': 'cp', 'launchRangeM': 6000}]},
             {'id': 'second', 'name': '2차 타격', 'steps': [{'weapon': 'BOMB', 'target': 'lra', 'launchRangeM': 6000}]}]
    phases = [
        {'id': 'one', 'name': '1차', 'detail': '', 'until': {'after': 60}, 'maxS': 60,
         'actions': [{'act': 'assign', 'task': 'first', 'to': 'wing', 'approver': 'lead', 'approvalDelayS': 2, 'execute': 'now'}]},
        {'id': 'two', 'name': '2차', 'detail': '', 'until': {'tasksDone': ['first', 'second']}, 'maxS': 600,
         'actions': [{'act': 'assign', 'task': 'second', 'to': 'wing', 'approver': 'lead', 'approvalDelayS': 2, 'execute': 'now'}]},
    ]
    jammers = [{'id': 'dl', 'side': 'red', 'kind': 'datalink', 'latitude': jlat, 'longitude': jlon, 'jnrRefDb': 17,
                'refRangeM': 10000, 'on': True}]
    run = AirTeamingRun(flat_ground, seed=0)
    run.load(mini([lead, wing], jammers=jammers, targets=targets, tasks=tasks, phases=phases))
    outages, delegated_texts = [], []
    while not run.finished and run.sim_time_s < 600.0:
        run.step()
        if run.step_count % 10:
            continue
        row = next(a for a in run.snapshot()['aircraft'] if a['id'] == 'wing')
        lost = row['link']['state'] == 'lost'
        if lost and (not outages or outages[-1][1] is not None):
            outages.append([run.sim_time_s, None])
        elif not lost and outages and outages[-1][1] is None:
            outages[-1][1] = run.sim_time_s
        if lost and len(outages) == 1:
            delegated_texts.append(row['task'])
    assert outages and outages[0][1] is not None, 'the link dropped and came back'
    lost_at, back_at = outages[0]
    assert back_at - lost_at < 90.0, 'back within the delegated time'
    assert delegated_texts and all('위임 권한' in text for text in delegated_texts)
    launches = [(e['t'], e['text']) for e in run.event_log if e['kind'] == 'launch']
    at_first = [t for t, text in launches if '지휘 기지' in text]
    at_second = [t for t, text in launches if '포대 기지' in text]
    cleared_first = next(ap for ap in run.approvals if ap.task == 'first')
    assert cleared_first.approved_t < lost_at, 'the first strike was cleared before the link dropped'
    assert at_first and lost_at <= at_first[0] < back_at, 'it released under delegated authority'
    given = next(event['t'] for event in run.event_log if event['kind'] == 'phase' and event['text'] == '2차')
    assert lost_at <= given < back_at, 'the second target came while the link was down'
    second = next(ap for ap in run.approvals if ap.task == 'second' and ap.state == 'approved')
    assert second.approved_t >= back_at, 'nothing new is approved without the link'
    for ap in run.approvals:
        if ap.approved_t is not None:
            assert not any(start <= ap.approved_t < (end if end is not None else math.inf) for start, end in outages)
    assert at_second and min(at_second) >= second.approved_t, 'no new engagement before it was approved'
    assert run.tasks['first'].state in ('done', 'failed') and run.tasks['second'].state in ('done', 'failed')


# ------------------------------------------------------------------- determinism and reset


def test_same_seed_same_run_and_reset_restores_it():
    def trace(run, steps=4000, every=100):
        out = []
        for _ in range(steps):
            run.step()
            if run.step_count % every == 0:
                out.append(json.dumps(run.snapshot(), sort_keys=True, ensure_ascii=False))
        return out

    first = AirTeamingRun(ridge_ground, seed=7)
    first.load(scenario('air_defense_breakthrough'))
    second = AirTeamingRun(ridge_ground, seed=7)
    second.load(scenario('air_defense_breakthrough'))
    a, b = trace(first), trace(second)
    assert a == b
    first.reset()
    assert first.sim_time_s == 0.0 and not first.finished
    assert trace(first) == a
    other = AirTeamingRun(ridge_ground, seed=8)
    other.load(scenario('air_defense_breakthrough'))
    assert trace(other) != a


def test_load_rejects_a_broken_scenario():
    broken = scenario('air_defense_breakthrough')
    broken['aircraft'][1]['leader'] = 'nobody'
    with pytest.raises(ValueError):
        AirTeamingRun(ridge_ground).load(broken)


# ------------------------------------------------------------------- timing


class _CachedRidge:
    """ground(lat, lon) through a dictionary of 1e-4° nodes, bilinear between them, like the
    dashboard's cached ground (one lookup and a few multiplications a call)."""

    def __init__(self):
        self.cells = {}

    def __call__(self, lat, lon):
        y, x = lat / 1e-4, lon / 1e-4
        i, j = math.floor(y), math.floor(x)
        cell = self.cells.get((i, j))
        if cell is None:
            cell = tuple(ridge_ground((i + di) * 1e-4, (j + dj) * 1e-4) for di, dj in ((0, 0), (0, 1), (1, 0), (1, 1)))
            self.cells[(i, j)] = cell
        fy, fx = y - i, x - j
        return (cell[0] * (1 - fx) + cell[1] * fx) * (1 - fy) + (cell[2] * (1 - fx) + cell[3] * fx) * fy


@pytest.mark.parametrize('name', SCENARIOS)
def test_mean_step_time(name):
    ground = _CachedRidge()
    warm = AirTeamingRun(ground, seed=0)
    warm.load(scenario(name))
    while not warm.finished:
        warm.step()
    run = AirTeamingRun(ground, seed=0)
    run.load(scenario(name))
    started, steps = time.perf_counter(), 0
    while not run.finished:
        run.step()
        steps += 1
    mean_ms = 1000.0 * (time.perf_counter() - started) / steps
    print(f'\n{name}: {steps} steps, mean {mean_ms:.3f} ms/step')
    assert mean_ms < 1.0
