"""Flights over the whole campus for the visual position fix (영상 위치 보정 비행, 2026-12-13).

The first recordings (generative_view_capture.py) flew one line by the lake, and a matcher that learns only there
knows that line by heart: where it had learned nothing it was off by 20 m and more. These flights wander over the
campus the map covers, 12 to 52 m up, in day, overcast and dusk light, so that what is learned is matching and not
the line. One block in the east of the campus (UNSEEN: about 160 m square, the science building, the equipment lab,
the engineering annex and the roads between) is kept out of every learning flight with a margin round it, and the
`unseen` flights are flown only there: how the fix does where the drone has never been.

    python -m intelligence.training.drone_urban.visual_fix.record_flights <folder> [--url http://127.0.0.1:18874] [--only 0/2]
    python -m intelligence.training.drone_urban.visual_fix.record_flights <folder> --list      (the plan, nothing drawn)

Each run is <folder>/<name>: frames/<n>_down.jpg (the down lens, the lens atlas's top right square), meta.jsonl (one
line per exposure: frame, time and the pose from the launch point, as the first recordings) and run.json when it is
complete. Nobody is on the roads (the traffic of the first recordings lives on the lakeside course only). The picture
is the reality view's own flight scene (generative_view_page.js captureDownLens), from the scene server at the url.
"""
import argparse
import base64
import json
import math
from pathlib import Path
import time
from urllib.parse import urlsplit

import cv2
import numpy as np

from . import geo

REGION = dict(north=(-220., 330.), east=(-530., 250.))  # site metres every flight keeps inside
UNSEEN = dict(north=(-20., 140.), east=(60., 220.))  # the block no learning flight comes near
MARGIN = 60.  # metres round UNSEEN that learning flights keep out of: the matcher's reach and half a view
INTERVAL_S = dict(train=.4, test=.08, unseen=.08)  # between exposures; the test flights as the reality view's cameras
ROOF_CLEAR_M = 10.  # the least height above the highest roof round the aircraft before the flight climbs
CLIMB_BACK_MPS = 1.5  # how fast a flight eases back down to its planned height after climbing over a roof
PAGE_JS = Path(__file__).resolve().parents[1] / "generative_view_page.js"
THREE = geo.ROOT / "data/workspace/environment/visual_assets/node_modules/three"
PAGE = """<!doctype html><script type="importmap">{"imports":{"three":"/__generative_view/three/build/three.module.js",
"three/addons/":"/__generative_view/three/examples/jsm/"}}</script><script type="module" src="/__generative_view/page.js"></script>"""


def in_box(point, box, grow=0.):
    north, east = point
    return (box["north"][0] - grow <= north <= box["north"][1] + grow and
            box["east"][0] - grow <= east <= box["east"][1] + grow)


def allowed(split):
    """Where a flight of this split may be: learning and seen-area test flights anywhere in the region but near the
    unseen block, unseen flights inside the block (20 m in from its edge)."""
    if split == "unseen":
        return lambda p: in_box(p, UNSEEN, -20.)
    return lambda p: in_box(p, REGION, -15.) and not in_box(p, UNSEEN, MARGIN)


def lowest_height():
    """The lowest height to fly at: 10 m above any campus building within 25 m (konkuk_campus.json heights), 12 m
    elsewhere. A function of site (north, east) arrays."""
    cell, pad = 2., 80.
    (n0, n1), (e0, e1) = REGION["north"], REGION["east"]
    top, left = n1 + pad, e0 - pad
    rows, cols = int((n1 - n0 + 2 * pad) / cell), int((e1 - e0 + 2 * pad) / cell)
    roofs = np.zeros((rows, cols), np.float32)
    for building in geo.campus()["buildings"]:
        corners = np.array(building["footprint"], np.float64)
        pixels = np.stack([(corners[:, 1] - left) / cell, (top - corners[:, 0]) / cell], -1)
        mask = np.zeros((rows, cols), np.uint8)
        cv2.fillPoly(mask, [np.round(pixels).astype(np.int32)], 1)
        roofs = np.maximum(roofs, mask * float(building["height_m"]))
    reach = int(25 / cell)
    roofs = cv2.dilate(roofs, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * reach + 1, 2 * reach + 1)))
    floor = np.maximum(roofs + 10, 12)

    def at(north, east):
        r = np.clip((top - np.asarray(north)) / cell, 0, rows - 1).astype(int)
        c = np.clip((np.asarray(east) - left) / cell, 0, cols - 1).astype(int)
        return floor[r, c]
    return at


