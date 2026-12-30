"""Publish one recorded AAM service day, without exposing a scenario directory."""

import argparse
import csv
import gzip
import hashlib
import json
import math
import sys
from collections import Counter
from itertools import zip_longest
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from data.simulation.storage_layout import operator_workspace
from models.uam_energy import energy_profile

DAY = 86400
SLICE = 300
TRAIL = 45
PHASES = ("gate_out", "takeoff", "climb", "cruise", "hold", "descent", "landing", "gate_in")
NATIVE_ENGINE = "native-fastphysics-simpleflight"


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def clock(value, start):
    if not value:
        return None
    h, m, s = map(int, value.split(":"))
    seconds = h * 3600 + m * 60 + s
    return seconds + DAY if seconds < start else seconds


def timetable(source, start):
    with source.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            # The ledger includes the minimum at engine resolution, even
            # when a short dip falls between two published track samples.
            if "battery_min_pct" in row or "energy_deficit_kwh" in row:
                try:
                    minimum = float(row.get("battery_min_pct"))
                    deficit = float(row.get("energy_deficit_kwh"))
                except (TypeError, ValueError) as exc:
                    raise ValueError(f"Invalid battery ledger for {row['flight_plan_id']}") from exc
                checked_soc(minimum, row["flight_plan_id"])
                if deficit != 0:
                    raise ValueError(f"Unmet battery demand for {row['flight_plan_id']}")
            yield dict(id=row["flight_plan_id"], aircraft=row["aircraft_id"], seats=int(row["seats"]),
                       origin=row["origin"], destination=row["destination"],
                       scheduled=clock(row["planned_off_block"], start),
                       planned_landing=clock(row.get("planned_touchdown"), start),
                       departure=clock(row["actual_off_block"], start),
                       arrival=clock(row["actual_touchdown"], start),
                       delay=float(row["touchdown_delay_s"]) if row["touchdown_delay_s"] else None)


def tail(rows, boundary):
    cutoff = (boundary - TRAIL) * 10
    return {key: [p for p in points if p[0] >= cutoff]
            for key, points in rows.items() if points[-1][0] >= cutoff}


def checked_soc(value, identifier):
    # Both the 0.1% track encoding and the whole-percent panel must show a
    # positive observation. Never raise the recorded SOC to a display floor.
    if type(value) not in (int, float) or not .5 <= value <= 100:
        raise ValueError(f"Invalid or depleted battery for {identifier}: {value}")
    return value


def slices(source, start, ids, coverage=None, *, duration=DAY):
    # Retain the previous 45 seconds and the following sample across tile seams.
    index, last, rows, count = 0, None, {}, 0
    missing = set(ids)
    if coverage and (coverage["start"] != start or coverage["end"] < start + DAY):
        raise ValueError("Expected coverage of the full service day")
    with source.open("rb") as file:
        for line in file:
            count += 1
            item = json.loads(line)
            t = item["t"]
            if t < start or (last is None and not coverage and t - start > 3) or (last is not None and t < last):
                raise ValueError("Expected a time-ordered record from the start of service")
            if coverage and t > coverage["end"]:
                raise ValueError("Sample outside recorded coverage")
            last = t
            while t >= start + (index + 1) * SLICE + 3:
                yield rows
                index += 1
                if index == duration // SLICE:
                    raise ValueError("Sample outside playback range")
                rows = tail(rows, start + index * SLICE)
            key = ids[item["flight_id"]]
            phase = PHASES.index(item["phase"])
            soc = checked_soc(item.get("battery_pct"), item["flight_id"])
            if phase not in (0, 7):
                missing.discard(item["flight_id"])
            point = [round(t * 10), round(item["lon"] * 1e7), round(item["lat"] * 1e7),
                     round(item["alt"] * 10), round(item["hdg"] * 10), round(item["spd"] * 10),
                     round(soc * 10), phase]
            if pose := item.get("replay_pose"):
                # Keep private aircraft state out of this public projection.
                public = {k: pose[k] for k in ("pitch_deg", "roll_deg", "tilt_deg", "rotor_radps") if k in pose}
                if "skid_carrier" in pose:
                    unit = pose["skid_carrier"]
                    public["skid_carrier"] = None if not unit else {k: unit[k] for k in (
                        "equipment", "phase", "north_m", "east_m", "heading_deg", "reverse", "lift_m", "grip", "travel_m")}
                if public:
                    point.append(public)
            rows.setdefault(key, []).append(point)
    if coverage:
        if count != coverage["rows"] or not count:
            raise ValueError("Incomplete regional record")
        if missing:
            raise ValueError(f"Missing airborne battery samples for {sorted(missing)[:5]}")
        # Only a completed offline run can certify that a quiet night is empty.
        while index < duration // SLICE - 1:
            yield rows
            index += 1
            rows = tail(rows, start + index * SLICE)
    elif last is None or last < start + DAY - 2 or index != DAY // SLICE - 1:
        raise ValueError("The flight record does not cover a full service day")
    yield rows


