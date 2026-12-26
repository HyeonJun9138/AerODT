"""Record a regional representative day offline. No connection to live sessions."""

import argparse
import csv
import gc
import io
import json
import os
import time
from collections import Counter
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from communication.python import processor_classes
from data.simulation.operations_records import OperationsHistory
from data.simulation.storage_layout import operator_workspace
from data.settings.decision_settings import DecisionSettings
from data.settings.operating_profile_settings import OperatingProfileSettings
from data.terrain.local_dem import LocalDem
from models import flight_schedule, route_network, vertiport_layout
from models.operations_buildings import OperationsBuildings
from engine.simulation import rotation_parking
from engine.simulation.scenario_engine import HOLD_PHASES, ScenarioEngine
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.integrated_operations_plan import OperationsPlanner, EXISTING_REGIONS
from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey
from solutions.aam.integrated_operations.mission.operations_analysis import capture
from solutions.aam.integrated_operations.mission.psu_lab import PsuLab
from solutions.aam.integrated_operations.mission.route_studio import RouteStudio
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioRecorder
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators


def restore_rotations(source, facilities, routes):
    """Recover every scheduled leg of an archived scenario, including unstarted ones."""
    original = json.loads((source / 'summary.json').read_text(encoding='utf8'))['schedule']
    with (source / 'flights.csv').open(encoding='utf-8-sig', newline='') as stream:
        rows = list(csv.DictReader(stream))
    if len(rows) != original['flights']:
        raise ValueError('운항 계획과 원본 편수가 다릅니다.')
    assigned = {row['flight_plan_id']: {} for row in rows}
    with (source / 'events.jsonl').open('rb') as stream:
        for line in stream:
            if not any(kind in line for kind in (b'"stand_cleared"', b'"in_block"', b'"off_block"', b'"touchdown"')):
                continue
            event = json.loads(line)
            kind = event['kind']
            if kind not in ('stand_cleared', 'in_block', 'off_block', 'touchdown'):
                continue
            slot = assigned[event['flight_id']]
            if kind in ('stand_cleared', 'in_block'):
                slot['departure_stand_id' if kind == 'stand_cleared' else 'arrival_stand_id'] = event.get('stand')
            for pad in ('departure_fato', 'arrival_fato'):
                if event.get(pad):
                    slot[pad+'_id'] = event[pad]
    served = {row[k] for row in rows for k in ('origin', 'destination')}
    ports = [dict(p, layout=vertiport_layout.generate_layout(vertiport_layout.validate_definition(p)))
             for p in facilities if p['id'] in served]
    network = route_network.network(routes['nodes'], routes['links'], ports)
    # Historic seat classes have changed. Retain the asset and tail number.
    # The archive lacks booked loads. Budget a full cabin for boarding time.
    capacity = {c['asset_id']: c['seats'] for c in flight_schedule.SEAT_CLASSES}
    seats = {c['seats']: capacity[c['asset_id']] for c in original['by_seat_class']}
    text = io.StringIO()
    writer = csv.DictWriter(text, fieldnames=[*flight_schedule.REQUIRED_COLUMNS, 'touchdown_time'])
    writer.writeheader()
    for row in rows:
        identifier = row['flight_plan_id']
        n = seats[int(row['seats'])]
        slot = assigned[identifier]
        slot.setdefault('departure_fato_id', 'F1')
        slot.setdefault('arrival_fato_id', 'F2')
        writer.writerow(dict(flight_plan_id=identifier, aircraft_id=row['aircraft_id'],
                             origin_vertiport_id=row['origin'], destination_vertiport_id=row['destination'],
                             seat_capacity=n, passenger_count=n, off_block_time=row['planned_off_block'],
                             touchdown_time=row['planned_touchdown'], flight_status='ready', **slot))
    schedule = flight_schedule.read_schedule(text.getvalue(), vertiports=ports)
    if schedule['problems'] or len(schedule['flights']) != len(rows) or len(schedule['aircraft']) != original['aircraft']:
        raise ValueError(f"운항 편성 복원 실패 {schedule['problems'][:3]}")
    return schedule, ports, network


def replay_pose(engine, aircraft):
    """Only observed actuator/attitude values and the assigned transport pose."""
    if aircraft.airborne:
        return {key: round(value, 3) for key in ("pitch_deg", "roll_deg", "tilt_deg", "rotor_radps")
                if (value := aircraft.telemetry.get(key)) is not None}
    ground = aircraft.ground or {}
    carrier = ground.get("carrier")
    if not carrier:
        return {"skid_carrier": None}
    position = engine._ground_xy(ground["vertiport"], (aircraft.latitude, aircraft.longitude))
    sample = carrier.sample(position, aircraft.heading or 0., ground["distance_m"])
    return {"skid_carrier": {k: round(v, 3) if isinstance(v, float) else v for k, v in sample.items()}}


