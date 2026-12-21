"""Freeze a deterministic lower-bound demand fixture from an observed schedule.

The original generator request was not stored with the imported 3,808-flight
day. Its CSV contains carried passengers, not the demand it failed to serve;
the output therefore labels this reconstruction as a lower bound. All future
variants can use the *same* input rows, fleet, layouts and network hashes.
"""
import argparse
from collections import defaultdict
import csv
import hashlib
import json
from pathlib import Path


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def freeze(schedule_path, layouts_path, network_path):
    with schedule_path.open(encoding="utf-8-sig", newline="") as stream:
        flights = list(csv.DictReader(stream))
    layouts = json.loads(layouts_path.read_text(encoding="utf-8"))["vertiports"]
    by_port = {record["id"]: record["layout"] for record in layouts}
    demand = defaultdict(int)
    fleet = {}
    for row in flights:
        origin, destination = row["origin_vertiport_id"], row["destination_vertiport_id"]
        demand[(int(row["demand_hour"]), origin, destination)] += int(row["passenger_count"])
        fleet.setdefault(row["aircraft_id"], {
            "aircraft_id": row["aircraft_id"], "vertiport": origin,
            "stand": row["departure_stand_id"], "seats": int(row["seat_capacity"])})
    rows = [{"hour": hour, "from": origin, "to": destination, "passengers": count}
            for (hour, origin, destination), count in sorted(demand.items())]
    return {
        "schema_version": 1, "demand_basis": "scheduled_carried_passengers_lower_bound",
        "limitation": "Original unserved demand and generator seed were not persisted; this is a fixed replay input, not a reconstruction of the original request.",
        "source": {"schedule_sha256": digest(schedule_path),
                   "layouts_sha256": digest(layouts_path),
                   "network_sha256": digest(network_path),
                   "original_flights": len(flights)},
        "demand": rows, "fleet": [fleet[key] for key in sorted(fleet)],
        "stands": {port: [gate["id"] for gate in layout.get("gates", ())]
                   for port, layout in sorted(by_port.items()) if port in {
                       row["from"] for row in rows} | {row["to"] for row in rows}},
        "fatos": {port: layout.get("fatos", ()) for port, layout in sorted(by_port.items())
                  if port in {row["from"] for row in rows} | {row["to"] for row in rows}},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--schedule", type=Path, required=True)
    parser.add_argument("--layouts", type=Path, required=True)
    parser.add_argument("--network", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = freeze(args.schedule, args.layouts, args.network)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "flights": result["source"]["original_flights"],
                      "aircraft": len(result["fleet"]), "demand_passengers": sum(
                          row["passengers"] for row in result["demand"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
