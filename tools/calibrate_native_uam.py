"""Run a small, traffic-free native sample against an imported UAM plan.

This isolates route/physics timing from congestion. It never loads or changes
the live web session; sample size is deliberately bounded for quick iteration.
"""
import argparse
import csv
import io
import json
from pathlib import Path
import statistics

from communication.python.native_pilot import NativePilotLibrary
from models.flight_schedule import read_schedule
from engine.simulation.scenario_engine import ScenarioEngine
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots


def sample_rows(rows, count):
    ready = [row for row in rows if row["flight_status"] == "ready"]
    ready.sort(key=lambda row: float(row["airborne_time_sec"]))
    selected, pairs = [], set()
    for index in range(count * 2):
        row = ready[min(len(ready) - 1, round((index + .5) * len(ready) / (count * 2)))]
        pair = (row["origin_vertiport_id"], row["destination_vertiport_id"])
        if pair not in pairs:
            selected.append(row)
            pairs.add(pair)
        if len(selected) >= count:
            break
    return selected


def measure(schedule_path, layouts_path, network_path, policy_path, profile_path, count):
    with schedule_path.open(encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        columns, rows = reader.fieldnames, list(reader)
    records = json.loads(layouts_path.read_text(encoding="utf-8"))["vertiports"]
    network = json.loads(network_path.read_text(encoding="utf-8"))
    policy = json.loads(policy_path.read_text(encoding="utf-8"))
    profile = json.loads(profile_path.read_text(encoding="utf-8"))["values"]
    report = []
    for row in sample_rows(rows, count):
        stream = io.StringIO()
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        writer.writerow(row)
        pilots = ScenarioPilots(NativePilotLibrary(), workers=1, policy=policy["pilot"])
        engine = ScenarioEngine(read_schedule(stream.getvalue()), vertiports=records,
                                network=network, policy=policy, profile=profile,
                                ground_control=VertiportGroundControl(), pilots=pilots)
        try:
            for _ in range(1500):
                engine.advance(engine.time_s + 2)
                if engine.aircraft[row["aircraft_id"]].completed:
                    break
            events = {item["kind"]: item for item in engine.events
                      if item.get("flight_id") == row["flight_plan_id"] and item["kind"] in (
                          "off_block", "takeoff", "touchdown", "in_block", "battery_flight_end")}
            result = {"flight_id": row["flight_plan_id"], "aircraft_id": row["aircraft_id"],
                      "seats": int(row["seat_capacity"]), "origin": row["origin_vertiport_id"],
                      "destination": row["destination_vertiport_id"],
                      "planned_offblock_to_touchdown_s": round(float(row["block_time_sec"])
                          - float(row["touchdown_to_in_block_sec"]), 1),
                      "planned_touchdown_to_inblock_s": float(row["touchdown_to_in_block_sec"]),
                      "completed": "in_block" in events}
            if result["completed"] and "off_block" in events:
                result.update({"native_offblock_to_touchdown_s": round(
                    events["touchdown"]["time_s"] - events["off_block"]["time_s"], 1),
                    "native_touchdown_to_inblock_s": round(
                        events["in_block"]["time_s"] - events["touchdown"]["time_s"], 1),
                    "native_hold_s": events["touchdown"].get("hold_s", 0),
                    "native_flight_energy_kwh": events["battery_flight_end"]["energy"]["flight_used_kwh"],
                    "native_flight_deficit_kwh": events["battery_flight_end"]["energy"]["flight_deficit_kwh"]})
                result["native_overrun_s"] = round(result["native_offblock_to_touchdown_s"]
                                                   - result["planned_offblock_to_touchdown_s"], 1)
            report.append(result)
        finally:
            engine.close()
    clean = [item["native_overrun_s"] for item in report
             if item["completed"] and item["native_hold_s"] == 0]
    return {"schema_version": 1, "method": "isolated single-flight native FastPhysics + SimpleFlight",
            "sources": {"schedule": str(schedule_path), "layouts": str(layouts_path),
                        "network": str(network_path), "policy": str(policy_path),
                        "profile": str(profile_path)},
            "samples": report, "clean_samples": len(clean),
            "clean_median_overrun_s": round(statistics.median(clean), 1) if clean else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("schedule", "layouts", "network", "policy", "profile", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--samples", type=int, default=12)
    args = parser.parse_args()
    if not 1 <= args.samples <= 24:
        parser.error("samples must be 1..24")
    result = measure(args.schedule, args.layouts, args.network, args.policy, args.profile, args.samples)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "samples": len(result["samples"]),
                      "clean": result["clean_samples"],
                      "median_overrun_s": result["clean_median_overrun_s"]}))


if __name__ == "__main__":
    main()
