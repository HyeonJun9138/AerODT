"""Replay a preserved schedule in a separate native process (never the live session)."""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from models import flight_schedule
from engine.simulation import decision_policy

ORIGINAL_SHA256 = "03932c3a51bea8fbbf7427b23d667166199e1065fb438821c35f8fd26f0e1511"
ORIGINAL_POLICY_ID = "d242ded4f882d94d"
ORIGINAL_SCENARIO_ID = "b632d117ba14465b-166c9f"


def reconstruct_snapshot(snapshot: dict, ports: list[dict]) -> dict:
    """Recreate the plan, rejecting any changed initial aircraft placement."""
    flights = copy.deepcopy(snapshot["flights"])
    schedule = {
        "schema_version": 1,
        "schedule_id": snapshot["schedule"]["schedule_id"],
        "name": "isolated-final-authority-replay",
        "date": "",
        "flights": flights,
        "aircraft": flight_schedule.fleet(flights),
        "vertiports": sorted({f["origin"] for f in flights} | {f["destination"] for f in flights}),
        "window": flight_schedule.window(flights),
        "problems": [],
        "problem_count": 0,
    }
    inventory = {p["id"]: [g["id"] for g in p["layout"]["gates"]] for p in ports}
    if flight_schedule.initial_state(schedule, inventory) != snapshot["initial_state"]:
        raise ValueError("Preserved initial placement does not match the reconstructed plan")
    return schedule


def assert_unique_final_pad_owners(clearances) -> None:
    owners = {}
    for clearance in clearances:
        if clearance.final_authorized_s is None:
            continue
        key = (clearance.vertiport, clearance.fato)
        previous = owners.setdefault(key, clearance.flight_id)
        if previous != clearance.flight_id:
            raise AssertionError(f"Simultaneous final FATO owners at {key}: {previous}, {clearance.flight_id}")


def sample_airborne_pair_separation(aircraft, *, horizontal_m=120, vertical_m=45):
    airborne = [a for a in aircraft if a.airborne and not a.failed and a.flight]
    breaches, minimum_horizontal, pairs = 0, None, []
    for i, left in enumerate(airborne):
        for right in airborne[i + 1:]:
            vertical = abs(left.altitude - right.altitude)
            if vertical >= vertical_m:
                continue
            north = math.radians(right.latitude - left.latitude) * 6371000
            east = math.radians(right.longitude - left.longitude) * 6371000 * math.cos(math.radians(left.latitude))
            horizontal = math.hypot(north, east)
            minimum_horizontal = horizontal if minimum_horizontal is None else min(minimum_horizontal, horizontal)
            if horizontal < horizontal_m:
                breaches += 1
                pairs.append({"aircraft_ids": [left.aircraft_id, right.aircraft_id],
                              "flight_ids": [left.flight['flight_id'], right.flight['flight_id']],
                              "phases": [left.phase, right.phase],
                              "horizontal_m": round(horizontal, 1),
                              "vertical_m": round(vertical, 1)})
    return {"breaches": breaches, "pairs": pairs,
            "minimum_horizontal_m": None if minimum_horizontal is None else round(minimum_horizontal, 1)}


def _read_inputs(snapshot_path: Path):
    raw = snapshot_path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if digest != ORIGINAL_SHA256:
        raise ValueError(f"Preserved snapshot SHA-256 mismatch: {digest}")
    snapshot = json.loads(raw)
    if snapshot.get("scenario_id") != ORIGINAL_SCENARIO_ID:
        raise ValueError("Preserved scenario ID mismatch")
    base = snapshot_path.parent
    files = {name: json.loads((base / f"{name}.json").read_text(encoding="utf-8"))
             for name in ("vertiports", "routes", "decisions", "operating_profile")}
    policy = decision_policy.validate(files["decisions"]["values"])
    policy_id = hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest()[:16]
    if policy_id != ORIGINAL_POLICY_ID:
        raise ValueError(f"Preserved policy mismatch: {policy_id}")
    return snapshot, files, policy, digest, policy_id


