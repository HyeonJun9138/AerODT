"""MumtRun (digital_twin/runtime/mumt/run.py): a MUMT mission plan carried out the way DSS_KU's
SIM carried it out. The plans are the shipped examples routed by the stand-in planner, on level
ground 200 m above sea level: input missions in order (by itself, or waiting for 0803), the 0401
and 0402 contents, detection and tracking, the attack an LAH is ordered to make (MMR's 0903 in
DSS_KU) and the SIM's own LAH auto-attack, and the same run again from the same seed."""
import copy
import json
import math
from pathlib import Path

import pytest

from digital_twin.contracts.mumt import MANNED_AIRCRAFT, UNMANNED_AIRCRAFT
from digital_twin.runtime.mumt.run import MumtRun
from user_application.mumt_mission.standin_planner import plan_routes

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / 'data/simulation/examples/mumt'
GROUND_M = 200.0
EARTH_RADIUS_M = 6_371_000.0
M_PER_DEG = EARTH_RADIUS_M * math.pi / 180.0


def ground(lat, lon):
    return GROUND_M


def standin(name, targets=None):
    """A shipped example routed by the stand-in planner, and its TargetInfo targets."""
    def document(prefix):
        return json.loads((EXAMPLES / name / f'{prefix}_{name}.json').read_text(encoding='utf-8'))
    payload = plan_routes(document('0201'), document('0203'), ground=ground)
    return payload, document('TargetInfo').get('targetList') or [] if targets is None else targets


def loaded(name, targets=None, **options):
    payload, target_list = standin(name, targets)
    run = MumtRun(ground=ground, **options)
    run.load(payload, name=name, targets=target_list)
    return run


def distance_m(a, b):
    """Great-circle distance, as DSS_KU's planner measured it."""
    phi1, phi2 = math.radians(a['latitude']), math.radians(b['latitude'])
    dphi, dlambda = phi2 - phi1, math.radians(b['longitude'] - a['longitude'])
    h = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(h))


def agents(snapshot):
    return {agent['aircraftID']: agent for agent in snapshot['agentStateList']}


def following(agent):
    return ((agent.get('unmannedInfo') or {}).get('targetFollowing') or {}).get('targetID')


def without_clock(snapshot):
    """The snapshot without the wall-clock anchored fields (timestamp, lastSignalTime)."""
    snapshot = copy.deepcopy(snapshot)
    snapshot.pop('timestamp')
    for agent in snapshot['agentStateList']:
        agent.pop('lastSignalTime')
    return snapshot


def run_to_end(run, limit_s=6000.0, every=15, on_snapshot=None):
    """Step until finished; returns the snapshots taken every `every` steps."""
    snapshots = []
    while not run.finished and run.sim_time_s < limit_s:
        run.step()
        if run.step_count % every == 0:
            snapshot = run.snapshot()
            snapshots.append(snapshot)
            if on_snapshot is not None:
                on_snapshot(snapshot)
    return snapshots


def in_order(sequence, order):
    """The distinct values of sequence, in the order they first appear."""
    seen = []
    for value in sequence:
        if value not in seen:
            seen.append(value)
    return seen == [value for value in order if value in seen]


@pytest.mark.parametrize('name', ['Type1_Test_1', 'Type3_Test_1'])
def test_a_standin_plan_runs_to_its_end_through_its_input_missions_in_order(name):
    run = loaded(name)
    first = run.snapshot()
    assert first['simTimeS'] == 0.0 and not first['finished']
    assert first['currentInputMissionID'] == first['inputMissionIDs'][0]
    snapshots = run_to_end(run)
    assert run.finished, f'{name} did not finish by {run.sim_time_s:.0f} s'
    last = run.snapshot()
    assert last['finished'] and {agent['phase'] for agent in last['agentStateList']} == {'done'}
    missions = [snapshot['currentInputMissionID'] for snapshot in snapshots]
    assert in_order(missions, first['inputMissionIDs']) and set(missions) == set(first['inputMissionIDs'])
    for simv in run.vehicles.values():
        ctrl = simv.controller
        assert ctrl.finished and ctrl.curr_idx >= len(ctrl.targets) - 1, f'{simv.label} stopped short of its last waypoint'