def write_dispatch(directory, schedule):
    """Save just enough of the input to audit the recorded battery and aircraft assignments."""
    legs = {}
    for leg in schedule['flights']:
        required = leg.get('required_departure_soc_pct')
        if type(required) not in (int, float) or not 0 < required <= 100:
            raise ValueError(f"Missing departure battery requirement for {leg['flight_id']}")
        legs[leg['flight_id']] = {k: leg[k] for k in ('aircraft_id', 'origin', 'destination', 'seats',
                                  'off_block_s', 'asset_id', 'required_departure_soc_pct')}
    if len(legs) != len(schedule['flights']):
        raise ValueError("Duplicate flight in dispatch plan")
    (directory / 'dispatch.json').write_text(
        json.dumps(dict(schedule_id=schedule['schedule_id'], legs=legs)), encoding='utf8')


SEOUL_ENTRY_SPACING_S = 240


def recording_policy(policy, region, *, recover=False, spacing_s=SEOUL_ENTRY_SPACING_S):
    """Meter the Seoul recording at the stand before sharing congested approach paths."""
    if region != "seoul" or recover:
        return policy
    # Separate pad queues let converging arrivals compete with departures at
    # mixed-use ports. Apply the existing PSU rules to the offline run only.
    psu = policy.get("psu", {})
    return {**policy, "psu": {**psu, "entry_per_fato": False,
            "entry_spacing_s": max(spacing_s, psu.get("entry_spacing_s", 0.)),
            "arrival_sequence_policy": "reserve"}}