def make_engine(schedule, files, policy, *, workers):
    from communication.python.native_pilot import NativePilotLibrary
    from engine.simulation.scenario_engine import ScenarioEngine
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
    from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots

    ports = files["vertiports"]["vertiports"]
    return ScenarioEngine(
        schedule, vertiports=ports, network=files["routes"], elevation=None,
        profile=files["operating_profile"]["values"], policy=files["decisions"]["values"],
        pilots=ScenarioPilots(NativePilotLibrary(), workers=workers, policy=policy["pilot"]),
        ground_control=VertiportGroundControl(), vertiport_operators=VertiportOperators(ports))


def advance_audited(engine, until_s, *, progress_every_s=300):
    """Step the isolated engine; preserve only bounded audit output, not all telemetry."""
    events, pair_breaches, minimum_sampled_horizontal, breach_samples = [], 0, None, []
    first_final, last_touchdown, last_release = None, None, None
    last_sequence = 0
    previous_pads = dict(engine._active_pad_items())
    next_progress = engine.time_s + progress_every_s
    while engine.time_s < until_s:
        engine.advance(min(until_s, engine.time_s + 1))
        assert_unique_final_pad_owners(engine.psu.clearances(kind="arrival", active_only=True))
        current_pads = dict(engine._active_pad_items())
        for pad, owner in previous_pads.items():
            if current_pads.get(pad) != owner:
                release = {"kind": "observed_fato_release", "time_s": round(engine.time_s, 1),
                           "vertiport": pad[0], "fato": pad[1], "flight_id": owner}
                events.append(release)
                if pad[0] == "VP015":
                    last_release = release
        previous_pads = current_pads
        for event in engine.events:
            if event["event_sequence"] <= last_sequence:
                continue
            if event["kind"] in ("final_arrival_authorized", "touchdown"):
                events.append(event)
            if event["kind"] == "final_arrival_authorized" and first_final is None:
                first_final = event["time_s"]
            if event["kind"] == "touchdown" and event.get("destination") == "VP015":
                last_touchdown = event
        if engine.events:
            last_sequence = engine.events[-1]["event_sequence"]
        if int(engine.time_s) % 10 == 0:
            pair = sample_airborne_pair_separation(engine.aircraft.values())
            pair_breaches += pair["breaches"]
            if pair['pairs'] and len(breach_samples) < 200:
                breach_samples.append({'time_s': round(engine.time_s, 1), 'pairs': pair['pairs']})
            if pair["minimum_horizontal_m"] is not None:
                minimum_sampled_horizontal = (pair["minimum_horizontal_m"] if minimum_sampled_horizontal is None
                                               else min(minimum_sampled_horizontal, pair["minimum_horizontal_m"]))
        if engine.time_s >= next_progress:
            print(f"replay {engine.time_s:.1f}s {engine.summary()['flights_completed']} completed", flush=True)
            next_progress += progress_every_s
    return {"time_s": round(engine.time_s, 1), "summary": engine.summary(),
            "first_final_s": first_final, "vp015_last_touchdown": last_touchdown,
            "vp015_last_fato_release": last_release, "sampled_pair_breaches": pair_breaches,
            "minimum_sampled_horizontal_m": minimum_sampled_horizontal,
            "breach_samples": breach_samples,
            "events": events}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", required=True, type=Path)
    parser.add_argument("--until-s", required=True, type=float)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    snapshot_path = args.snapshot.resolve(strict=True)
    output_path = args.output.resolve()
    if output_path.parent != snapshot_path.parent:
        parser.error("Output must stay beside the preserved snapshot")
    snapshot, files, policy, digest, policy_id = _read_inputs(snapshot_path)
    schedule = reconstruct_snapshot(snapshot, files["vertiports"]["vertiports"])
    engine = make_engine(schedule, files, policy, workers=args.workers)
    try:
        try:
            result = advance_audited(engine, args.until_s)
            result["audit_passed"] = True
        except BaseException as error:
            result = {"audit_passed": False, "error": f"{type(error).__name__}: {error}",
                      "time_s": round(engine.time_s, 1), "summary": engine.summary()}
            raise
        finally:
            result.update({"source_scenario_id": ORIGINAL_SCENARIO_ID, "snapshot_sha256": digest,
                           "policy_id": policy_id, "schedule_id": schedule["schedule_id"]})
            output_path.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            print(f"wrote {output_path}", flush=True)
    finally:
        engine.close()


if __name__ == "__main__":
    main()
