"""Compare the old and energy-aware timetable on one frozen demand fixture.

No native day simulation is run. This checks deterministic planned throughput,
resource reservations and explicit unserved demand before an operator runs the
full Cesium/native day. The frozen demand is a lower bound if reconstructed
from an old schedule rather than the original generator request.
"""
import argparse
import hashlib
import json
from pathlib import Path

from digital_twin.model_library import flight_scheduler, schedule_planning
from user_application.uam_mission.plan_generation import build_timings


def compare(fixture_path, layouts_path, network_path, profile_path, seed):
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    records = json.loads(layouts_path.read_text(encoding="utf-8"))["vertiports"]
    network = json.loads(network_path.read_text(encoding="utf-8"))
    profile = json.loads(profile_path.read_text(encoding="utf-8"))["values"]
    pairs = sorted({tuple(sorted((row["from"], row["to"]))) for row in fixture["demand"]})
    old = schedule_planning.defaults()
    old.update(native_air_allowance_s=0, arrival_entry_headway_s=0)
    old_timings, notes, blocked = build_timings(
        [{"from": a, "to": b} for a, b in pairs], records, network, profile,
        all_options=True, planning=old)
    new = schedule_planning.defaults()
    new_timings = {key: [schedule_planning.apply_phase_floors(option, new)
                         for option in choices] for key, choices in old_timings.items()}
    chargers = {record["id"]: [item["gate"] for item in record["layout"].get("chargers", ())]
                for record in records}
    settings = dict(demand=fixture["demand"], fleet=fixture["fleet"], stands=fixture["stands"],
                    fatos=fixture["fatos"], seed=seed, start_minutes=390, end_minutes=1320)

    def run(timings, planning, energy):
        answer = flight_scheduler.schedule(
            timing=lambda a, b, _g1, _g2: timings[(a, b)], planning=planning,
            charger_gates=chargers, energy_planning=energy,
            arrival_capacity_guard=energy, **settings)
        return dict(answer["summary"], unresolved_examples=[{
            "flight": item["flight_plan_id"], "aircraft": item["aircraft_id"],
            "destination": item["destination_vertiport_id"],
            "off_block_s": item["off_block_s"]}
            for item in answer["flights"] if item["flight_status"] == "arrival_unresolved"][:10])

    return {"schema_version": 1, "fixture_sha256": hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
            "demand_basis": fixture["demand_basis"], "seed": seed,
            "available_pairs": len(old_timings), "blocked_pairs": len(blocked),
            "notes": notes[:10],
            "reference": run(old_timings, old, False),
            "planned_energy_and_entry": run(new_timings, new, True)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("fixture", "layouts", "network", "profile", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    result = compare(args.fixture, args.layouts, args.network, args.profile, args.seed)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: {name: value[name] for name in (
        "flights", "carried_passengers", "unserved_passengers", "unresolved_flights",
        "capacity_delay_seconds_total", "energy_wait_seconds_total")}
        for key, value in result.items() if key in ("reference", "planned_energy_and_entry")},
        ensure_ascii=False))


if __name__ == "__main__":
    main()
