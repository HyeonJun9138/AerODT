"""Answer a rendered flight with a detector as the flight server would, and compare each answer with its lens.

The flight is a trace from flight_exposures.py and its six lenses per exposure from wide_traffic_capture.py
--exposures. The answers go to a camera.jsonl that traffic_eval.mjs replays through the map's tracking and drawing
code; the comparison with the instances each lens showed is written beside it.
"""
import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

LABELS = (1, 2, 3, 11, 12, 13, 4, 9, 10, 15)
FAMILIES = ((1, 9, 10, 15), (2, 11, 12), (3, 13), (4,))
FAMILY = {label: family for family in FAMILIES for label in family}
BANDS_M = (10, 20, 30, 45, 64)
ROOT = Path(__file__).resolve().parents[3]


def overlap(a, b):
    width = min(a[2], b[2]) - max(a[0], b[0])
    height = min(a[3], b[3]) - max(a[1], b[1])
    if width <= 0 or height <= 0:
        return 0.
    return width * height / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - width * height)


def band(distance):
    low = 0
    for high in BANDS_M:
        if distance < high:
            return f"{low}-{high}"
        low = high
    return f"{low}+"


def compare(targets, rows, thresholds, side, tally):
    """One lens: pair instances with answers by overlap, the same class first."""
    wanted, unwanted = [], []
    for target in targets:
        if target["label"] not in LABELS:
            continue
        left, top, right, bottom = target["box"]
        limit = 106 if target["label"] == 4 else 64
        fit = (target.get("projection_valid", True) and target["range"] <= limit and target["pixels"] >= 6
               and min(right - left, bottom - top) * side >= 1.6)
        (wanted if fit else unwanted).append(target)
    strong = [(len(row) > 14 and bool(row[14])) or row[2] >= thresholds[row[1]] for row in rows]
    pairs = sorted(((overlap(target["box"], row[3:7]) + (.92 if row[1] == target["label"] and strong[j] else 0)
                     + (.35 if row[1] == target["label"] else 0), i, j)
                    for i, target in enumerate(wanted) for j, row in enumerate(rows)
                    if overlap(target["box"], row[3:7]) >= .30), reverse=True)
    answer, taken = {}, set()
    for _, i, j in pairs:
        if i not in answer and j not in taken:
            answer[i] = j
            taken.add(j)
    for i, target in enumerate(wanted):
        kind = "parked" if target.get("parked") else str(target["label"])
        cell = tally["truth"][(kind, band(target["range"]))]
        cell["count"] += 1
        if i not in answer:
            continue
        row = rows[answer[i]]
        if row[1] != target["label"]:
            cell["other_class"] += 1
            tally["confusion"][(target["label"], row[1])] += 1
            continue
        cell["weak" if not strong[answer[i]] else "strong"] += 1
        tally["scores"][kind].append(row[2])
        if strong[answer[i]] and row[9] > 0:
            tally["range"][kind].append((target["range"], row[9] - target["range"]))
        if strong[answer[i]] and target["label"] in (2, 11, 12):
            lens_bearing = (0, 0, -math.pi / 2, math.pi / 2, 0, math.pi)[row[0]]
            true = target["heading"] - lens_bearing
            if math.hypot(row[10], row[11]) > .52:
                tally["nose"][kind].append(abs(math.degrees(math.remainder(math.atan2(row[10], row[11]) - true, math.tau))))
            if len(row) > 13 and math.hypot(row[12], row[13]) > .32:
                tally["axis"][kind].append(abs(math.degrees(math.remainder(.5 * math.atan2(row[12], row[13]) - true, math.pi))))
    for j, row in enumerate(rows):
        if j in taken or row[1] not in LABELS:
            continue
        centre = ((row[3] + row[5]) / 2, (row[4] + row[6]) / 2)
        # An answer on an instance too far or too small to be asked for is neither right nor wrong.
        if any(target["label"] in FAMILY[row[1]] and (overlap(target["box"], row[3:7]) >= .2 or
               target["box"][0] <= centre[0] <= target["box"][2] and target["box"][1] <= centre[1] <= target["box"][3])
               for target in unwanted):
            continue
        # A second answer on a body that already has one is a duplicate, not a phantom.
        double = any(target["label"] in FAMILY[row[1]] and overlap(target["box"], row[3:7]) >= .30 for target in wanted)
        tally["extra"][(row[1], "strong" if strong[j] else "weak", "double" if double else "phantom")] += 1
    for j, row in enumerate(rows):
        if row[1] in LABELS:
            tally["answers"][(row[1], "strong" if strong[j] else "weak")] += 1