def validate_rotations(flights, start, *, end=None):
    """Reject the entire publication on a missing movement, never trim a tail."""
    missing = []
    by_aircraft = {}
    for flight in flights:
        by_aircraft.setdefault(flight["aircraft"], []).append(flight)
        out, landed, parked = flight["departure"], flight["arrival"], flight.get("in_block")
        if (None in (out, landed, parked) or not start <= out <= landed <= parked
                or (parked >= start + DAY if end is None else parked > end)
                or not flight.get("stand")):
            missing.append(flight["id"])
    if missing:
        raise ValueError(f"{len(missing)} incomplete flights without departure, landing and parking: {missing[:5]}")
    occupied = set()
    for rotations in by_aircraft.values():
        rotations.sort(key=lambda f: f["departure"])
        for previous, following in zip(rotations, rotations[1:]):
            if (previous["in_block"] > following["departure"]
                    or previous["destination"] != following["origin"]
                    or previous["stand"] != following.get("departure_stand", previous["stand"])):
                raise ValueError(f"Discontinuous rotation at {following['id']}")
            previous["released_at"] = following.get("stand_cleared", following["departure"])
        last = rotations[-1]
        stand = last["destination"], last["stand"]
        if stand in occupied:
            raise ValueError(f"Multiple aircraft on final stand {stand}")
        occupied.add(stand)


def validate_native(source, summary, coverage, ids):
    """A recorded position or a landing alone does not prove native flight."""
    result = summary.get('result', {})
    evidence = source / 'native_flights.json'
    if (result.get('flight_engine') != NATIVE_ENGINE or not coverage
            or coverage.get('flight_engine') != NATIVE_ENGINE or not evidence.is_file()):
        raise ValueError('FastPhysics and SimpleFlight evidence required for the entire fleet')
    observed = json.loads(evidence.read_text(encoding='utf8'))
    if (not isinstance(observed, list) or len(observed) != len(ids) or set(observed) != set(ids)
            or coverage.get('native_flights') != len(ids)):
        raise ValueError('Missing native telemetry for scheduled flights')
    if (result.get('flights_completed') != len(ids) or result.get('parked') != summary['schedule']['aircraft']
            or any(result.get(key) != 0 for key in ('active', 'holding', 'airborne', 'cancelled', 'pilot_failures'))):
        raise ValueError('The native fleet did not finish on its stands')


def read_dispatch(source, schedule, flights):
    path = source / "dispatch.json"
    if not path.is_file():
        raise ValueError("Missing battery dispatch plan. Record a new surveyed operating day.")
    plan = json.loads(path.read_text(encoding="utf8"))
    legs = plan["legs"]
    if plan["schedule_id"] != schedule["schedule_id"] or set(legs) != {f["id"] for f in flights}:
        raise ValueError("Recorded battery dispatch plan does not match the schedule")
    for flight in flights:
        leg = legs[flight["id"]]
        required = leg["required_departure_soc_pct"]
        if (type(required) not in (int, float) or not 0 < required <= 100
                or leg["aircraft_id"] != flight["aircraft"] or leg["off_block_s"] != flight["scheduled"]
                or any(leg[key] != flight[key] for key in ("origin", "destination", "seats"))):
            raise ValueError(f"Invalid battery dispatch for {flight['id']}")
        flight["asset"] = leg["asset_id"]
        if "passengers" in leg:
            if type(leg["passengers"]) is not int or not 0 <= leg["passengers"] <= flight["seats"]:
                raise ValueError(f"Invalid passenger count for {flight['id']}")
            flight["passengers"] = leg["passengers"]
    return legs


