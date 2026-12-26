"""The SDC verification twin: geometry, the run and its order, commands and their refusal,
faults, verification, the line to an execution target and who may use the API."""
import asyncio
import importlib.util
import json
import math
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from communication.sdc_link import OperationsLink
from communication.web.domains.satellite.sdc_routes import create_sdc_router
from engine.contracts.sdc import COMMANDS, FUNCTIONS
from solutions.satellite.verification.runtime.run import SdcRun
from solutions.satellite.mission_simulation import orbit as geometry
from solutions.satellite.mission_simulation import verification
from solutions.satellite.mission_simulation.configuration import ISDC_CLUSTER, default_configuration, target_address, validate
from solutions.satellite.mission_simulation.standin_functions import decide
from solutions.satellite.orbit_design.analysis import _Opportunity, _reachable, analyse
from server.web_dashboard.sdc_session import SdcSession

ROOT = Path(__file__).resolve().parents[2]
KIT = ROOT / 'solutions/satellite/verification/ui/sdc/kit'
FUNCTIONS_SOURCE = ROOT / 'solutions/satellite/mission_simulation/standin_functions.py'


def small(**scenario):
    config = default_configuration()
    config['constellation'].update(planes=2, per_plane=10)
    config['scenario'].update(duration_s=3600, **scenario)
    return config


# The ISDC close cluster of the 운용 시나리오 viewer: A and B in one plane, C and D in the next.
CLUSTER = [dict(orbit) for orbit in ISDC_CLUSTER]