def test_without_auto_advance_a_held_mission_waits_for_0803():
    run = loaded('Type1_Test_1', auto_advance=False)
    first_mission = run.snapshot()['currentInputMissionID']
    while run.sim_time_s < 1500.0:
        run.step()
        phases = {agent['phase'] for agent in run.snapshot()['agentStateList']}
        if phases <= {'hold', 'done'}:
            break
    assert phases <= {'hold', 'done'}, 'every aircraft holds at the end of the first input mission'
    for _ in range(900):
        run.step()
    held = run.snapshot()
    assert held['currentInputMissionID'] == first_mission and not held['finished']
    assert {agent['phase'] for agent in held['agentStateList']} <= {'hold', 'done'}
    assert run.next_mission() > 0
    for _ in range(30):
        run.step()
    moved = run.snapshot()
    assert moved['currentInputMissionID'] == moved['inputMissionIDs'][1]
    assert 'route' in {agent['phase'] for agent in moved['agentStateList']}


def test_the_snapshot_carries_0401_and_0402_as_fresh_json():
    run = loaded('Type2_Targets_1')

    def scanning(snapshot):
        return [agent for agent in snapshot['agentStateList']
                if ((agent.get('unmannedInfo') or {}).get('sensorInfo') or {}).get('operationalMode') == 2]

    snapshot = run.snapshot()
    while not scanning(snapshot) and run.sim_time_s < 900.0:
        run.step()
        snapshot = run.snapshot()
    assert scanning(snapshot), 'a UAV reaches its area scan'
    json.dumps(snapshot)
    assert set(snapshot) == {'simTimeS', 'timestamp', 'finished', 'currentInputMissionID', 'inputMissionIDs', 'missionComplete',
                             'allMissionsComplete', 'agentStateList', 'targetList'}
    assert snapshot['missionComplete'] is False and snapshot['allMissionsComplete'] is False
    by_id = agents(snapshot)
    assert set(by_id) == set(MANNED_AIRCRAFT) | set(UNMANNED_AIRCRAFT)
    common = {'aircraftID', 'isUnmanned', 'coordinate', 'velocity', 'attitude', 'fuel', 'health', 'lastSignalTime', 'phase', 'inputMissionID',
              'command'}
    for aircraft_id, agent in by_id.items():
        if aircraft_id in UNMANNED_AIRCRAFT:
            assert set(agent) == common | {'unmannedInfo'} and agent['isUnmanned']
            info = agent['unmannedInfo']
            assert {'currentWaypointID', 'flightMode', 'targetFollowing', 'payloadHealth', 'fuelWarning', 'flying', 'sensorInfo'} <= set(info)
            sensor = info['sensorInfo']
            assert {'filming', 'operationalMode', 'fov', 'centerCoordinate'} <= set(sensor)
            if sensor['operationalMode'] == 2:
                corners = sensor['footprintCornerList']
                assert len(corners) == 4 and all(corner['altitude'] == GROUND_M for corner in corners), 'the footprint lies on the ground'
        else:
            assert set(agent) == common | {'mannedInfo', 'attackTargetID'} and not agent['isUnmanned']
            assert agent['attackTargetID'] is None
            assert agent['mannedInfo']['weapons'] == {'type1': 5, 'type2': 10, 'type3': 100}
        assert set(agent['coordinate']) == {'latitude', 'longitude', 'altitude'}
        assert set(agent['velocity']) == {'speed', 'heading'} and set(agent['attitude']) == {'roll', 'pitch', 'yaw'}
        assert agent['phase'] in {'route', 'formation', 'loiter', 'hover', 'track', 'attack', 'hold', 'done'}
        assert agent['inputMissionID'] in snapshot['inputMissionIDs']
    assert [target['targetID'] for target in snapshot['targetList']] == [1, 2, 3, 4, 5]
    for target in snapshot['targetList']:
        assert set(target) - {'watcher'} == {'targetID', 'targetType', 'coordinate', 'targetInFrame', 'isDestroyed', 'threat', 'detected',
                                             'engagement', 'engagementState', 'trackedBy', 'assignedTo', 'ignored'}
        assert target['engagement'] in {'hidden', 'found', 'tracked', 'assigned', 'destroyed'}
    snapshot['agentStateList'][0]['coordinate']['latitude'] = 0.0
    snapshot['targetList'][0]['coordinate']['latitude'] = 0.0
    again = run.snapshot()
    assert again['agentStateList'][0]['coordinate']['latitude'] != 0.0 and again['targetList'][0]['coordinate']['latitude'] != 0.0


