"""Measure the KP-2 stopping distances the VehicleTwin flight test brakes by (solutions/aam/aircraft_analysis/vehicle_twin/stopping.py).

Each aircraft flies the test route at its calibration cruise speed in each return method, told
to brake as soon as it is on the final with the zero-velocity command alone, so the whole reconversion is its own.
Since the route follows the Han river (2026-12-03) the final is entered at the approach speed
(flight_profile.approach_speed), the speed every flight now brakes from; the tables run from there. The
distance and time to the stop from every speed on the way down make the table.

    python tools/calibrate_vehicle_twin_braking.py            # all, four flights at once
    python tools/calibrate_vehicle_twin_braking.py --model kp2c_v21 --mode path

Run it with the dashboard's Python after changing the aircraft, its controller or a return method.
Use `--powertrain kfds` with the local drive and `--powertrain vdt_dynamic` with the VDT plant.
Both have separate model@powertrain tables. The default drive keeps the original bare model key.
"""

import argparse
from concurrent.futures import ProcessPoolExecutor
from datetime import date
import json
from math import hypot
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# How far before the pad each aircraft starts braking: well beyond the longest stop measured.
BRAKE_FROM_M = {"kp2a_v04": 5000.0, "kp2c_v21": 1000.0}
SPEED_STEP = 2
# The cruise flown before the final: the fastest offered, but the small aircraft's own (at 1.2 x its battery ends
# the flight in the hover); either enters the final at its approach speed.
CALIBRATION_SPEED = {"kp2a_v04": max, "kp2c_v21": lambda speeds: speeds[1]}


def fly(model_id, mode, powertrain="python"):
    from communication.python.vdt_kfds import available
    from data.simulation.storage_layout import operator_workspace
    from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import check_plan, cruise_speeds
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import make_flight, twin_catalog
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind

    catalog = twin_catalog(ROOT, operator_workspace(ROOT))
    model = next(m for m in catalog["models"] if m["id"] == model_id)
    plan = check_plan(PROFILES[model_id], TRANSITION_MODES,
                      dict(return_method=mode, cruise_speed_mps=CALIBRATION_SPEED[model_id](cruise_speeds(PROFILES[model_id])),
                           cruise_altitude_m=100, arrival_altitude_m=50))
    flight = make_flight(catalog["site"], model, PACKAGE, wind=check_wind(), plan=plan, powertrain=powertrain,
                         kfds_available=powertrain == "kfds" and available())
    flight.brake_from_m = BRAKE_FROM_M[model_id]
    # The braking is measured on its own: no building heights (they cost the small aircraft its hover power).
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import DESCENT_SLOPE
    from solutions.aam.aircraft_analysis.vehicle_twin.route_obstacles import ObstacleField, RouteHeights
    flight.field = ObstacleField([])
    flight.heights = RouteHeights(flight.field, flight.scenario["ground_track"], DESCENT_SLOPE)
    flight.start_height = float(plan["transition_altitude_m"])
    rows = []
    try:
        flight.step(0.04)
        flight.action("takeoff")
        s = flight.snapshot()
        while s["time_s"] < 3000:
            s = flight.step(0.04)
            stage = s["mission"]["test_phase"]
            if stage == "recover":
                rows.append((s["time_s"], s["north_m"], s["east_m"], hypot(s["north_mps"], s["east_mps"])))
            if stage in ("pad_approach", "complete", "failed"):
                break
    finally:
        flight.close()
    if stage != "pad_approach" or len(rows) < 10:
        raise RuntimeError(f"{model_id} {mode}: the reconversion did not finish ({stage})")
    travelled = [0.0]
    for a, b in zip(rows, rows[1:]):
        travelled.append(travelled[-1] + hypot(b[1] - a[1], b[2] - a[2]))
    entry, end_t, total = rows[0][3], rows[-1][0], travelled[-1]
    table = [[0, 0.0, 0.0]]
    for speed in range(SPEED_STEP, int(entry) + 1, SPEED_STEP):
        k = next(i for i, row in enumerate(rows) if row[3] <= speed)
        table.append([speed, round(total - travelled[k], 1), round(end_t - rows[k][0], 2)])
    # The entry itself, with the time the nacelles take to stand up in it.
    if entry > table[-1][0] + 0.05:
        table.append([round(entry, 2), round(total, 1), round(end_t - rows[0][0], 2)])
    # A speed that is reached later than a faster one (a gust, a climb) must not stop in less.
    for k in range(1, len(table)):
        table[k][1] = max(table[k][1], table[k - 1][1] + 0.1)
        table[k][2] = max(table[k][2], table[k - 1][2])
    return model_id, mode, powertrain, dict(entry_mps=round(entry, 2), stop_m=round(total, 1), rows=table)


def extend_above(rows, earlier):
    """A table measured from the approach speed, carried above it by the increments of an earlier table measured from
    a faster entry (a flight that reaches the final faster than its approach speed still finds its distance)."""
    top = rows[-1]
    above = [row for row in earlier if row[0] > top[0] + 0.5]
    if not above:
        return rows
    base = next((row for row in earlier if row[0] >= top[0]), None)
    if base is None:
        return rows
    # The earlier table at the new top speed, by interpolation between its rows either side.
    lower = max((row for row in earlier if row[0] <= top[0]), key=lambda row: row[0], default=base)
    share = 0.0 if base[0] == lower[0] else (top[0] - lower[0]) / (base[0] - lower[0])
    at_top = [lower[k] + share * (base[k] - lower[k]) for k in (1, 2)]
    return rows + [[row[0], round(top[1] + row[1] - at_top[0], 1), round(top[2] + row[2] - at_top[1], 2), ] for row in above]


def main():
    from models.vdt_kp2 import PROFILES, TRANSITION_MODES
    from solutions.aam.flight_simulation.mission.vdt_flight import POWERTRAINS
    from solutions.aam.aircraft_analysis.vehicle_twin.stopping import STOPPING_FILE, table_key

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--model", choices=sorted(PROFILES))
    parser.add_argument("--mode", choices=sorted(TRANSITION_MODES))
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--powertrain", default="python", choices=POWERTRAINS, help="동역학 실행기")
    args = parser.parse_args()
    jobs = [(m, mode) for m in PROFILES for mode in TRANSITION_MODES
            if (args.model in (None, m)) and (args.mode in (None, mode))]
    try:
        document = json.loads(STOPPING_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        document = {}
    models = document.get("models", {})
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        for model_id, mode, powertrain, entry in pool.map(fly, *zip(*jobs), [args.powertrain] * len(jobs)):
            key = table_key(model_id, powertrain)
            earlier = (models.get(key, {}).get(mode) or models.get(model_id, {}).get(mode) or {}).get("rows", [])
            entry["rows"] = extend_above(entry["rows"], earlier)
            models.setdefault(key, {})[mode] = entry
            print(f"{key} {mode:10s} from {entry['entry_mps']:5.1f} m/s: {entry['stop_m']:7.1f} m, "
                  f"{entry['rows'][-1][2]:5.1f} s")
    document = dict(
        note="Calm-air return to zero commanded velocity. Rows give speed (m/s), distance (m) and time (s). "
             "Measured through entry_mps. Higher speeds use earlier increments above the measured entry.",
        measured=date.today().isoformat(), tool="tools/calibrate_vehicle_twin_braking.py",
        models={m: dict(sorted(v.items())) for m, v in sorted(models.items())})
    STOPPING_FILE.parent.mkdir(parents=True, exist_ok=True)
    STOPPING_FILE.write_text(json.dumps(document, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print("->", STOPPING_FILE)


if __name__ == "__main__":
    main()