def observe_energy(flight, event, required, model, departed, parked):
    identifier, kind = flight["id"], event["kind"]
    energy = event.get("energy") or {}
    soc = checked_soc(energy.get("soc_pct"), identifier)
    if (kind == "battery_depleted" or energy.get("model_id") != model
            or energy.get("flight_deficit_kwh") != 0):
        raise ValueError(f"Outdated or depleted battery record for {identifier}")
    if kind == "battery_flight_start":
        # The engine compares unrounded SOC. Its event log stores three decimals.
        if identifier in departed or soc + .000501 < required:
            raise ValueError(f"Insufficient or repeated departure battery record for {identifier}")
        departed.add(identifier)
    elif kind == "battery_flight_end":
        if identifier not in departed or identifier in parked:
            raise ValueError(f"Unexpected arrival battery record for {identifier}")
        parked.add(identifier)
    if identifier in parked and event.get("phase") == "parked":
        samples = flight.setdefault("stand_energy", [])
        sample = [event["time_s"], soc, energy["charge_state"]]
        if samples and samples[-1][0] > sample[0]:
            raise ValueError(f"Unordered stand battery record for {identifier}")
        if not samples or samples[-1][1:] != sample[1:]:
            samples.append(sample)


def validate_fleet(source, schedule, flights, end):
    """Count flown tails separately from standbys that never left their gates."""
    counts = Counter(f["aircraft"] for f in flights)
    size = schedule["aircraft"]
    breakdown = schedule.get("by_aircraft_model", [])
    used = sum(model["used_aircraft"] for model in breakdown) if breakdown else size
    if len(flights) != schedule["flights"] or len(counts) != used or used > size:
        raise ValueError("Recorded rotations do not match the scheduled fleet")
    if used == size:
        return used
    snapshot = source / "status.json"
    if not snapshot.is_file():
        raise ValueError("Missing final standby positions")
    final = json.loads(snapshot.read_text(encoding="utf8"))
    fleet = {row["aircraft"]: row for row in final["aircraft"]}
    if (final["summary"]["time_s"] != end or len(fleet) != size or len(final["aircraft"]) != size
            or not counts.keys() <= fleet.keys()):
        raise ValueError("Incomplete final standby roster")
    positions = set()
    for tail, row in fleet.items():
        stand = row["port"], row["stand"]
        if (row["phase"] != "parked" or row["done"] != counts[tail] or not all(stand)
                or stand in positions or row.get("cancelled") or row.get("failed")):
            raise ValueError(f"Invalid final standby or flight position for {tail}")
        positions.add(stand)
    for f in flights:
        row = fleet[f["aircraft"]]
        if "released_at" not in f and (row["port"], row["stand"]) != (f["destination"], f["stand"]):
            raise ValueError(f"Final standby roster disagrees with arrival for {f['id']}")
    return used


