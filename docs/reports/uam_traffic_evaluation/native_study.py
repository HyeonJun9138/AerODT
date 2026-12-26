"""Read frozen routes and fly isolated native multi-aircraft finite demand waves.

No operational server or source settings are changed. The 120 m / 45 m pair
screen is a research diagnostic, not an approved separation minimum.
"""
from concurrent.futures import ProcessPoolExecutor, as_completed
from collections import Counter
from copy import deepcopy
import argparse
import csv
import io
import itertools
import json
import math
import os
from pathlib import Path
import random
import sys
import time

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from models.flight_schedule import read_schedule, clock_text
from engine.simulation.scenario_engine import ScenarioEngine
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from tools.replay_arrival_authority import assert_unique_final_pad_owners

OUT = ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
PAIRS = {'seoul': ('VP001', 'VP002'), 'ulsan': ('VP024', 'VP021')}

def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')

def write_csv(path, rows):
    if not rows:
        return
    with path.open('w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader(); writer.writerows(rows)

def make_schedule(ports, region, interval, seed, per_origin=4):
    rng = random.Random(seed)
    first, second = PAIRS[region]
    rows = []
    for side, (origin, destination) in enumerate(((first, second), (second, first))):
        for i in range(per_origin):
            identifier = f'{side+1}{i+1:02d}'
            rows.append({'flight_plan_id': 'T'+identifier, 'aircraft_id': 'A'+identifier,
                'seat_capacity': 4 if i % 2 == 0 else 6, 'passenger_count': 2,
                'origin_vertiport_id': origin, 'destination_vertiport_id': destination,
                'departure_stand_id': f'G{i+1}', 'departure_fato_id': 'F1',
                'arrival_stand_id': f'G{i+5}', 'arrival_fato_id': 'F2',
                'off_block_time': clock_text(23400+i*interval+rng.randrange(16)),
                'flight_status': 'ready', 'scenario_date': '2026-10-07'})
    stream = io.StringIO(); w = csv.DictWriter(stream, fieldnames=list(rows[0]))
    w.writeheader(); w.writerows(rows)
    text = stream.getvalue()
    schedule = read_schedule(text, vertiports=ports)
    return schedule, text

def finite_percentile(values, q):
    values = sorted(values)
    if not values: return None
    v = (len(values)-1)*q; i = int(v)
    return values[i] + (values[min(i+1, len(values)-1)]-values[i])*(v-i)

def run_case(config):
    started = time.perf_counter()
    frozen = json.loads((OUT/'inputs/frozen.json').read_text(encoding='utf-8'))
    ports, net, profile, policy = (frozen[k] for k in ('ports', 'network', 'profile', 'policy'))
    region, interval, condition, seed = (config[k] for k in ('region', 'interval_s', 'condition', 'seed'))
    name = f'{region}_{interval}_{condition}_{seed}'
    schedule, schedule_csv = make_schedule(ports, region, interval, seed, config.get('per_origin', 4))
    if condition == 'geometry_guard':
        policy['psu']['assume_distinct_fatos_separated'] = False
        policy['psu']['assume_mixed_separated'] = False
    policy['pilot'] = deepcopy(policy['pilot'])
    os.environ['AERODT_NATIVE_MODEL_DIRECTORY'] = str(ROOT/'data/workspace/build/aerodt/windows-release/bin/vehicle_models')
    logger = RunLogger(ROOT/'data/workspace', 'uam_native_traffic_study',
        {'case': name, 'config': config, 'schedule_csv': schedule_csv, 'profile': profile,
         'policy': policy, 'input_manifest': str(OUT/'inputs/manifest.json'),
         'sample_s': 1, 'record_s': 5, 'screen_horizontal_m': 120, 'screen_vertical_m': 45})
    print('START', name, logger.run_id, flush=True)
    operators = VertiportOperators(ports)
    engine = None
    cursor = 0; series = []; near = []; pairs_active = set(); near_episodes = 0
    maximum_airborne = 0; minimum_3d = None; minimum_pair = None; blocked = None; released = False
    flight_metrics = {}; final_conflicts = []; authority = set(); unauthorized = []
    departure_seen = set(); touchdown_seen = set(); completed_seen = set()
    hold_seconds = Counter(); ground_wait_seconds = Counter(); phase_seconds = Counter()
    run_error = None
    try:
        engine = ScenarioEngine(schedule, vertiports=ports, network=net, profile=profile, policy=policy,
            pilots=ScenarioPilots(VehiclePilotLibraries(ROOT), workers=2, policy=policy['pilot']),
            vertiport_operators=operators, ground_control=VertiportGroundControl())
        t0 = engine.time_s
        for flight in schedule['flights']:
            flight_metrics[flight['flight_id']] = {'flight_id': flight['flight_id'],
                'aircraft_id': flight['aircraft_id'], 'origin': flight['origin'], 'destination': flight['destination'],
                'model': 'quad' if flight['seats'] == 4 else 'front', 'requested_s': flight['off_block_s'],
                'actual_off_s': None, 'takeoff_s': None, 'touchdown_s': None, 'completed_s': None,
                'departure_delay_s': None, 'block_elapsed_s': None, 'status': 'unstarted'}
        while engine.time_s-t0 < config.get('horizon_s', 3600):
            engine.advance(engine.time_s+1)
            now = engine.time_s
            states = engine.states()
            active = [s for s in states if s['airborne']]
            maximum_airborne = max(maximum_airborne, len(active))
            exposure = len(active) >= 2
            if condition.startswith('approach_'):
                exposure = any(e['kind']=='arrival_request' and e.get('destination')==PAIRS[region][1] for e in engine.events)
            if condition in ('single_closure', 'all_closure','approach_single_closure','approach_all_closure') and blocked is None and exposure:
                destination = PAIRS[region][1]
                selected = operators.resource_ids(destination, 'fato')
                if condition.endswith('single_closure'): selected = ['F2']
                for fato in selected:
                    operators.set_operational_state(destination, 'fato', fato, 'closed', now_s=now)
                blocked = now
                logger.log('injection', 'unannounced FATO closure', data={'time_s': now, 'vertiport': destination, 'fatos': list(selected)})
            if blocked is not None and not released and now-blocked >= 600:
                for fato in selected:
                    operators.set_operational_state(destination, 'fato', fato, 'available', now_s=now)
                released = True
                logger.log('injection', 'FATO reopening', data={'time_s': now})
            try:
                assert_unique_final_pad_owners(engine.psu.clearances(kind='arrival', active_only=True))
            except AssertionError as exc:
                final_conflicts.append({'time_s': now, 'error': str(exc)})
            current_pairs = set(); closest = None
            for a, b in itertools.combinations(active, 2):
                h = math.hypot((a['latitude_deg']-b['latitude_deg'])*111320,
                    (a['longitude_deg']-b['longitude_deg'])*111320*math.cos(math.radians((a['latitude_deg']+b['latitude_deg'])/2)))
                v = abs(a['altitude_m']-b['altitude_m']); d = math.hypot(h, v)
                item = {'time_s': now, 'a': a['aircraft_id'], 'b': b['aircraft_id'],
                        'horizontal_m': h, 'vertical_m': v, 'distance_m': d,
                        'phase_a': a['phase'], 'phase_b': b['phase']}
                if minimum_3d is None or d < minimum_3d: minimum_3d, minimum_pair = d, item
                if closest is None or d < closest['distance_m']: closest = item
                if h < 120 and v < 45:
                    key = tuple(sorted((a['aircraft_id'], b['aircraft_id'])))
                    current_pairs.add(key); near.append(item)
            near_episodes += len(current_pairs-pairs_active); pairs_active = current_pairs
            for s in states:
                aid = s['aircraft_id']; fid = s['flight_id']
                phase_seconds[s['phase']] += 1
                if s['holding']: hold_seconds[aid] += 1
                if s['ground_waiting']: ground_wait_seconds[aid] += 1
                if fid:
                    m = flight_metrics[fid]
                    if m['actual_off_s'] is None:
                        m['actual_off_s'] = now; m['departure_delay_s'] = max(0, now-m['requested_s'])
                    m['status'] = 'pilot_failed' if s['pilot_failed'] else 'in_progress'
                aircraft = engine.aircraft[aid]
                if aircraft.completed and aid not in completed_seen:
                    completed_seen.add(aid)
                    m = next(m for m in flight_metrics.values() if m['aircraft_id'] == aid)
                    m['completed_s'] = now; m['status'] = 'completed'
                    m['block_elapsed_s'] = now-m['requested_s']
            for event in engine.events[cursor:]:
                logger.log('mission_event', event['kind'], data=event)
                fid = event.get('flight_id')
                if event['kind'] == 'final_arrival_authorized': authority.add(fid)
                if event['kind'] == 'touchdown':
                    if fid not in authority: unauthorized.append(fid)
                    touchdown_seen.add(fid)
                    if fid in flight_metrics: flight_metrics[fid]['touchdown_s'] = event['time_s']
                if event['kind'] == 'takeoff':
                    departure_seen.add(fid)
                    if fid in flight_metrics: flight_metrics[fid]['takeoff_s'] = event['time_s']
            cursor = len(engine.events)
            if int(now-t0) % 5 == 0:
                snapshot = [{k:s.get(k) for k in ('aircraft_id','flight_id','latitude_deg','longitude_deg','altitude_m',
                    'phase','airborne','holding','speed_mps','heading_deg','pitch_deg','roll_deg','tilt_deg','asset_id','pilot_failed')}
                    for s in states]
                logger.log('observation', 'native fleet sampled', data={'time_s': now, 'states': snapshot})
                series.append({'time_s': now, 'elapsed_s': now-t0, 'airborne': len(active),
                    'holding': sum(s['holding'] for s in states), 'completed': len(completed_seen),
                    'departures': len(departure_seen), 'touchdowns': len(touchdown_seen),
                    'unstarted': sum(m['actual_off_s'] is None for m in flight_metrics.values()),
                    'closest_m': closest['distance_m'] if closest else None})
            if len(completed_seen) == len(flight_metrics): break
            if all(a.failed or a.finished for a in engine.aircraft.values()): break
            if int(now-t0) % 600 == 0:
                print('PROGRESS', name, round(now-t0), 'complete', len(completed_seen), flush=True)
        summary = engine.summary()
        for m in flight_metrics.values():
            if m['status'] == 'in_progress': m['status'] = 'unfinished_at_horizon'
            m['observed_hold_s'] = hold_seconds[m['aircraft_id']]
            m['observed_ground_wait_s'] = ground_wait_seconds[m['aircraft_id']]
        delays = [m['departure_delay_s'] for m in flight_metrics.values() if m['departure_delay_s'] is not None]
        result = {**config, 'case': name, 'run_id': logger.run_id, 'summary': summary,
            'simulated_s': engine.time_s-t0, 'wall_s': time.perf_counter()-started,
            'statuses': dict(Counter(m['status'] for m in flight_metrics.values())),
            'completed': len(completed_seen), 'planned': len(flight_metrics), 'takeoffs': len(departure_seen),
            'touchdowns': len(touchdown_seen), 'maximum_airborne': maximum_airborne,
            'departure_delay_mean_s': sum(delays)/len(delays) if delays else None,
            'departure_delay_p95_s': finite_percentile(delays, .95),
            'sampled_airborne_hold_s': sum(hold_seconds.values()),
            'sampled_ground_wait_s': sum(ground_wait_seconds.values()),
            'minimum_sampled_3d_m': minimum_3d, 'minimum_pair': minimum_pair,
            'screen_pair_seconds': len(near), 'screen_episodes': near_episodes,
            'duplicate_final_owner_samples': len(final_conflicts), 'touchdown_without_prior_authority': unauthorized,
            'closure_time_s': blocked, 'reopened': released, 'problems': engine.problems,
            'event_counts': dict(Counter(e['kind'] for e in engine.events)), 'phase_seconds': dict(phase_seconds),
            'source_design_changed': False, 'horizon_s': config.get('horizon_s', 3600)}
        write_csv(logger.run_dir/'flights.csv', list(flight_metrics.values()))
        write_csv(logger.run_dir/'timeseries.csv', series)
        write_csv(logger.run_dir/'pair_screen.csv', near)
        write_json(logger.run_dir/'result.json', result)
        write_json(logger.run_dir/'final_conflicts.json', final_conflicts)
        (logger.run_dir/'schedule.csv').write_text(schedule_csv, encoding='utf-8-sig')
        write_json(logger.run_dir/'routes.json', {str(k):[{'stage':p.stage,'points':[list(point) for point in p.points]} for p in r.phases] for k,r in engine._routes.items()})
        logger.finish('completed')
        (OUT/'native').mkdir(exist_ok=True)
        write_json(OUT/'native'/f'{name}.json', result)
        print('END', name, len(completed_seen), '/', len(flight_metrics), 'screen', len(near), 'wall', round(result['wall_s'],1), flush=True)
        return result
    except BaseException as exc:
        logger.finish('failed', repr(exc))
        print('ERROR', name, logger.run_id, repr(exc), flush=True)
        raise
    finally:
        if engine is not None: engine.close()

def main():
    p = argparse.ArgumentParser()
    p.add_argument('--smoke', action='store_true')
    p.add_argument('--approach-closure', action='store_true')
    p.add_argument('--workers', type=int, default=2)
    args = p.parse_args()
    if args.approach_closure:
        configs=[{'region':'seoul','interval_s':interval,'condition':condition,'seed':seed,'horizon_s':3600}
            for interval in (30,120,240) for condition in ('approach_single_closure','approach_all_closure') for seed in range(2001,2004)]
    elif args.smoke:
        configs=[{'region':'ulsan','interval_s':120,'condition':'normal','seed':2001,'horizon_s':3600}]
    else:
        configs=[{'region':region,'interval_s':interval,'condition':condition,'seed':seed,'horizon_s':3600}
            for region in PAIRS for interval in (30,120,240)
            for condition in ('normal','single_closure','all_closure','geometry_guard') for seed in range(2001,2004)]
    rows=[]
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        jobs=[]
        for config in configs:
            name=f"{config['region']}_{config['interval_s']}_{config['condition']}_{config['seed']}"
            saved=OUT/'native'/f'{name}.json'
            if saved.exists(): rows.append(json.loads(saved.read_text(encoding='utf-8')))
            else: jobs.append(pool.submit(run_case,config))
        for future in as_completed(jobs):
            rows.append(future.result())
            write_json(OUT/'native_results.json', rows)
    write_json(OUT/'native_results.json', rows)
    print('BATCH_COMPLETE',len(rows),flush=True)

if __name__=='__main__': main()