def report(tally):
    truth = {}
    for (kind, distance), counted in sorted(tally["truth"].items()):
        cell = {name: counted[name] for name in ("count", "strong", "weak", "other_class")}
        truth.setdefault(kind, {})[distance] = dict(cell, strong_share=round(cell["strong"] / cell["count"], 3),
                                                    answered_share=round((cell["strong"] + cell["weak"]) / cell["count"], 3),
                                                    other_class_share=round(cell["other_class"] / cell["count"], 3))
    totals = {}
    for kind, bands in truth.items():
        count = sum(cell["count"] for cell in bands.values())
        totals[kind] = dict(count=count, strong_share=round(sum(cell["strong"] for cell in bands.values()) / count, 3),
                            answered_share=round(sum(cell["strong"] + cell["weak"] for cell in bands.values()) / count, 3),
                            other_class_share=round(sum(cell["other_class"] for cell in bands.values()) / count, 3))
    answers = {}
    for label in LABELS:
        for level in ("strong", "weak"):
            given = tally["answers"][(label, level)]
            if given:
                phantom, double = tally["extra"][(label, level, "phantom")], tally["extra"][(label, level, "double")]
                answers.setdefault(str(label), {})[level] = dict(given=given, phantom=phantom, double=double,
                                                                 phantom_share=round(phantom / given, 3))
    spread = lambda values: dict(count=len(values), median=round(float(np.median(values)), 2),
                                 p90=round(float(np.percentile(values, 90)), 2)) if values else None
    ranges = {}
    for kind, pairs in tally["range"].items():
        errors = np.asarray(pairs)
        ranges[kind] = dict(count=len(errors), median_abs_m=round(float(np.median(np.abs(errors[:, 1]))), 2),
                            p90_abs_m=round(float(np.percentile(np.abs(errors[:, 1]), 90)), 2),
                            bias_m=round(float(np.median(errors[:, 1])), 2),
                            median_share=round(float(np.median(np.abs(errors[:, 1]) / errors[:, 0])), 3))
    return dict(by_range_m=truth, totals=totals, answers=answers, range_error=ranges,
                nose_error_deg={kind: dict(spread(values), reversed_share=round(float(np.mean(np.asarray(values) > 90)), 3))
                                for kind, values in tally["nose"].items()},
                axis_error_deg={kind: spread(values) for kind, values in tally["axis"].items()},
                score_quartiles={kind: [round(float(q), 3) for q in np.percentile(values, (25, 50, 75))]
                                 for kind, values in tally["scores"].items()},
                confusion=[dict(true=a, answered=b, count=n) for (a, b), n in sorted(tally["confusion"].items())])