def regional_day(source, region, start=None, offset=0):
    summary = json.loads((source / "summary.json").read_text(encoding="utf-8"))
    schedule = summary["schedule"]
    recorded_start = int(schedule["window"]["start_s"])
    if start is not None and start != recorded_start:
        raise ValueError("Regional service days must start at the same time")
    start = recorded_start
    flights = list(timetable(source / "flights.csv", start))
    ids = {f["id"]: i for i, f in enumerate(flights)}
    if not flights or len(ids) != len(flights):
        raise ValueError("Expected unique flight IDs within each region")
    coverage_file = source / "coverage.json"
    coverage = json.loads(coverage_file.read_text(encoding="utf8")) if coverage_file.exists() else None
    if coverage and coverage["region"] != region:
        raise ValueError("Wrong region in coverage")
    end = coverage["end"] if coverage else start + DAY
    legs = read_dispatch(source, schedule, flights)
    model = energy_profile()["model_id"]
    departed, parked = set(), set()
    events = source / "events.jsonl"
    if events.is_file():
        with events.open("rb") as file:
            phases = {"off_block": "departure", "stand_cleared": "stand_cleared",
                      "takeoff": "takeoff", "touchdown": "arrival", "in_block": "in_block"}
            for line in file:
                event = json.loads(line)
                identifier = event.get("flight_id")
                if identifier in ids and ("energy" in event or event.get("kind") == "battery_depleted"):
                    observe_energy(flights[ids[identifier]], event, legs[identifier]["required_departure_soc_pct"],
                                   model, departed, parked)
                if (event.get("kind") in ("carrier_dispatch", "carrier_parked", "carrier_returned")
                        and event.get("flight_id") in ids):
                    flight = flights[ids[event["flight_id"]]]
                    side = "gate_out" if event.get("vertiport") == flight["origin"] else "gate_in"
                    if event["kind"] == "carrier_dispatch":
                        flight.setdefault("transfers", {})[side] = dict(equipment=event["equipment"], start=event["time_s"])
                    else:
                        for transfer in flight.get("transfers", {}).values():
                            if transfer["equipment"] == event["equipment"] and "end" not in transfer:
                                transfer["end"] = event["time_s"]
                    continue
                if event.get("kind") not in phases or event.get("flight_id") not in ids:
                    continue
                flight = flights[ids[event["flight_id"]]]
                if not start <= event["time_s"] <= end:
                    raise ValueError(f"Movement outside recorded coverage for {flight['id']}")
                flight[phases[event["kind"]]] = event["time_s"]
                if event["kind"] == "off_block" and "boarding_s" in event:
                    if not start <= event["gather_s"] <= event["boarding_s"] <= event["time_s"]:
                        raise ValueError(f"Invalid boarding timestamps for {identifier}")
                    flight.update(gather_s=event["gather_s"], boarding_s=event["boarding_s"])
                if event["kind"] == "in_block":
                    flight["stand"] = event.get("stand")
                if event["kind"] == "stand_cleared":
                    flight["departure_stand"] = event.get("stand")
                for pad in ("departure_fato", "arrival_fato"):
                    if event.get(pad):
                        flight[pad] = event[pad]
    validate_rotations(flights, start, end=end)
    validate_native(source, summary, coverage, ids)
    if missing := set(ids) - (departed & parked):
        raise ValueError(f"Missing departure or arrival battery record for {sorted(missing)[:5]}")
    for flight in flights:
        if not flight.get("stand_energy"):
            raise ValueError(f"Missing parked battery record for {flight['id']}")
    flown = validate_fleet(source, schedule, flights, end)
    keys = {f["id"]: i + offset for i, f in enumerate(flights)}
    models = {c["seats"]: c["asset_id"] for c in schedule["by_seat_class"]}
    for flight in flights:
        flight["region"] = region
        if flight["id"].startswith("FERRY-"):
            flight["ferry"] = True
        if region == "ulsan":
            for field in ("aircraft", "id"):
                flight[field] = "USN-" + flight[field]
    used = sorted({f[k] for f in flights for k in ("origin", "destination")})
    info = dict(plan=schedule["schedule_id"], aircraft=flown, standby_aircraft=schedule["aircraft"]-flown,
                ports=used, airborne=[],
                flight_engine=NATIVE_ENGINE, native_flights=len(ids), energy_model=model,
                last_in_block=max(f["in_block"] for f in flights))
    # The live clock still rolls over daily. A replay can inspect every
    # recorded late movement and the parked fleet after the last in-block.
    duration = SLICE * math.ceil(max(end-start, info['last_in_block']-start+60) / SLICE)
    if duration // SLICE > 1000:
        raise ValueError("Recording exceeds the range of the three-digit slice API")
    chunks = slices(source / "tracks.jsonl", start, keys, coverage, duration=duration)
    return start, flights, models, info, chunks


def register_ground(ports, flight, points):
    # The recorded datum may already include terrain (Ulsan), or may be
    # platform height alone (older Seoul runs). Never assume one city datum.
    for point in (points[0], points[-1]):
        if point[7] in (0, 7):
            port = ports[flight["origin"] if point[7] == 0 else flight["destination"]]
            port.setdefault("deck_m", point[3] / 10)
    first, last = points[0], points[-1]
    if first[7] == 0:
        flight.setdefault("first_pose", [first[1] / 1e7, first[2] / 1e7, first[4] / 10, first[6] / 10, first[0] / 10])
    if (last[7] == 7 and flight.get("stand") and
            0 <= flight["in_block"] * 10 - last[0] <= 20):
        flight["stand_pose"] = [last[1] / 1e7, last[2] / 1e7, last[4] / 10]