def waypoints(rng, inside, count, hop=(45., 170.)):
    """A chain of points the flight passes, each hop staying where `inside` allows all along it."""
    box = REGION
    for _ in range(1000):
        start = np.array([rng.uniform(*box["north"]), rng.uniform(*box["east"])])
        if inside(start):
            break
    points = [start]
    while len(points) < count:
        for _ in range(300):
            angle, length = rng.uniform(0, 2 * math.pi), rng.uniform(*hop)
            step = points[-1] + length * np.array([math.cos(angle), math.sin(angle)])
            along = np.linspace(0, 1, max(2, int(length / 4)))[:, None]
            if all(inside(p) for p in points[-1] + along * (step - points[-1])):
                points.append(step)
                break
        else:
            break
    return np.array(points)


def smooth_line(points, spacing=.5):
    """A centripetal Catmull-Rom curve through the points, as points every `spacing` metres or so."""
    ends = np.vstack([2 * points[0] - points[1], points, 2 * points[-1] - points[-2]])
    out = []
    for i in range(1, len(ends) - 2):
        p0, p1, p2, p3 = ends[i - 1:i + 3]
        t0 = 0.
        t1 = t0 + max(np.linalg.norm(p1 - p0) ** .5, 1e-3)
        t2 = t1 + max(np.linalg.norm(p2 - p1) ** .5, 1e-3)
        t3 = t2 + max(np.linalg.norm(p3 - p2) ** .5, 1e-3)
        n = max(2, int(np.linalg.norm(p2 - p1) / spacing))
        for t in np.linspace(t1, t2, n, endpoint=False):
            a1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1
            a2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2
            a3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3
            b1 = (t2 - t) / (t2 - t0) * a1 + (t - t0) / (t2 - t0) * a2
            b2 = (t3 - t) / (t3 - t1) * a2 + (t - t1) / (t3 - t1) * a3
            out.append((t2 - t) / (t2 - t1) * b1 + (t - t1) / (t2 - t1) * b2)
    out.append(points[-1])
    return np.array(out)


def waves(rng, size, periods, count=2):
    """A smooth random signal of time: a few slow sines."""
    parts = [(rng.uniform(.4, 1.) * size, rng.uniform(*periods), rng.uniform(0, 2 * math.pi)) for _ in range(count)]
    return lambda t: sum(a * np.sin(2 * math.pi * t / p + f) for a, p, f in parts) / count