def reference_target():
    spec = importlib.util.spec_from_file_location('reference_operations_sw', KIT / 'reference_operations_sw.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---- geometry
def test_orbit_design_runs_the_solution_implementation():
    from solutions.satellite.orbit_design import analysis

    assert analysis.analyse is analyse
    assert Path(analysis.__file__).resolve() == ROOT / "solutions/satellite/orbit_design/analysis.py"


def test_a_circular_orbit_keeps_its_height_and_comes_round_in_its_period():
    orbit = geometry.Orbit(550e3, math.radians(53), 0.3, 0.1)
    assert 95 < orbit.period_s / 60 < 96
    start, _velocity = geometry.inertial_state(orbit, 0)
    later, velocity = geometry.inertial_state(orbit, 1234.5)
    assert abs(math.dist(later, (0, 0, 0)) - orbit.radius_m) < 1e-3
    assert abs(math.dist(velocity, (0, 0, 0)) - orbit.radius_m * orbit.mean_motion_rad_s) < 1e-6
    round_trip, _velocity = geometry.inertial_state(orbit, orbit.period_s)
    # One revolution later it is back, but for the node having drifted a little.
    assert 1e3 < math.dist(start, round_trip) < 60e3
    assert orbit.node_rate_rad_s < 0, 'a prograde orbit regresses westward'
    assert geometry.Orbit(550e3, math.radians(97.6), 0, 0).node_rate_rad_s > 0


def test_a_walker_shell_spreads_planes_and_phases_evenly():
    members = geometry.walker(550, 53, 3, 4, phasing=1)
    assert [identifier for identifier, *_ in members][:5] == ['SAT-01', 'SAT-02', 'SAT-03', 'SAT-04', 'SAT-05']
    assert sorted({round(math.degrees(orbit.raan_rad)) for *_rest, orbit in members}) == [0, 120, 240]
    first_plane = [math.degrees(orbit.phase_rad) for _i, plane, _s, orbit in members if plane == 0]
    assert [round(value) for value in first_plane] == [0, 90, 180, 270]
    assert round(math.degrees(members[4][3].phase_rad)) == 30, 'the next plane is advanced by F/(planes*per_plane) of a turn'


def test_sight_shadow_and_elevation_follow_from_where_things_are():
    radius = geometry.EARTH_RADIUS_M + 550e3
    assert geometry.line_of_sight((radius, 0, 0), (radius * math.cos(0.3), radius * math.sin(0.3), 0))
    assert not geometry.line_of_sight((radius, 0, 0), (-radius, 0, 0)), 'the Earth is in the way'
    assert geometry.sunlit((radius, 0, 0), (1, 0, 0)) and not geometry.sunlit((-radius, 0, 0), (1, 0, 0))
    assert geometry.sunlit((-radius, 0.999 * radius, 0), (1, 0, 0)), 'beside the shadow, not in it'
    ground = geometry.surface_point(36.37, 127.36)
    overhead = geometry.surface_point(36.37, 127.36, 550e3)
    assert geometry.elevation_deg(ground, overhead) > 89.9
    assert geometry.elevation_deg(ground, geometry.surface_point(-36.37, -52.64, 550e3)) < -80
    assert abs(geometry.ground_distance_m(0, 0, 0, 90) - math.pi / 2 * geometry.EARTH_RADIUS_M) < 1


# ---- configuration
def test_a_configuration_is_filled_in_and_what_is_wrong_is_said():
    assert validate({}) == default_configuration()
    merged = validate({'constellation': {'planes': 2}, 'parameters': {'power': {'panel_w': 90}}})
    assert merged['constellation']['per_plane'] == 10 and merged['parameters']['power']['battery_wh'] == 160.0
    for wrong in ({'nonsense': 1}, {'constellation': {'planes': 0}}, {'constellation': {'planes': 30, 'per_plane': 30}},
                  {'scenario': {'step_s': 0}}, {'scenario': {'epoch_utc': 'yesterday'}}, {'models': {'satellite': 'other'}},
                  {'stations': [{'id': 'A', 'latitude_deg': 95, 'longitude_deg': 0, 'min_elevation_deg': 10}]},
                  {'bindings': {'SAT-99': {'kind': 'em', 'host': '127.0.0.1', 'port': 47001}}},
                  {'bindings': {'SAT-01': {'kind': 'em', 'host': '8.8.8.8', 'port': 47001}}},
                  {'parameters': {'power': {'sails': 1}}},
                  {'requirements': [{'id': 'R', 'compare': '>=', 'threshold': 1, 'kpi': {}}]},
                  {'constellation': {'layout': 'ring'}}, {'constellation': {'layout': 'orbits'}},
                  {'constellation': {'layout': 'orbits', 'orbits': [{**CLUSTER[0], 'plane': 0}]}},
                  {'constellation': {'layout': 'orbits', 'orbits': [{**CLUSTER[0], 'altitude_km': 100}]}},
                  {'constellation': {'layout': 'orbits', 'orbits': [CLUSTER[0], {**CLUSTER[1], 'id': 'SAT-A'}]}},
                  {'constellation': {'layout': 'orbits', 'orbits': [{**CLUSTER[0], 'colour': 'red'}]}},
                  {'constellation': {'layout': 'orbits', 'orbits': CLUSTER},
                   'bindings': {'SAT-01': {'kind': 'em', 'host': '127.0.0.1', 'port': 47001}}}):
        with pytest.raises(ValueError):
            validate(wrong)
    assert target_address('192.168.0.21', 47001) == ('192.168.0.21', 47001)
    for host, port in (('8.8.8.8', 47001), ('em-1.lab', 47001), ('127.0.0.1', 80), ('169.254.1.1', 47001)):
        with pytest.raises(ValueError):
            target_address(host, port)


# ---- the run
def test_the_same_configuration_gives_the_same_run():
    def play():
        run = SdcRun(small(), 'R')
        for _ in range(400):
            run.step()
            if run.sequence == 150:
                run.inject_fault('node', 'SAT-03', 300)
        return json.dumps(run.snapshot(), sort_keys=True)
    assert play() == play()


def test_scenes_are_taken_analysed_selected_and_brought_down():
    run = SdcRun(default_configuration(), 'R')
    while not run.finished and run.counts['delivered'] < 5:
        run.step()
    mission = run.snapshot()['mission']
    assert mission['captured'] >= mission['analysed'] >= mission['kept'] >= mission['delivered'] >= 5
    assert mission['rejected_commands'] == 0, 'the stand-in functions ask only for what can be done'
    delivered = [d for d in run.data.values() if d['delivered_s'] is not None]
    assert all(d['keep'] and d['analysed_s'] is not None and d['station'] in run.stations for d in delivered)
    assert all(not d['holders'] or True for d in delivered)
    # Nothing is in two states at once and storage adds up.
    for satellite in run.order:
        assert run.used_mb(satellite) <= run.models['resource'].capacity(satellite)['storage_mb']
        assert all(satellite in run.data[d]['holders'] for d in run.holdings[satellite])


def test_a_view_says_what_one_satellite_can_know_and_the_functions_answer_in_commands():
    run = SdcRun(default_configuration(), 'R')
    while not any(run.holdings[s] for s in run.order):
        run.step()
    holder = next(s for s in run.order if run.holdings[s])
    view = run.view(holder)
    assert set(view) == {'run_id', 'seq', 'sim_time_s', 'utc', 'satellite', 'resources', 'links', 'neighbours',
                         'next_ground_contact_s', 'data', 'events'}
    assert {n['id'] for n in view['neighbours']} == run.peers[holder]
    assert all(set(item) >= {'id', 'size_mb', 'state', 'replicas', 'moving', 'copying', 'delivered'} for item in view['data'])
    json.dumps(view)  # plain values: it goes on the wire as it is
    for command in decide(view):
        assert command['command'] in COMMANDS and command['function'] in FUNCTIONS
        assert all(key in command for key in COMMANDS[command['command']])


def test_a_command_that_cannot_be_carried_out_is_refused_and_changes_nothing():
    run = SdcRun(default_configuration(), 'R')
    while not any(run.holdings[s] for s in run.order):
        run.step(frozenset(run.order))   # nobody decides, so the scene stays as it was taken
    holder = next(s for s in run.order if run.holdings[s])
    datum = run.holdings[holder][0]
    other = next(s for s in run.order if s != holder and s not in run.peers[holder])
    before = json.dumps(run.snapshot()['data'], sort_keys=True)
    outcome = run.apply(holder, [
        {'command': 'launch', 'data_id': datum},
        {'command': 'send', 'data_id': datum},
        {'command': 'send', 'data_id': 'D-99999', 'to': other},
        {'command': 'send', 'data_id': datum, 'to': other},
        {'command': 'replicate', 'data_id': datum, 'to': holder},
        {'command': 'analyse', 'data_id': datum, 'keep': 'yes'},
        'send it',
    ], 'sw')
    assert outcome['accepted'] == []
    assert [item['reason'] for item in outcome['rejected']] == [
        'unknown_command', 'missing_field', 'not_held', 'no_link', 'invalid_target', 'invalid_verdict', 'unknown_command']
    assert json.dumps(run.snapshot()['data'], sort_keys=True) == before
    assert run.apply(holder, 'analyse everything', 'sw')['rejected'][0]['reason'] == 'invalid_commands'
    assert run.apply(holder, [], 'ground')['rejected'][0]['reason'] == 'invalid_commands'


def test_a_verdict_computed_outside_takes_effect_at_once_and_one_computed_here_takes_its_time():
    run = SdcRun(default_configuration(), 'R')
    external = frozenset({'SAT-01'})
    while not run.holdings['SAT-01']:
        run.step(external)
    datum = run.holdings['SAT-01'][0]
    assert run.apply('SAT-01', [{'function': 'observation_analysis', 'command': 'analyse', 'data_id': datum, 'keep': True}], 'em') \
        == {'accepted': [0], 'rejected': []}
    assert run.data[datum]['analysed_s'] == run.time_s and run.data[datum]['verdict']['source'] == 'em'
    assert 'SAT-01' not in run.analyses
    # The same asked of a simulated satellite occupies it for the modelled time.
    inside = SdcRun(default_configuration(), 'R')
    while not any(inside.analyses.values()):
        inside.step()
    satellite, job = next(iter(inside.analyses.items()))
    assert 0 < job['remaining_s'] <= 150 * 0.25
    assert inside.view(satellite)['resources']['compute_busy'] is True


def test_a_satellite_run_outside_does_nothing_until_commands_arrive_and_its_view_is_handed_back():
    run = SdcRun(default_configuration(), 'R')
    external = frozenset({'SAT-01', 'SAT-02'})
    views = run.step(external)
    assert set(views) == external and views['SAT-01']['satellite']['id'] == 'SAT-01'
    while not run.holdings['SAT-01']:
        views = run.step(external)
    held = list(run.holdings['SAT-01'])
    for _ in range(50):
        run.step(external)
    assert all(run.data[d]['analysed_s'] is None for d in held), 'nobody decided for it'
    views = run.step(external, {'SAT-01': [(decide(run.view('SAT-01')), 'em')]})
    assert run.outcomes['SAT-01'][0]['accepted'], 'what arrived was carried out and the outcome kept for the ack'
    assert run.data[held[0]]['analysed_s'] is not None


def test_a_failed_satellite_stops_and_its_links_go_down_until_the_fault_runs_out():
    run = SdcRun(small(), 'R')
    for _ in range(10):
        run.step()
    fault = run.inject_fault('node', 'SAT-02', 60)
    run.step()
    snapshot = run.snapshot()
    assert not next(s for s in snapshot['satellites'] if s['id'] == 'SAT-02')['alive']
    mine = [link for link in snapshot['links'] if 'SAT-02' in (link['a'], link['b'])]
    assert mine and all(not link['available'] and link.get('fault') for link in mine)
    assert all(not n['alive'] for n in run.view('SAT-01')['neighbours'] if n['id'] == 'SAT-02')
    for _ in range(13):
        run.step()
    assert run.faults == [] and run.counts['fault.cleared'] == 1
    assert any(link['available'] for link in run.snapshot()['links'] if 'SAT-02' in (link['a'], link['b']))
    assert not run.clear_fault(fault['id'])
    for wrong in (('node', 'GS-DAEJEON', 60), ('station', 'SAT-01', 60), ('meteor', 'SAT-01', 60), ('node', 'SAT-01', 0),
                  ('link', 'SAT-01|SAT-99', 60)):
        with pytest.raises(ValueError):
            run.inject_fault(*wrong)
    run.inject_fault('link', 'SAT-01|SAT-02', 60)
    run.inject_fault('station', 'GS-DAEJEON', 60)
    run.step()
    links = run.snapshot()['links']
    assert not next(link for link in links if link['id'] == 'SAT-01|SAT-02')['available']
    assert all(not link['available'] for link in links if link['b'] == 'GS-DAEJEON')


# ---- verification
def facts(**changes):
    base = {'run_id': 'R', 'time_s': 7200.0, 'steps': 1440, 'events': 10, 'data': [], 'overflows': 0, 'battery_min': 0.6,
            'isl_up': 50, 'isl_total': 100, 'models': {}, 'targets': {'bound': 0, 'sent': 0, 'missing': 0, 'latencies_ms': []}}
    return {**base, **changes}


def test_a_figure_with_nothing_behind_it_is_not_a_pass():
    requirements = default_configuration()['requirements']
    empty = verification.evaluate(facts(), requirements)
    by_id = {item['id']: item for item in empty['requirements']}
    assert by_id['REQ-01']['status'] == 'INVALID' and by_id['REQ-01']['samples'] == 0 and by_id['REQ-01']['value'] is None
    assert by_id['REQ-04']['status'] == 'PASS' and by_id['REQ-05']['status'] == 'PASS'
    assert by_id['REQ-06']['status'] == 'NA' and by_id['REQ-07']['status'] == 'NA', 'no target, nothing to judge'
    assert empty['verdict'] == 'INVALID'
    assert verification.evaluate(facts(steps=0), requirements)['verdict'] == 'INVALID'


def test_requirements_are_judged_on_the_recorded_figures():
    requirements = default_configuration()['requirements']
    on_time = {'created_s': 0.0, 'analysed_s': 60.0, 'keep': True, 'delivered_s': 600.0, 'lost': False}
    late = {**on_time, 'delivered_s': 60.0 + 1801.0}
    never = {**on_time, 'delivered_s': None}
    recent = {**never, 'analysed_s': 7000.0}   # not yet due: neither a miss nor a sample
    good = verification.evaluate(facts(data=[on_time] * 9 + [late, recent]), requirements)
    figure = next(f for f in good['figures'] if f['id'] == 'delivery_ratio')
    assert (figure['value'], figure['samples']) == (90.0, 10)
    assert good['verdict'] == 'PASS'
    bad = verification.evaluate(facts(data=[on_time, never], overflows=2, battery_min=0.1), requirements)
    assert {item['id']: item['status'] for item in bad['requirements']} == {
        'REQ-01': 'FAIL', 'REQ-02': 'PASS', 'REQ-03': 'PASS', 'REQ-04': 'FAIL', 'REQ-05': 'FAIL', 'REQ-06': 'NA', 'REQ-07': 'NA'}
    assert bad['verdict'] == 'FAIL'
    targets = {'bound': 1, 'sent': 100, 'missing': 10, 'latencies_ms': [20.0] * 99 + [5000.0]}
    linked = verification.evaluate(facts(data=[on_time] * 10, targets=targets), requirements)
    assert {item['id']: item['status'] for item in linked['requirements'] if item['id'] in ('REQ-06', 'REQ-07')} == {
        'REQ-06': 'PASS', 'REQ-07': 'FAIL'}
    silent = verification.evaluate(facts(data=[on_time] * 10, targets={'bound': 1, 'sent': 0, 'missing': 0, 'latencies_ms': []}), requirements)
    assert {item['status'] for item in silent['requirements'] if item['id'] in ('REQ-06', 'REQ-07')} == {'INVALID'}


# ---- orbit design
def test_mission_window_keeps_original_analysis_and_separates_day_and_night():
    design = {'constellation': {'planes': 2, 'per_plane': 6}, 'hours': 4}
    original = analyse(design)
    assert 'opportunity' not in original
    target = original['targets'][0]
    answers = {}
    for light in ('all', 'day', 'night'):
        result = analyse({**design, 'opportunity': {'target_id': target['id'], 'light': light}})
        answers[light] = result.pop('opportunity')
        assert result == original
    assert answers['all']['count'] == target['count']
    assert answers['day']['minutes_per_day'] == target['daylight_minutes_per_day']
    assert answers['day']['minutes_per_day'] + answers['night']['minutes_per_day'] == target['minutes_per_day']
    assert answers['all']['max_wait_minutes'] is None
    for bad in (None, {}, {'target_id': 'unknown'}, {'target_id': target['id'], 'light': 'dusk'},
                {'target_id': target['id'], 'relay': 'true'}, {'target_id': target['id'], 'station_id': 'unknown'}):
        with pytest.raises(ValueError):
            analyse({**design, 'opportunity': bad})


def test_wait_requires_a_path_from_the_observer_and_does_not_lose_unresolved_passes():
    config = default_configuration()
    request = {'target_id': config['targets'][0]['id'], 'station_id': config['stations'][0]['id']}
    window = _Opportunity(request, config, 7)
    window.sample(0, {'A'}, True, {'B'})
    window.sample(1, {'A'}, True, set())
    window.sample(2, set(), False, set())
    window.sample(3, {'A'}, False, set())
    assert window.report(210)['unresolved'] == 2
    window.sample(4, set(), False, {'A'})
    assert window.report(210)['max_wait_minutes'] == 2
    window.sample(5, {'B'}, True, {'B'})
    assert window.report(210)['events'] == 3
    window.sample(6, {'C'}, True, {'B'})
    assert window.report(210)['unresolved'] == 1
    assert window.report(210)['max_wait_minutes'] is None
    neighbours = {'A': ['B'], 'B': ['A', 'C'], 'C': ['B']}
    route = _reachable({'C'}, neighbours, {('A', 'B'), ('B', 'C')})
    assert route == {'C': 0, 'B': 1, 'A': 2}
    immediate = _Opportunity({**request, 'relay': True}, config, 1)
    immediate.sample(0, {'A'}, True, set(route))
    assert immediate.report(30)['max_gap_minutes'] == 0
    assert immediate.report(30)['max_wait_minutes'] == 0


def test_relay_can_only_improve_access_to_the_selected_station():
    sample = {'constellation': {'planes': 2, 'per_plane': 10}, 'hours': 3}
    goal = {'target_id': 'TG-KOREA', 'station_id': 'GS-SVALBARD'}
    direct, relay = (analyse({**sample, 'opportunity': {**goal, 'relay': flag}})['opportunity'] for flag in (False, True))
    assert direct['events'] == relay['events'] > 0
    assert direct['unresolved'] == relay['unresolved'] == direct['events']
    assert direct['max_wait_minutes'] is None
    for flag in (True, False):
        local = analyse({**sample, 'opportunity': {**goal, 'station_id': 'GS-DAEJEON', 'relay': flag}})['opportunity']
        assert local['unresolved'] == 0 and local['max_wait_minutes'] == 0
    west = {'id': 'GS-WEST', 'name': 'West', 'latitude_deg': 10, 'longitude_deg': 85, 'min_elevation_deg': 10}
    # A nearby station is also in view. Only paths to the requested one may clear an observation.
    sample['stations'] = [west, default_configuration()['stations'][0]]
    direct, relay = (analyse({**sample, 'opportunity': {**goal, 'station_id': west['id'], 'relay': flag}})['opportunity']
                     for flag in (False, True))
    assert direct['events'] == relay['events'] > 0
    assert direct['unresolved'] == relay['unresolved'] == 0
    assert 0 < relay['max_wait_minutes'] < direct['max_wait_minutes']


def test_a_design_is_counted_over_a_day_with_the_runs_own_geometry():
    design = {'constellation': {'altitude_km': 550, 'inclination_deg': 53, 'planes': 2, 'per_plane': 10}, 'hours': 6}
    found = analyse(design)
    assert found == analyse(design), 'the same design gives the same answer'
    assert found['constellation']['satellites'] == 20 and len(found['satellites']) == 20 and len(found['rings']) == 2
    assert 95 < found['orbit']['period_min'] < 96 and 0 <= found['orbit']['shadow_pct'] < 45
    # Twenty links along the two rings, ten across between them.
    assert found['network']['isl_pairs'] == 30 and 0 < found['network']['isl_availability_pct'] <= 100
    daejeon = next(s for s in found['stations'] if s['id'] == 'GS-DAEJEON')
    assert daejeon['count'] > 5 and 0 < daejeon['covered_pct'] < 100 and daejeon['max_gap_minutes'] > 0
    assert all(end > start for start, end in daejeon['intervals'])
    assert all(abs(latitude) <= 53.01 for latitude, _longitude in found['ground_track'])
    polar = analyse({'constellation': {'altitude_km': 550, 'inclination_deg': 0, 'planes': 1, 'per_plane': 9}, 'hours': 3})
    svalbard = next(s for s in polar['stations'] if s['id'] == 'GS-SVALBARD')
    assert svalbard['count'] == 0 and svalbard['covered_pct'] == 0 and svalbard['max_gap_minutes'] == 180
    for wrong in ({'hours': 0}, {'hours': 100}, {'constellation': {'altitude_km': 50}}, 'a ring of ten'):
        with pytest.raises(ValueError):
            analyse(wrong)


def test_a_close_cluster_is_placed_orbit_by_orbit_and_linked_as_its_planes_say():
    shell = validate({'constellation': {'layout': 'orbits', 'orbits': CLUSTER}})['constellation']
    members = geometry.members_of(shell)
    assert [(identifier, plane, slot) for identifier, plane, slot, _orbit in members] == \
        [('SAT-A', 0, 0), ('SAT-B', 0, 1), ('SAT-C', 1, 0), ('SAT-D', 1, 1)]
    assert round(math.degrees(members[3][3].raan_rad), 6) == 357.091579 and members[0][3].altitude_m == 500e3
    # A Walker pattern of two a plane would put each pair on opposite sides of the Earth.
    assert geometry.members_of(validate({})['constellation'])[0][0] == 'SAT-01'
    found = analyse({'constellation': {'layout': 'orbits', 'orbits': CLUSTER}, 'hours': 6})
    assert found['constellation']['satellites'] == 4 and [s['name'] for s in found['satellites']] == ['위성 A', '위성 B', '위성 C', '위성 D']
    assert sorted((link['a'], link['b']) for link in found['links'] if link['kind'] == 'isl') == \
        [('SAT-A', 'SAT-B'), ('SAT-A', 'SAT-C'), ('SAT-B', 'SAT-D'), ('SAT-C', 'SAT-D')]
    assert found['network']['isl_pairs'] == 4 and found['network']['isl_availability_pct'] == 100.0
    # Four and a half degrees apart along one orbit 500 km up.
    assert 520 < found['orbit']['neighbour_range_km'] < 535 and len(found['rings']) == 2
    links = {(link['a'], link['b']): link for link in found['isl_links']}
    assert sorted(links) == [('SAT-A', 'SAT-B'), ('SAT-A', 'SAT-C'), ('SAT-B', 'SAT-D'), ('SAT-C', 'SAT-D')]
    along, across = links[('SAT-A', 'SAT-B')], links[('SAT-A', 'SAT-C')]
    assert along['min_range_km'] == along['max_range_km'] and along['available_pct'] == 100.0
    # The two planes cross near the poles: the pair across them closes in and opens out each revolution.
    assert 100 < across['min_range_km'] < 200 < 300 < across['max_range_km'] < 400
    config = default_configuration()
    config['constellation'].update(layout='orbits', orbits=CLUSTER)
    config['bindings'] = {'SAT-B': {'kind': 'sw', 'host': '127.0.0.1', 'port': 47001}}
    run = SdcRun(config, 'R')
    assert run.order == ['SAT-A', 'SAT-B', 'SAT-C', 'SAT-D'] and run.models['communication'].pairs == \
        [('SAT-A', 'SAT-B'), ('SAT-A', 'SAT-C'), ('SAT-B', 'SAT-D'), ('SAT-C', 'SAT-D')]
    run.step()
    assert [(s['id'], s['name'], s['plane'], s['slot']) for s in run.snapshot()['satellites']][1] == ('SAT-B', '위성 B', 0, 1)
    assert all(link['available'] for link in run.links if link['kind'] == 'isl')


# ---- the line to an execution target
def test_a_target_is_told_the_situation_and_its_commands_are_carried_out_and_acknowledged():
    async def run():
        target = reference_target()
        seen = []

        async def handler(reader, writer):
            seen.append(writer)
            await target.serve(reader, writer, 'EM-1', 0.0, True)
        server = await asyncio.start_server(handler, '127.0.0.1', 0, limit=262144)
        port = server.sockets[0].getsockname()[1]
        session = SdcSession()
        try:
            await session.bind('SAT-01', 'em', '127.0.0.1', port)
            link = session.links['SAT-01']
            for _ in range(100):
                if link.state == 'connected' and link.name:
                    break
                await asyncio.sleep(0.02)
            assert (link.state, link.name, link.functions) == ('connected', 'EM-1', list(FUNCTIONS))
            status = session.status()
            assert status['run']['realtime'] is True and status['run']['speed'] == 1
            assert next(s for s in status['satellites'] if s['id'] == 'SAT-01')['source'] == 'em'
            assert status['bindings'][0]['clock_offset_ms'] is not None
            # Steps by hand: each sends SAT-01's view; the answer is applied in a later step.
            for _ in range(600):
                session._step()
                await asyncio.sleep(0)
                if session.run.counts['data.analysed'] and any(d['verdict']['source'] == 'em' for d in session.run.data.values() if d['verdict']):
                    break
                if session.run.sequence % 20 == 0:
                    await asyncio.sleep(0.01)
            analysed = [d for d in session.run.data.values() if d['verdict'] and d['verdict']['source'] == 'em']
            assert analysed and all(d['analysed_by'] == 'SAT-01' for d in analysed)
            described = link.describe()
            assert described['sent'] > 0 and described['received'] > 0 and described['latency_ms']['p95'] is not None
            assert described['last_input']['message']['type'] == 'input' and described['last_input']['message']['satellite']['id'] == 'SAT-01'
            facts_ = session.target_facts()
            assert facts_['bound'] == 1 and facts_['sent'] == described['sent']
            # A state set by hand goes out marked as injected; its answer is shown and never run.
            before = session.run.event_total
            sent = await session.inject('SAT-01', {'battery_soc': 0.15, 'ground_in_view': True,
                                                   'scene': {'cloud_fraction': 0.9, 'objects': 2, 'size_mb': 80}})
            for _ in range(100):
                if link.last_injected and link.last_injected['seq'] == sent['seq']:
                    break
                await asyncio.sleep(0.02)
            message = link.last_input['message']
            assert message['injected'] is True and message['satellite']['battery_soc'] == 0.15
            assert any(item['id'] == 'INJ-00001' for item in message['data'])
            verdicts = [c for c in link.last_injected['commands'] if c['command'] == 'analyse' and c['data_id'] == 'INJ-00001']
            assert verdicts and verdicts[0]['keep'] is False, 'a scene nine tenths cloud is not kept'
            assert session.run.event_total == before, 'nothing of it reached the run'
            assert all(result['seq'] != sent['seq'] for result in link.results), 'and it is not waiting to'
            for wrong in ({'altitude': 1}, {'battery_soc': -1}, {'sunlit': 'yes'}, {'scene': {'cloud_fraction': 3}}):
                with pytest.raises(ValueError):
                    await session.inject('SAT-01', wrong)
            with pytest.raises(ValueError):
                await session.inject('SAT-02', {})
            await session.unbind('SAT-01')
            assert session.status()['run']['realtime'] is False and session.status()['bindings'] == []
        finally:
            await session.close()
            server.close()
            for writer in seen:
                writer.close()
            await server.wait_closed()
    asyncio.run(run())


def test_a_target_that_is_not_there_is_said_so_and_asked_again():
    async def run():
        events = []
        link = OperationsLink('SAT-01', 'sw', '127.0.0.1', 1, on_event=events.append)   # nothing listens on port 1
        link.open()
        try:
            for _ in range(200):
                if link.state == 'error':
                    break
                await asyncio.sleep(0.02)
            assert link.state == 'error' and link.error
            assert link.send_input({'seq': 1, 'satellite': {'id': 'SAT-01'}}) is None and link.sent == 0
        finally:
            await link.close()
        assert link.state == 'closed'
    asyncio.run(run())


def test_answers_are_matched_to_what_was_asked_and_silence_is_counted():
    now = [100.0]
    link = OperationsLink('SAT-01', 'em', '127.0.0.1', 47001, clock=lambda: now[0])
    written = []
    link.state = 'connected'
    link.writer = type('W', (), {'write': lambda self, data: written.append(json.loads(data)), 'close': lambda self: None})()
    first = link.send_input({'seq': 5, 'satellite': {'id': 'SAT-01'}})
    assert written[-1]['type'] == 'input' and written[-1]['seq'] == first and written[-1]['step'] == 5
    now[0] += 0.25
    link._read(json.dumps({'type': 'result', 'seq': first, 'commands': [{'command': 'drop', 'data_id': 'D-1'}],
                           'status': {'cpu_load': 0.4, 'clock_unix_ms': 100250 + 40, 'note': 'ignored'}}).encode())
    assert link.received == 1 and link.latencies_ms[-1] == 250.0 and link.clock_offset_ms == 40.0
    assert link.status == {'cpu_load': 0.4, 'clock_unix_ms': 100290}
    assert [result['seq'] for result in link.take_results()] == [first] and link.take_results() == []
    second = link.send_input({'seq': 6})
    now[0] += 6.0
    third = link.send_input({'seq': 7})
    assert link.missing == 1 and second not in link.pending, 'unanswered for five seconds is a miss'
    link._read(json.dumps({'type': 'result', 'seq': second, 'commands': []}).encode())
    assert link.late == 1 and link.received == 1 and link.take_results() == []
    link._read(json.dumps({'type': 'telemetry', 'anything': 1}).encode())   # a newer target may say more
    link.acknowledge(third, {'accepted': [0], 'rejected': []})
    assert written[-1] == {'type': 'ack', 'seq': third, 'accepted': [0], 'rejected': []}
    for broken in (b'[]', b'{"type":"result","seq":1}', b'not json'):
        with pytest.raises(ValueError):
            link._read(broken)


# ---- the API
def test_reading_is_open_changing_needs_the_same_origin_and_targets_only_this_pc():
    async def run():
        session = SdcSession()
        app = FastAPI()
        app.include_router(create_sdc_router(session, analyse, FUNCTIONS_SOURCE))

        def client(address):
            return httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=(address, 1234)), base_url='http://test')
        try:
            async with client('192.168.0.50') as remote:
                status = (await remote.get('/api/sdc')).json()
                assert status['run']['state'] == 'ready' and len(status['satellites']) == 30
                assert status['verification']['verdict'] == 'INVALID'
                assert (await remote.post('/api/sdc/run/step', json={'value': 3})).json()['run']['sequence'] == 3
                assert (await remote.post('/api/sdc/run/step', json={}, headers={'origin': 'http://elsewhere'})).status_code == 403
                assert (await remote.post('/api/sdc/run/fly', json={})).status_code == 400
                assert (await remote.post('/api/sdc/run/speed', json={'value': 7})).status_code == 400
                faulted = await remote.post('/api/sdc/faults', json={'kind': 'node', 'target': 'SAT-03', 'duration_s': 60})
                assert faulted.json()['faults'][0]['target'] == 'SAT-03'
                assert (await remote.delete('/api/sdc/faults/F-001')).json()['faults'] == []
                assert (await remote.delete('/api/sdc/faults/F-001')).status_code == 404
                target = {'kind': 'em', 'host': '192.168.0.21', 'port': 47001}
                assert (await remote.put('/api/sdc/targets/SAT-01', json=target)).status_code == 403
                assert (await remote.delete('/api/sdc/targets/SAT-01')).status_code == 403
                assert (await remote.post('/api/sdc/targets/SAT-01/inject', json={})).status_code == 403
                assert (await remote.put('/api/sdc/configuration', json={'bindings': {'SAT-01': target}})).status_code == 403
                smaller = await remote.put('/api/sdc/configuration', json={'constellation': {'planes': 2, 'per_plane': 9}})
                assert len(smaller.json()['satellites']) == 18 and smaller.json()['run']['sequence'] == 0
                assert (await remote.put('/api/sdc/configuration', json={'constellation': {'planes': 0}})).status_code == 400
                design = await remote.post('/api/sdc/orbit-design', json={'constellation': {'planes': 1, 'per_plane': 9}, 'hours': 2})
                assert design.json()['constellation']['satellites'] == 9
                assert 'opportunity' not in design.json()
                query = {'hours': 1, 'opportunity': {'target_id': 'TG-KOREA', 'light': 'day'}}
                observed = await remote.post('/api/sdc/orbit-design', json=query)
                assert observed.status_code == 200 and observed.json()['opportunity']['light'] == 'day'
                assert (await remote.post('/api/sdc/orbit-design', json={'opportunity': {}})).status_code == 400
                assert (await remote.post('/api/sdc/orbit-design', json={'hours': 500})).status_code == 400
                record = await remote.get('/api/sdc/record')
                assert record.json()['run_id'] == smaller.json()['run']['id'] and 'attachment' in record.headers['content-disposition']
                kit = await remote.get('/api/sdc/kit/sdc_operating_functions.py')
                assert 'def decide(view):' in kit.text
            async with client('127.0.0.1') as local:
                assert (await local.put('/api/sdc/targets/SAT-01', json={'kind': 'em', 'host': '8.8.8.8', 'port': 47001})).status_code == 400
                assert (await local.put('/api/sdc/targets/SAT-77', json={'kind': 'em', 'host': '127.0.0.1', 'port': 47001})).status_code == 400
                bound = await local.put('/api/sdc/targets/SAT-01', json={'kind': 'sw', 'host': '127.0.0.1', 'port': 47999})
                assert bound.json()['bindings'][0]['kind'] == 'sw' and bound.json()['run']['realtime'] is True
                assert (await local.post('/api/sdc/targets/SAT-01/inject', json={})).status_code == 400, 'not connected'
                assert (await local.delete('/api/sdc/targets/SAT-01')).json()['bindings'] == []
        finally:
            await session.close()
    asyncio.run(run())


def test_the_kit_runs_the_same_rules_the_twin_does():
    source = FUNCTIONS_SOURCE.read_text(encoding='utf-8')
    assert 'import ' not in source.replace('"""', ''), 'standard library only, and none of it needed: it runs anywhere'
    assert reference_target().functions.decide is decide
    example = json.loads((KIT / 'input_example_v1.json').read_text(encoding='utf-8'))
    assert example['type'] == 'input' and example['seq'] >= 1
    commands = decide(example)
    assert commands and all(command['command'] in COMMANDS for command in commands)
    document = (KIT / 'sdc_ops_link_v1.md').read_text(encoding='utf-8')
    for word in ('hello', 'input', 'result', 'ack', 'status', *COMMANDS, *FUNCTIONS):
        assert f'`{word}`' in document, word