def publish(source, facilities, output, *, ulsan=None):
    start, flights, models, seoul, tracks = regional_day(source, "seoul")
    regions, streams = {"seoul": seoul}, [tracks]
    if ulsan is not None:
        _, other, assets, info, chunks = regional_day(ulsan, "ulsan", start, len(flights))
        if set(seoul["ports"]).intersection(info["ports"]):
            raise ValueError("Regional vertiport networks must be disjoint")
        for key in ("aircraft", "id"):
            if {f[key] for f in flights}.intersection(f[key] for f in other):
                raise ValueError(f"Duplicate {key} across regions")
        regions["ulsan"] = info
        streams.append(chunks)
        models = {**assets, **models}
        flights.extend(other)
    ports = {p["id"]: dict(name=p["name"], lon=p["longitude"], lat=p["latitude"])
             for p in json.loads(facilities.read_text(encoding="utf-8"))["vertiports"]}
    used = {k: ports[k] for info in regions.values() for k in info["ports"]}
    manifest = dict(schema_version=1, plan="+".join(r["plan"] for r in regions.values()), start=start,
                    step=SLICE, phases=PHASES, aircraft=sum(r["aircraft"] for r in regions.values()),
                    ports=used, models=models, flights=flights, airborne=[], regions=regions)
    manifest["flight_engine"] = NATIVE_ENGINE
    manifest["last_in_block"] = max(info["last_in_block"] for info in regions.values())
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as tmp:
        staging = Path(tmp) / "day"
        staging.mkdir()
        digest = hashlib.sha256()

        def write(name, value):
            blob = gzip.compress(encode(value), compresslevel=5, mtime=0)
            (staging / name).write_bytes(blob)
            digest.update(blob)

        # A completed region has no further movement. Do not wrap its
        # morning flights into the other region's recorded overtime.
        for index, parts in enumerate(zip_longest(*streams, fillvalue={})):
            rows = {key: points for part in parts for key, points in part.items()}
            # Snapshot at each whole minute, matching the player's phase and gap rules.
            counts = [0] * (SLICE // 60)
            base = (start + index * SLICE) * 10
            for info in regions.values():
                info["airborne"].extend(counts)
            for key, points in rows.items():
                flight = flights[key]
                register_ground(used, flight, points)
                regional = regions[flight["region"]]["airborne"]
                cursor = 0
                for i in range(len(counts)):
                    t = base + i * 600
                    while cursor + 1 < len(points) and points[cursor + 1][0] <= t:
                        cursor += 1
                    at, phase = points[cursor][0], points[cursor][7]
                    if 0 <= t - at <= 20 and phase not in (0, 7) and (
                            "in_block" not in flight or t < flight["in_block"] * 10):
                        counts[i] += 1
                        regional[index * len(counts) + i] += 1
            manifest["airborne"].extend(counts)
            write(f"{index}.json.gz", rows)
        for flight in flights:
            if "in_block" not in flight:
                continue
            limit = used[flight["destination"]].get("gates")
            if limit and flight["stand"] not in {f"G{i}" for i in range(1, limit+1)}:
                raise ValueError(f"Nonexistent stand for {flight['id']}")
            if "stand_pose" not in flight:
                raise ValueError(f"Missing recorded gate-in position for {flight['id']}")
        # Before its first flight an aircraft stands where that flight begins, later where the last one ended.
        begun = set()
        for flight in sorted(flights, key=lambda f: f["scheduled"]):
            if flight["aircraft"] in begun:
                flight.pop("first_pose", None)
            begun.add(flight["aircraft"])
        manifest["playback_seconds"] = len(manifest["airborne"]) * 60
        write("day.json.gz", manifest)
        revision = digest.hexdigest()[:20]
        if not (output / revision).exists():
            staging.rename(output / revision)
        pointer = Path(tmp) / "current"
        pointer.write_text(revision, encoding="ascii")
        pointer.replace(output / "current")
        return revision


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", type=Path)
    parser.add_argument("--ulsan", type=Path, help="Independent Ulsan record with the same service-day start")
    parser.add_argument("--facilities", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    if args.facilities is None or args.output is None:
        workspace = operator_workspace(ROOT)
        args.facilities = args.facilities or workspace / "simulation/vertiports.json"
        args.output = args.output or workspace / "aam_watch"
    print(publish(args.scenario, args.facilities, args.output, ulsan=args.ulsan))


if __name__ == "__main__":
    main()