def answer_flight(trace, tiles, model, out, parking=None, observer=None, limit=None, high_vehicles=False):
    from user_application.apps.web_dashboard.domains.wide_camera_process import _load_optical_runtime
    _load_optical_runtime()
    from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector

    # With high_vehicles the flight is answered by the model's high-altitude graph, as the server does from its
    # registered `minimum_height_m` up.
    detector = WideTrafficDetector(model, parking_observer_path=observer, high_vehicles=high_vehicles)
    config = detector.report
    thresholds = dict(zip(config["labels"], config["thresholds"]))
    side = config["side"]
    site = json.loads((ROOT / "data/simulation/drone/konkuk_observation_courses.json").read_bytes())
    launch = site["courses"]["campus_lakeside"]["camera_track_ne_m"][0]
    parked = json.loads(parking.read_bytes()) if parking else []
    empty = lambda: dict(truth=defaultdict(Counter), confusion=Counter(), scores=defaultdict(list), range=defaultdict(list),
                         nose=defaultdict(list), axis=defaultdict(list), extra=Counter(), answers=Counter())
    # The same comparison again for the exposures taken where no training photo was: the held-out road sections.
    from .flight_exposures import lakeside_course, road_chain, split_of
    chain = road_chain(lakeside_course()[1])
    tally, unseen, unseen_exposures = empty(), empty(), 0
    out.mkdir(parents=True, exist_ok=True)
    rows = [json.loads(line) for line in trace.open(encoding="utf8")]
    if limit:
        rows = rows[:limit]
    previous = None
    with (out / "camera.jsonl").open("w", encoding="utf8") as stream:
        for count, row in enumerate(rows, 1):
            state = row["exposure"]
            stems = [tiles / f"flight_{row['frame']:06}_{lens}" for lens in range(6)]
            if not all(stem.with_suffix(".json").is_file() for stem in stems):
                raise FileNotFoundError(f"Exposure {row['frame']} is not rendered")
            pixels = np.stack([np.asarray(Image.open(stem.with_suffix(".jpg")).convert("RGB")) for stem in stems])
            detections = detector.detect(pixels.tobytes(), rgb_tiles=True)["rows"]
            held_out = split_of(chain(state["north_m"], state["east_m"])) in ("val", "test")
            unseen_exposures += held_out
            for lens, stem in enumerate(stems):
                targets, answers = json.loads(stem.with_suffix(".json").read_bytes())["targets"], [d for d in detections if d[0] == lens]
                compare(targets, answers, thresholds, side, tally)
                if held_out:
                    compare(targets, answers, thresholds, side, unseen)
            north, east, climb = row["motion"]
            turn = 0. if previous is None else math.radians(
                ((state["heading_deg"] - previous[1] + 540) % 360 - 180) / max(1e-3, row["t"] - previous[0]))
            previous = (row["t"], state["heading_deg"])
            pose = dict(version=2, model_id="camera", scene="urban_day", time_s=row["t"], roll_deg=state["roll_deg"],
                        pitch_deg=state["pitch_deg"], heading_deg=state["heading_deg"], north_m=state["north_m"],
                        east_m=state["east_m"], height_m=state["altitude_m"], navigation_source="simulation",
                        forecast_motion=dict(time=row["t"], north=north, east=east, up=climb, speed=math.hypot(north, east),
                                             course=math.atan2(east, north), turn=turn))
            objects = [[a["id"], a["kind"], a["east_m"], -a["north_m"], a["height_m"], a["heading_deg"]]
                       for a in state["urban_actors"]
                       if math.hypot(a["north_m"] - state["north_m"], a["east_m"] - state["east_m"]) < 58]
            objects += [["bay:" + str(p["key"]), "parked", p["east"], -p["north"], 0, math.degrees(p["heading"])]
                        for p in parked if math.hypot(p["north"] - state["north_m"], p["east"] - state["east_m"]) < 58]
            stream.write(json.dumps(dict(
                pose=pose, anchor=launch, detections=detections, t=row["t"], frame=row["frame"], p=row["p"],
                phase=row["phase"], h=state["altitude_m"], lap=row["lap"], objects=objects,
                own=[state["east_m"], -state["north_m"]], truth_s=row["t"],
                truthPose=dict(east_m=state["east_m"], north_m=state["north_m"], height_m=state["altitude_m"],
                               heading_deg=state["heading_deg"], pitch_deg=state["pitch_deg"], roll_deg=state["roll_deg"])),
                separators=(",", ":")) + "\n")
            if count % 200 == 0:
                print(count, len(rows), flush=True)
    result = dict(model=str(model), model_sha256=config["sha256"], exposures=len(rows), lenses=6 * len(rows),
                  runtime=type(detector.engine).__name__, auxiliary_parking_observer=bool(detector.parking_observer_path),
                  **report(tally), held_out_sections=dict(exposures=unseen_exposures, **report(unseen)))
    (out / "detections.json").write_text(json.dumps(result, indent=1) + "\n", encoding="utf8")
    for kind, total in result["totals"].items():
        print(kind, total, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=Path)
    parser.add_argument("tiles", type=Path)
    parser.add_argument("model", type=Path, help="A model folder holding wide_traffic.json and its graphs.")
    parser.add_argument("output", type=Path)
    parser.add_argument("--parking", type=Path, help="The surveyed parked cars written by wide_traffic_capture.py --parking-points.")
    parser.add_argument("--observer", type=Path, help="The auxiliary car detector the flight server alternates between lenses.")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--high-vehicles", action="store_true", help="Answer with the model's high-altitude graph.")
    args = parser.parse_args()
    answer_flight(args.trace, args.tiles, args.model, args.output, args.parking, args.observer, args.limit, args.high_vehicles)