def recording_ports(ports, network, schedule):
    """Keep long outbound taxis off the inbound pads at fully connected mixed hubs."""
    links = {(edge["from"], edge["to"]) for edge in network["links"]}
    result = []
    for port in ports:
        result.append(port)
        pads = port["layout"]["fatos"]
        if len(pads) < 4 or any(pad["role"] != "both" for pad in pads):
            continue
        place = port["id"]
        outgoing = [f for f in schedule["flights"] if f["origin"] == place]
        incoming = [f for f in schedule["flights"] if f["destination"] == place]
        if not outgoing or not incoming or any(len(f.get("route_path") or ()) < 3 for f in outgoing+incoming):
            continue
        # Retain the scheduled corridors. Never split a hub if an endpoint
        # would lose its link to a scheduled first or last waypoint.
        nodes = {f"fato:{place}:{pad['id']}" for pad in pads}
        if (any((n, f["route_path"][1]) not in links for n in nodes for f in outgoing)
                or any((f["route_path"][-2], n) not in links for n in nodes for f in incoming)):
            continue
        departures = Counter(f["departure_fato"] for f in outgoing)
        arrivals = Counter(f["arrival_fato"] for f in incoming)
        order = sorted((p["id"] for p in pads), key=lambda p: (arrivals[p]-departures[p], p))
        takeoff = set(order[:len(order)//2])
        assigned = [dict(p, role="takeoff" if p["id"] in takeoff else "landing") for p in pads]
        result[-1] = dict(port, layout=dict(port["layout"], fatos=assigned))
    return result


def recording_planner(routes, policy, survey):
    """Use the recording's actual PSU queue and spacing during slot allocation."""
    return OperationsPlanner(routes, PsuLab(None, policy=lambda: policy), survey_factory=survey)


def record(workspace, output, region, requests, seats, *, recover=None, plan_file=None, spacing_s=SEOUL_ENTRY_SPACING_S):
    started = time.monotonic()
    def load(name):
        return json.loads((workspace / "simulation" / name).read_text(encoding="utf8"))

    settings = json.loads((ROOT / "configs/web_dashboard/platform.json").read_text(encoding="utf8"))
    bare = LocalDem(ROOT / settings["bare_earth_dem_directory"])
    try:
        local = LocalDem(Path(settings.get('local_dem_directory') or workspace / 'terrain/user_dem'))
    except (OSError, ValueError, KeyError, TypeError):
        local = None
    policy = recording_policy(DecisionSettings(workspace / 'settings/decisions.json').read(), region,
                              recover=bool(recover), spacing_s=spacing_s)
    profile = OperatingProfileSettings(workspace / 'simulation/operating_profile.json')
    elevation = OperationsElevation(local, bare)

    def planning_survey(ports):
        return PlanningSurvey(ports, elevation, OperationsBuildings(ROOT / 'data/simulation/operations_buildings.zip', ports),
                              policy.get("pilot", {}), profile.read())

    if plan_file:
        # Use the complete surveyed plan. Rebuilding it from flights.csv would
        # discard each leg's energy requirement and the actual passenger loads.
        plan = json.loads(plan_file.read_text(encoding='utf-8-sig'))
        schedule, ports, network = plan["schedule"], plan["scenario_vertiports"], plan["scenario_network"]
        if not schedule or schedule.get("problems") or not schedule.get("flights"):
            raise ValueError("Expected an executable surveyed plan")
        groups = EXISTING_REGIONS[region][1]
        if not ports or any(not port.get('group', '').startswith(groups) for port in ports):
            raise ValueError("The surveyed vertiports do not match the recording region")
    elif recover:
        schedule, ports, network = restore_rotations(
            recover, load("vertiports.json")["vertiports"], load("routes.json"))
        # Archive verification explicitly keeps all original legs. Include
        # any required empty positioning flights in the plan before startup.
        schedule = rotation_parking.balance_parking(schedule, {p["id"]: p for p in ports}, network)
    else:
        routes = RouteStudio(None, lambda: (load("vertiports.json")["vertiports"], load("routes.json")))
        plan = recording_planner(routes, policy, planning_survey).plan(dict(
            route_study="existing", region=region, traffic=dict(
                demand_mode="flights", start_minutes=390, end_minutes=1320, daily_flights=requests, seats=seats, seed=1)))
        schedule, ports, network = plan["schedule"], plan["scenario_vertiports"], plan["scenario_network"]
    if not schedule:
        raise ValueError("No executable flights in the selected region")
    if region == "seoul" and not recover and policy["psu"].get("allocate_fatos", True):
        ports = recording_ports(ports, network, schedule)
    print('scheduled', len(schedule['flights']), flush=True)
    if not recover and region == 'seoul':
        print('Shared arrival queue, spacing (s)', policy['psu']['entry_spacing_s'], flush=True)
    workers = settings.get('scenario_physics_workers')
    if workers == 'auto':
        workers = None
    if workers is not None and (type(workers) is not int or not 1 <= workers <= 64):
        raise ValueError('scenario_physics_workers must be auto or an integer in [1, 64]')
    logical = getattr(os, 'process_cpu_count', os.cpu_count)() or 1
    workers, fast = processor_classes.scenario_worker_counts(
        logical, workers, len(processor_classes.performance_sets() or ()))
    budgets = dict(scenario_physics_workers=workers, scenario_physics_fast_workers=fast)
    pilots = ScenarioPilots.for_operating_day(VehiclePilotLibraries(ROOT), budgets, policy.get('pilot'))
    print(region, pilots.mode, pilots.workers, 'workers', flush=True)
    recorder = ScenarioRecorder(output, region)
    recorder.directory.mkdir(parents=True, exist_ok=False)
    def preparing(stage, done, total):
        if done in (0, 1, total) or done % 250 == 0:
            print(stage, done, total, round(time.monotonic()-started, 1), flush=True)
    try:
        if not recover:
            write_dispatch(recorder.directory, schedule)
        engine = ScenarioEngine(schedule, vertiports=ports, network=network, pilots=pilots,
                                profile=profile.read, policy=policy, elevation=elevation,
                                obstacles=OperationsBuildings(ROOT / 'data/simulation/operations_buildings.zip', ports),
                                vertiport_operators=VertiportOperators(ports),
                                ground_control=VertiportGroundControl(), on_prepare=preparing)
    except BaseException:
        pilots.close()
        raise
    schedule = engine.schedule
    start = int(schedule["window"]["start_s"])
    history = OperationsHistory()
    native_flights = set()
    def report():
        state = engine.summary()
        print(state['clock'], 'elapsed', round(time.monotonic()-started, 1),
              'completed', state['flights_completed'], '/', state['flights'], 'active', state['active'],
              'airborne', state['airborne'], 'holding', state['holding'], 'parked', state['parked'],
              'native', len(native_flights), 'errors', state['problems'], flush=True)
        rows = []
        for a in engine.aircraft.values():
            rows.append(dict(aircraft=a.aircraft_id, flight=a.flight and a.flight['flight_id'],
                             next=a.flights[a.next_flight] if a.next_flight < len(a.flights) else None,
                             phase=a.phase, port=a.vertiport, stand=a.stand, ready=a.ready_s,
                             done=a.completed, cancelled=a.cancelled, failed=a.failed,
                             battery_pct=round(a.battery_pct, 3), charge_state=a.energy.charge_state,
                             native=a.pilot_active, lat=a.latitude, lon=a.longitude, alt=a.altitude,
                             instruction=dict(a.instruction), velocity=a.speed_mps,
                             gate=a.clearance and a.clearance.stand, hold_s=a.hold_seconds))
        tmp = recorder.directory / 'status.tmp'
        tmp.write_text(json.dumps(dict(summary=state, aircraft=rows, problems=engine.problems[:8]),
                                  ensure_ascii=False, default=str), encoding='utf8')
        # A Windows reader can briefly deny replacement of its open file.
        # This optional progress view is independent of the flight ledger.
        for attempt in range(6):
            try:
                tmp.replace(recorder.directory / 'status.json')
                break
            except PermissionError:
                if attempt == 5:
                    print('Progress snapshot still in use, retaining the last view', flush=True)
                else:
                    time.sleep(.02 * 2**attempt)

    def observe(engine):
        for a in engine.aircraft.values():
            if a.flight and a.airborne and a.pilot_active and a.telemetry:
                native_flights.add(a.flight['flight_id'])
        # The recorder only persists active tracks. Do not materialise UI
        # details of every inactive aircraft for every second of the night.
        recorder.track(engine.time_s, (dict(
            aircraft_id=a.aircraft_id, flight_id=a.flight['flight_id'], phase=a.phase, airborne=a.airborne,
            latitude_deg=a.latitude, longitude_deg=a.longitude, altitude_m=a.altitude, heading_deg=a.heading,
            speed_mps=a.speed_mps, holding=a.phase in HOLD_PHASES, hold_seconds=a.hold_seconds,
            replay_pose=replay_pose(engine, a),
            battery_pct=round(a.battery_pct, 3), energy={'power_kw': a.energy.power_kw})
            for a in engine.aircraft.values() if a.flight))
        offset = len(history.events)
        for event in history.observe(engine.events)[offset:]:
            recorder.event(event)
        if (engine.time_s-start) % 120 == 0:
            report()
            # Match the live session's collector strategy in the dedicated
            # CLI process. Keep each sweep from scanning the entire archive.
            if __name__ == '__main__':
                if (engine.time_s-start) % 3600 == 0:
                    gc.unfreeze()
                gc.collect()
                gc.freeze()
        if (engine.time_s-start) % 3600 == 0:
            recorder._wait()
            if recorder.write_errors:
                raise ValueError("Errors while recording the service day")

    try:
        second = 0
        while True:
            engine.advance(start + second)
            observe(engine)
            if engine.problems or any(a.failed or a.cancelled for a in engine.aircraft.values()):
                report()
                raise ValueError(f"Native operation interrupted: {engine.problems[:3]}")
            # Keep recording late movements until the last confirmed flight
            # parks, including any part beyond the next live clock rollover.
            if second >= 86400 and all(a.finished for a in engine.aircraft.values()):
                break
            second += 1
        report()
        if (native_flights != set(engine.flights) or any(
                a.completed != len(a.flights) or not a.finished or a.phase != 'parked'
                or engine.psu._stands.occupant(a.vertiport, a.stand) != a.aircraft_id
                for a in engine.aircraft.values())):
            raise ValueError("Every leg must fly natively and every aircraft must reach its final stand")
        (recorder.directory / 'native_flights.json').write_text(
            json.dumps(sorted(native_flights)), encoding='utf8')
        recorder.finish(engine, schedule, analysis=capture(engine, schedule, region, events=history.events))
    finally:
        if __name__ == '__main__':
            gc.unfreeze()
        recorder.close()
        engine.close()
    if recorder.write_errors:
        raise ValueError("Errors while recording the service day")
    # A region may have no movements overnight. Only a completed pass can
    # attest to that silence, which cannot be inferred from the last track.
    (recorder.directory / "coverage.json").write_text(json.dumps(dict(
        region=region, start=start, end=engine.time_s, rows=recorder.rows, flight_engine=pilots.mode,
        native_flights=len(native_flights))), encoding="utf8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("region", choices=EXISTING_REGIONS)
    parser.add_argument("output", type=Path)
    parser.add_argument("--workspace", type=Path)
    parser.add_argument("--requests", type=int, default=480)
    parser.add_argument("--seats", type=int, choices=(4, 6), default=6)
    parser.add_argument("--entry-spacing-s", type=int, choices=(150, 180, 240, 300), default=SEOUL_ENTRY_SPACING_S,
                        help="Minimum Seoul arrival and observed departure gap in seconds")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--recover", type=Path, help="Rehearse all rotations from an archived operations directory")
    source.add_argument("--plan", type=Path, help="Record an already surveyed plan including mixed fleet assignments")
    args = parser.parse_args(argv)
    record(args.workspace or operator_workspace(ROOT), args.output, args.region, args.requests, args.seats, recover=args.recover,
           plan_file=args.plan, spacing_s=args.entry_spacing_s)


if __name__ == "__main__":
    main()