def test_a_target_under_a_camera_is_detected_and_followed_by_that_uav():
    run = loaded('Type2_Targets_1')
    detected = None
    while detected is None and run.sim_time_s < 900.0:
        run.step()
        if run.step_count % 15 == 0:
            snapshot = run.snapshot()
            detected = next((target for target in snapshot['targetList'] if target['detected']), None)
    assert detected is not None, 'a UAV camera passes over the targets of input mission 3'
    watcher = detected['watcher']['aircraftID']
    assert watcher in UNMANNED_AIRCRAFT and detected['targetInFrame'] == 1 and not detected['isDestroyed']
    for _ in range(30):
        run.step()
    tracker = agents(run.snapshot())[watcher]
    assert tracker['phase'] == 'track' and following(tracker) == detected['targetID']
    assert tracker['unmannedInfo']['flightMode'] == 9


def test_the_same_seed_gives_the_same_run_and_reset_goes_back_to_the_loaded_state():
    a, b = loaded('Type2_Targets_1', seed=7), loaded('Type2_Targets_1', seed=7)
    at_load = a.snapshot()
    trail = []
    for step in range(1500):
        a.step()
        b.step()
        if step % 150 == 0:
            trail.append(a.snapshot())
            assert without_clock(trail[-1]) == without_clock(b.snapshot())
    a.reset()
    assert a.sim_time_s == 0.0 and a.snapshot() == at_load
    for step in range(1500):
        a.step()
        if step % 150 == 0:
            assert a.snapshot() == trail[step // 150]
    other = loaded('Type2_Targets_1', seed=8)
    for _ in range(1500):
        other.step()
    moved = [target['coordinate'] for target in other.snapshot()['targetList']]
    assert moved != [target['coordinate'] for target in trail[-1]['targetList']], 'targets walk by the seed'


def order_attacks(run, orders, snapshot, follow_for_s=20.0):
    """A minimal stand-in for MOB/pilot/MMR: a target followed for a while is given to the nearer
    armed LAH of DSS_KU's shooters (LAH1 is the command aircraft and never one)."""
    by_id = agents(snapshot)
    for agent in by_id.values():
        target_id = following(agent)
        if not target_id:
            continue
        since = orders.setdefault(('since', target_id), snapshot['simTimeS'])
        if target_id in orders or snapshot['simTimeS'] - since < follow_for_s:
            continue
        target = next(t for t in snapshot['targetList'] if t['targetID'] == target_id)
        for lah in sorted((2, 3), key=lambda aid: distance_m(by_id[aid]['coordinate'], target['coordinate'])):
            if run.assign_attack(lah, target_id):
                orders[target_id] = (lah, snapshot['simTimeS'])
                break


def test_two_trackings_end_by_ordered_attacks_and_the_run_still_reaches_its_end():
    run = loaded('Type2_Targets_1')
    orders, both_tracking, history = {}, False, []

    def watch(snapshot):
        nonlocal both_tracking
        both_tracking |= sum(1 for agent in snapshot['agentStateList'] if following(agent)) >= 2
        order_attacks(run, orders, snapshot, follow_for_s=90.0)
        history.append(snapshot)

    run_to_end(run, on_snapshot=watch)
    assert both_tracking, 'two UAVs follow targets at the same time'
    ordered = {key: value for key, value in orders.items() if not isinstance(key, tuple)}
    assert len(ordered) >= 2
    final = {target['targetID']: target for target in run.snapshot()['targetList']}
    for target_id, (lah, at_s) in ordered.items():
        assert final[target_id]['isDestroyed'] == 1 and final[target_id]['watcher']['aircraftID'] == lah
        destroyed_at = next(s['simTimeS'] for s in history if next(t for t in s['targetList'] if t['targetID'] == target_id)['isDestroyed'])
        during = [agents(s)[lah] for s in history if at_s <= s['simTimeS'] <= destroyed_at]
        assert min(agent['coordinate']['altitude'] for agent in during) <= GROUND_M + 31, 'the LAH fires from its low popup base'
        after = [s for s in history if s['simTimeS'] > destroyed_at + 1.0]
        assert all(following(agent) != target_id for s in after for agent in s['agentStateList'])
    assert run.finished and run.snapshot()['finished']
    order = history[0]['inputMissionIDs']
    assert in_order([s['currentInputMissionID'] for s in history], order)
    ahead = False
    for snapshot in history:
        position = order.index(snapshot['currentInputMissionID'])
        for agent in snapshot['agentStateList']:
            assert order.index(agent['inputMissionID']) >= position, 'no aircraft is behind the run'
            assert order.index(agent['inputMissionID']) <= position + 1, 'an aircraft ahead is not released again'
            ahead |= order.index(agent['inputMissionID']) == position + 1
    assert ahead, "a tracker that ended on its mission's last waypoint went on to the next mission's end"


def test_assign_attack_places_the_popup_base_as_the_planner_did():
    probe = loaded('Type2_Targets_1', targets=[])
    lah = agents(probe.snapshot())[2]['coordinate']

    def north_of_lah(metres, target_type):
        return {'targetID': 9, 'targetType': target_type, 'location': {
            'latitude': lah['latitude'] + metres / M_PER_DEG, 'longitude': lah['longitude'], 'altitude': 0}}

    cases = [(20_000.0, 1, 2, 9000.0), (6_000.0, 6, 2, (3000.0 + 5999.0) / 2), (4_000.0, 6, 3, 3000.0), (2_000.0, 1, 2, 2000.0)]
    for metres, target_type, weapon, standoff in cases:
        run = loaded('Type2_Targets_1', targets=[north_of_lah(metres, target_type)])
        assert run.assign_attack(2, 9)
        ctrl = run.vehicles['LAH2'].controller
        path = ctrl.targets[ctrl.curr_idx:]
        armed = next(index for index, wp in enumerate(path) if (wp.attack or {}).get('targetID'))
        attack = path[armed]
        assert attack.attack == {'targetID': 9, 'weaponType': weapon}
        assert attack.pos[2] == GROUND_M + 30, 'a low popup base 30 m above the ground'
        assert all(wp.pos[2] == GROUND_M + 30 for wp in path[1:armed]), 'the leg there is flown low'
        target = run.snapshot()['targetList'][0]['coordinate']
        lon, lat = run.geo.xy_to_lonlat(attack.pos[0], attack.pos[1])
        assert distance_m({'latitude': lat, 'longitude': lon}, target) == pytest.approx(standoff, abs=5.0)
        assert not run.assign_attack(2, 9), 'one attack at a time'
    run = loaded('Type2_Targets_1', targets=[north_of_lah(5000.0, 1)])
    assert not run.assign_attack(4, 9), 'a UAV does not attack'
    assert not run.assign_attack(2, 77), 'an unknown target'
    run._weapons['LAH3'] = {'type1': 0, 'type2': 0, 'type3': 0}
    assert not run.assign_attack(3, 9), 'no ammunition'


def test_the_lah_auto_attack_fires_at_what_it_sees_and_spends_no_weapons():
    run, quiet = loaded('Type2_Targets_1', lah_auto_attack=True), loaded('Type2_Targets_1')
    while run.sim_time_s < 600.0 and not all(target['isDestroyed'] for target in run.snapshot()['targetList']):
        for _ in range(15):
            run.step()
            quiet.step()
    snapshot = run.snapshot()
    assert all(target['isDestroyed'] and target['watcher']['aircraftID'] in MANNED_AIRCRAFT for target in snapshot['targetList']), \
        'every target lies within 8 km of an LAH that can see it'
    assert all(agent['mannedInfo']['weapons'] == {'type1': 5, 'type2': 10, 'type3': 100}
               for agent in snapshot['agentStateList'] if not agent['isUnmanned'])
    assert not any(target['isDestroyed'] for target in quiet.snapshot()['targetList']), 'off by default, as in DSS_KU'



def first_snapshot(run, condition, limit_s, every=15):
    """Step until condition(snapshot) holds and return that snapshot (None by limit_s)."""
    while run.sim_time_s < limit_s:
        run.step()
        if run.step_count % every == 0:
            snapshot = run.snapshot()
            if condition(snapshot):
                return snapshot
    return None


def row(snapshot, target_id):
    return next(target for target in snapshot['targetList'] if target['targetID'] == target_id)


def test_a_finished_mission_waits_for_the_operator_and_can_be_flown_again():
    run = loaded('Type1_Test_1', auto_advance=False)
    order = run.snapshot()['inputMissionIDs']
    done = first_snapshot(run, lambda s: s['missionComplete'], 1500.0)
    assert done and not done['allMissionsComplete'] and done['currentInputMissionID'] == order[0], '0503: the first mission is done'
    assert {agent['phase'] for agent in done['agentStateList']} <= {'hold', 'done'}
    assert run.repeat_mission() > 0, '0803 execute 2'
    run.step()
    again = run.snapshot()
    assert not again['missionComplete'] and again['currentInputMissionID'] == order[0]
    assert all(agent['inputMissionID'] == order[0] for agent in again['agentStateList'])
    assert 'route' in {agent['phase'] for agent in again['agentStateList']}
    redone = first_snapshot(run, lambda s: s['missionComplete'], run.sim_time_s + 1500.0)
    assert redone and redone['currentInputMissionID'] == order[0]
    assert redone['simTimeS'] - again['simTimeS'] > 60.0, 'the mission was flown again, not skipped'
    assert run.next_mission() > 0, '0803 execute 1'
    moved = first_snapshot(run, lambda s: s['currentInputMissionID'] != order[0], run.sim_time_s + 10.0, every=1)
    assert moved and moved['currentInputMissionID'] == order[1] and not moved['missionComplete']
    while not run.finished and run.sim_time_s < 8000.0:
        run.step()
        if run.step_count % 15 == 0 and run.snapshot()['missionComplete'] and not run.finished:
            run.next_mission()
    final = run.snapshot()
    assert final['allMissionsComplete'] and final['missionComplete'] and final['finished']


def test_a_target_goes_from_hidden_to_tracked_assigned_and_destroyed():
    run = loaded('Type2_Targets_1')
    assert {target['engagement'] for target in run.snapshot()['targetList']} == {'hidden'}
    tracked = first_snapshot(run, lambda s: any(t['engagement'] == 'tracked' for t in s['targetList']), 900.0)
    target = next(t for t in tracked['targetList'] if t['engagement'] == 'tracked')
    target_id = target['targetID']
    assert target['engagementState'] == 'tracking_without_attack' and target['assignedTo'] is None
    assert target['trackedBy'] in UNMANNED_AIRCRAFT and following(agents(tracked)[target['trackedBy']]) == target_id
    lah = next(aircraft_id for aircraft_id in (2, 3) if run.assign_attack(aircraft_id, target_id))
    ordered = run.snapshot()
    assert row(ordered, target_id)['engagement'] == 'assigned' and row(ordered, target_id)['assignedTo'] == lah
    assert agents(ordered)[lah]['attackTargetID'] == target_id and agents(ordered)[lah]['phase'] == 'attack'
    struck = first_snapshot(run, lambda s: row(s, target_id)['engagement'] == 'destroyed', run.sim_time_s + 300.0)
    assert struck and row(struck, target_id)['engagementState'] == 'attack_completed'
    assert row(struck, target_id)['trackedBy'] is None and row(struck, target_id)['assignedTo'] == lah
    assert first_snapshot(run, lambda s: agents(s)[lah]['attackTargetID'] is None, run.sim_time_s + 120.0), 'off the attack once back down'


def test_an_ignored_target_is_let_go_and_never_engaged_again():
    run = loaded('Type2_Targets_1')
    tracked = first_snapshot(run, lambda s: any(t['engagement'] == 'tracked' for t in s['targetList']), 900.0)
    target = next(t for t in tracked['targetList'] if t['engagement'] == 'tracked')
    target_id, tracker = target['targetID'], target['trackedBy']
    assert run.ignore_target(target_id)
    for _ in range(3):
        run.step()
    let_go = run.snapshot()
    assert following(agents(let_go)[tracker]) != target_id and agents(let_go)[tracker]['phase'] != 'track'
    assert row(let_go, target_id)['ignored'] and row(let_go, target_id)['detected'] and row(let_go, target_id)['engagement'] == 'found'
    assert not run.assign_attack(2, target_id) and not run.assign_attack(3, target_id), 'no attack plan for it'
    for step in range(4500):
        run.step()
        if step % 150 == 0:
            assert row(run.snapshot(), target_id)['trackedBy'] is None
    assert not run.ignore_target(77), 'an unknown target'
    auto = loaded('Type2_Targets_1', lah_auto_attack=True)
    assert auto.ignore_target(1)
    first_snapshot(auto, lambda s: all(t['isDestroyed'] for t in s['targetList'] if t['targetID'] != 1), 600.0)
    rows = {t['targetID']: t for t in auto.snapshot()['targetList']}
    assert not rows[1]['isDestroyed'] and all(rows[i]['isDestroyed'] for i in rows if i != 1), 'the auto-attack leaves it alone'
    assert not auto.ignore_target(2), 'a destroyed target'


def test_forced_hold_rtb_and_resume_work_as_0802():
    payload, targets = standin('Type2_Targets_1')
    rtb_point = payload['rtbCoordinateList'][0]
    run = MumtRun(ground=ground)
    run.load(payload, targets=targets)
    for _ in range(300):
        run.step()
    before = agents(run.snapshot())[4]
    assert run.command(4, 'hold')
    run.step()
    held = agents(run.snapshot())[4]
    assert held['phase'] == 'hold' and held['command'] == 'hold'
    assert held['unmannedInfo']['flightMode'] == 8 and held['unmannedInfo']['flying'] == 1
    assert distance_m(held['unmannedInfo']['loiterCoordinate'], before['coordinate']) < 50.0, 'it circles where it was'
    released = first_snapshot(run, lambda s: agents(s)[4]['command'] is None, run.sim_time_s + 60.0, every=1)
    assert released and 49.0 <= released['simTimeS'] - 20.0 <= 51.5, 'a hold lasts 50 s, then the mission goes on'
    assert agents(released)[4]['phase'] != 'hold' and agents(released)[4]['unmannedInfo']['flightMode'] != 8
    assert run.command(5, 2), '0802 mandatoryType 2'
    start = distance_m(agents(run.snapshot())[5]['coordinate'], rtb_point)
    for _ in range(600):
        run.step()
    returning = agents(run.snapshot())[5]
    assert returning['phase'] == 'rtb' and returning['command'] == 'rtb' and returning['unmannedInfo']['flightMode'] == 5
    assert distance_m(returning['coordinate'], rtb_point) < start - 1000.0, 'it heads for the RTB point'
    assert run.command(5, 'resume')
    run.step()
    assert agents(run.snapshot())[5]['command'] is None and agents(run.snapshot())[5]['phase'] != 'rtb'
    assert run.command(6, 'resume'), 'nothing in force: already released'
    assert not run.command(6, 'land') and not run.command(6, 4) and not run.command(9, 'hold')
    assert run.command(1, 'hold') and agents(run.snapshot())[1]['phase'] == 'hold', 'an LAH takes it too'
    tracked = first_snapshot(run, lambda s: any(t['engagement'] == 'tracked' for t in s['targetList']), 1500.0)
    target = next(t for t in tracked['targetList'] if t['engagement'] == 'tracked')
    assert run.command(target['trackedBy'], 'hold')
    assert row(run.snapshot(), target['targetID'])['trackedBy'] is None, 'a hold lets the target go'
    bare_payload, _ = standin('Type1_Test_1')
    bare_payload.pop('rtbCoordinateList')
    bare = MumtRun(ground=ground)
    bare.load(bare_payload)
    assert not bare.command(4, 'rtb'), 'no RTB coordinate in the plan'
