"""Fit representative timetable energy curves from saved flight events.

Only completed flights with zero recorded air hold and zero flight deficit are
used. This is a planning calibration for the representative record-only model,
not an aircraft endurance approval.
"""
import argparse
from collections import defaultdict
import csv
import json
from pathlib import Path
import statistics


def fit(schedule_path, events_path, isolated_path=None):
    with schedule_path.open(encoding="utf-8-sig", newline="") as source:
        plans = {row["flight_plan_id"]: row for row in csv.DictReader(source)}
    events = defaultdict(dict)
    with events_path.open(encoding="utf-8") as source:
        for line in source:
            event = json.loads(line)
            if event["kind"] in ("touchdown", "battery_flight_end"):
                events[event["flight_id"]][event["kind"]] = event
    samples = defaultdict(list)
    for flight_id, pair in events.items():
        if flight_id not in plans or not all(kind in pair for kind in (
                "touchdown", "battery_flight_end")):
            continue
        energy = pair["battery_flight_end"]["energy"]
        if pair["touchdown"].get("hold_s", 0) > 0 or energy["flight_deficit_kwh"] > 0:
            continue
        capacity = int(energy["capacity_kwh"])
        samples[capacity].append((float(plans[flight_id]["airborne_time_sec"]),
                                  float(energy["flight_used_kwh"])))
    curves = {}
    for capacity, observations in sorted(samples.items()):
        if len(observations) < 5:
            continue
        mean_x = statistics.mean(x for x, _ in observations)
        mean_y = statistics.mean(y for _, y in observations)
        slope = sum((x - mean_x) * (y - mean_y) for x, y in observations) / sum(
            (x - mean_x) ** 2 for x, _ in observations)
        intercept = mean_y - slope * mean_x
        residuals = sorted(y - (intercept + slope * x) for x, y in observations)
        curves[str(capacity)] = {"samples": len(observations),
            "intercept_kwh": round(intercept, 2), "slope_kwh_per_s": round(slope, 4),
            "p80_residual_kwh": round(residuals[int(.8 * (len(residuals) - 1))], 2)}
    result = {"schema_version": 1, "method": "OLS on authored airborne seconds; add P80 positive residual",
              "filter": "completed, touchdown hold_s=0, flight energy deficit=0",
              "curves": curves, "source_flights": str(schedule_path), "source_events": str(events_path)}
    if isolated_path:
        from digital_twin.model_library import planning_energy
        isolated = json.loads(isolated_path.read_text(encoding="utf-8"))["samples"]
        covered = 0
        for item in isolated:
            plan = plans[item["flight_id"]]
            estimated = planning_energy.estimate_kwh(item["seats"],
                float(plan["airborne_time_sec"]))
            covered += estimated >= item["native_flight_energy_kwh"]
        result["isolated_crosscheck"] = {"samples": len(isolated), "estimate_covers": covered,
                                         "reserve_pct": 20}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--schedule", type=Path, required=True)
    parser.add_argument("--events", type=Path, required=True)
    parser.add_argument("--isolated", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = fit(args.schedule, args.events, args.isolated)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"curves": result["curves"],
                      "isolated_crosscheck": result.get("isolated_crosscheck")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