def flight_poses(run, floor):
    """Every exposure's pose of a planned run (launch-point north and east, as the recorded flights)."""
    rng = np.random.default_rng(run["seed"])
    inside = allowed(run["split"])
    for _ in range(50):
        points = waypoints(rng, inside, 14)
        line = smooth_line(points)
        if len(points) >= 4 and all(inside(p) for p in line[::8]):
            break
    else:
        raise RuntimeError(f"No line could be laid for {run['name']}")
    chain = np.concatenate([[0.], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
    dt, seconds = run["interval_s"], run["seconds"]
    times = np.arange(0., seconds, .04)
    speed = np.clip(run["speed_mps"] + waves(rng, 2.5, (8, 20))(times), 2., 13.)
    travelled = np.concatenate([[0.], np.cumsum(speed[1:] * .04)])
    keep = travelled < chain[-1] - 1
    times, speed, travelled = times[keep], speed[keep], travelled[keep]
    north, east = np.interp(travelled, chain, line[:, 0]), np.interp(travelled, chain, line[:, 1])
    course = np.unwrap(np.arctan2(np.gradient(east), np.gradient(north)))
    # Heights: the run's band with a slow swell, lifted ahead of buildings and eased so it never jumps.
    wanted = run["altitude_m"] + waves(rng, 4., (15, 40))(times)
    need = floor(north, east)
    width = int(4 / .04)
    need = np.array([need[max(0, i - width):i + width].max() for i in range(len(need))])
    height = np.maximum(wanted, need)
    kernel = np.ones(2 * width + 1) / (2 * width + 1)
    height = np.maximum(np.convolve(np.pad(height, width, mode="edge"), kernel, mode="valid"), need)
    # The nose follows the course, or turns away from it by a slow swing on some flights.
    heading = np.degrees(course) + run["yaw_swing_deg"] * waves(rng, 1., (10, 30))(times)
    # Attitude of a multirotor: lean into the acceleration, with a little gusty wobble.
    along = np.gradient(speed, .04)
    across = speed * np.gradient(course, .04)
    pitch = -np.degrees(np.arctan2(along, 9.81)) + waves(rng, 1.5, (2, 6), 3)(times)
    roll = np.degrees(np.arctan2(across, 9.81)) + waves(rng, 1.5, (2, 6), 3)(times)
    every = max(1, int(round(dt / .04)))
    launch_n, launch_e = geo.LAUNCH_NE
    for k in range(0, len(times), every):
        yield dict(time_s=round(float(times[k]), 3), north_m=float(north[k] - launch_n), east_m=float(east[k] - launch_e),
                   altitude_m=float(height[k]), heading_deg=float(heading[k] % 360), pitch_deg=float(pitch[k]),
                   roll_deg=float(roll[k]))


def plan(round_=1):
    """The runs: learning flights over the campus but the unseen block, test flights on new lines over the same
    ground, and unseen flights in the block. Heights, speeds, light and yaw swing are spread over the runs.

    Round 2 is sixty more learning flights on lines of their own (`geo2_train_*`), more of them in overcast and dusk
    light: more ground seen more ways, for a matcher that places views of ground it never learned."""
    rows = []
    lights = ("day", "day", "overcast", "day", "dusk", "overcast", "day", "day")
    bands = (14., 20., 26., 32., 38., 44., 50.)
    if round_ == 2:
        lights2 = ("day", "overcast", "dusk", "day", "overcast", "day", "dusk", "overcast", "day", "day")
        for k in range(60):
            rng = np.random.default_rng(19100 + k)
            rows.append(dict(name=f"geo2_train_{k:02d}", split="train", lighting=lights2[k % len(lights2)],
                             altitude_m=float(bands[(k * 3) % len(bands)] + rng.uniform(-3, 3)),
                             speed_mps=float(rng.uniform(3., 11.)), yaw_swing_deg=float(rng.choice((0., 25., 50., 80.))),
                             interval_s=INTERVAL_S["train"], seconds=120., seed=int(17300 + k)))
        return rows

    def add(split, k, seconds, altitude=None):
        rng = np.random.default_rng(9100 + len(rows))
        rows.append(dict(name=f"geo_{split}_{k:02d}", split=split, lighting=lights[len(rows) % len(lights)],
                         altitude_m=float((altitude or bands[len(rows) % len(bands)]) + rng.uniform(-2, 2)),
                         speed_mps=float(rng.uniform(4., 10.)), yaw_swing_deg=float(rng.choice((0., 0., 25., 50.))),
                         interval_s=INTERVAL_S[split], seconds=seconds, seed=int(7300 + len(rows))))
    for k, height in enumerate((24., 32., 40., 48.)):
        add("unseen", k, 100., height)
    for k in range(4):
        add("test", k, 100.)
    for k in range(44):
        add("train", k, 120.)
    return rows


def serve(route):
    tail = urlsplit(route.request.url).path.removeprefix("/__generative_view/")
    if not tail:
        return route.fulfill(body=PAGE, content_type="text/html")
    if tail == "page.js":
        return route.fulfill(path=str(PAGE_JS), content_type="text/javascript")
    file = (THREE / tail.removeprefix("three/")).resolve()
    if tail.startswith("three/") and file.is_relative_to(THREE.resolve()) and file.is_file():
        return route.fulfill(path=str(file), content_type="text/javascript")
    route.abort()


def record(folder, url, runs):
    from playwright.sync_api import sync_playwright

    floor = lowest_height()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True, args=["--enable-webgl", "--ignore-gpu-blocklist"])
        try:
            page = browser.new_page(viewport=dict(width=1280, height=720))
            page.set_default_timeout(180000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route("**/__generative_view/**", serve)
            page.goto(url.rstrip("/") + "/__generative_view/")
            page.wait_for_function("typeof captureDownLens === 'function'")
            opened = None
            for run in runs:
                target = folder / run["name"]
                if (target / "run.json").exists():
                    continue
                frames = target / "frames"
                frames.mkdir(parents=True, exist_ok=True)
                if opened != run["lighting"]:
                    rig = page.evaluate("x=>openGenerativeView(x)", dict(condition=run["lighting"], width=640, height=360))
                    opened = run["lighting"]
                began, count, lift, low = time.perf_counter(), 0, 0., 0
                with (target / "meta.jsonl").open("w", encoding="utf8", newline="\n") as meta:
                    for count, pose in enumerate(flight_poses(run, floor), 1):
                        # Climb over roofs the campus file does not know: an exposure under ROOF_CLEAR_M above the
                        # highest roof round it is kept but marked, and the flight climbs and eases down again.
                        pose = dict(pose, altitude_m=pose["altitude_m"] + lift)
                        exposure = dict(pose, rotors_rpm=None, urban_actors=[])
                        result = page.evaluate("x=>captureDownLens(x)", exposure)
                        if errors:
                            raise RuntimeError(errors[0])
                        roof = result["roof"]
                        too_low = roof is not None and pose["altitude_m"] < roof + ROOF_CLEAR_M
                        if too_low:
                            lift += roof + ROOF_CLEAR_M + 4 - pose["altitude_m"]
                            low += 1
                        else:
                            lift = max(0., lift - CLIMB_BACK_MPS * run["interval_s"])
                        (frames / f"{count:06d}_down.jpg").write_bytes(base64.b64decode(result["picture"]))
                        meta.write(json.dumps(dict(frame=count, time_s=pose["time_s"],
                                                   pose={k: v for k, v in pose.items() if k != "time_s"},
                                                   roof_m=None if roof is None else round(roof, 2), too_low=too_low),
                                              separators=(",", ":")) + "\n")
                        if count % 250 == 0:
                            print(run["name"], count, f"{count / (time.perf_counter() - began):.1f} exposures/s", flush=True)
                (target / "run.json").write_text(json.dumps(dict(run, frames=count, rig=rig, course="campus_wide",
                    level="geo", traffic="none", under_roof=low, seconds_taken=round(time.perf_counter() - began, 1)), indent=1) + "\n",
                    encoding="utf8", newline="\n")
                print(run["name"], count, "exposures", low, "under a roof", f"{time.perf_counter() - began:.0f} s", flush=True)
        finally:
            browser.close()


def sketch(runs, out):
    """The planned lines on the aerial photograph, the unseen block and its margin drawn in."""
    ortho = geo.OrthoMap()
    floor = lowest_height()
    picture = ortho.picture[..., ::-1].copy()
    colours = dict(train=(214, 120, 42), test=(52, 104, 235), unseen=(122, 175, 27))

    def box(b, grow, colour, thick):
        (x0, y0), (x1, y1) = ortho.pixel(b["north"][1] + grow, b["east"][0] - grow), ortho.pixel(b["north"][0] - grow, b["east"][1] + grow)
        cv2.rectangle(picture, (int(x0), int(y0)), (int(x1), int(y1)), colour, thick)
    for run in runs:
        poses = list(flight_poses(run, floor))
        n = np.array([p["north_m"] + geo.LAUNCH_NE[0] for p in poses])
        e = np.array([p["east_m"] + geo.LAUNCH_NE[1] for p in poses])
        xy = ortho.pixel(n, e).astype(np.int32)
        cv2.polylines(picture, [xy], False, colours[run["split"]], 5 if run["split"] != "train" else 3)
    box(UNSEEN, 0, (27, 175, 122), 6)
    box(UNSEEN, MARGIN, (255, 255, 255), 3)
    box(REGION, 0, (255, 255, 255), 3)
    cv2.imwrite(str(out), cv2.resize(picture, None, fx=.35, fy=.35, interpolation=cv2.INTER_AREA))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=Path)
    parser.add_argument("--url", default="http://127.0.0.1:18874")
    parser.add_argument("--only", default="0/1", help="Record every n-th run only, as k/n, to share the work.")
    parser.add_argument("--names", help="Record only the runs whose name holds this text.")
    parser.add_argument("--list", action="store_true", help="Print the runs and stop.")
    parser.add_argument("--sketch", help="Draw the planned lines on the aerial photograph to this file and stop.")
    parser.add_argument("--round", type=int, default=1, choices=(1, 2), help="Which plan: the first, or sixty more.")
    args = parser.parse_args()
    k, n = (int(value) for value in args.only.split("/"))
    chosen = [run for index, run in enumerate(plan(args.round)) if index % n == k and (not args.names or args.names in run["name"])]
    if args.list:
        floor = lowest_height()
        for run in chosen:
            poses = list(flight_poses(run, floor))
            heights = [p["altitude_m"] for p in poses]
            print(run["name"], run["lighting"], len(poses), "exposures", f"{min(heights):.0f}-{max(heights):.0f} m")
    elif args.sketch:
        sketch(chosen, args.sketch)
    else:
        record(args.folder, args.url, sorted(chosen, key=lambda run: (run["lighting"], run["name"])))
