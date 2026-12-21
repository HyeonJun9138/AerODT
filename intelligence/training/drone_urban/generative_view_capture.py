"""Record the six lens pictures and the flight scene of lakeside flights: what the generative view learns from.

A run is one native flight over the lakeside course with traffic of its own. Every exposure is drawn by the reality
view's own flight scene in a browser (generative_view_page.js): the six lenses as a live flight photographs them,
and the flight scene (the chase view) that the page shows beside them.

    python -m intelligence.training.drone_urban.generative_view_capture <folder> --url http://127.0.0.1:18874 [--only 0/3]

Each run is written to <folder>/<run name>: frames/<frame>_lenses.jpg (the six lenses, two across and three down),
frames/<frame>_chase.jpg, meta.jsonl (one line per exposure: time, pose, phase) and run.json when it is complete.

With --views the exposures of sealed runs are drawn again as the reality view's map looks at them (record_views):
the operator's reconstruction is seen from behind and above the flight, turned and pulled by hand, or from straight
above, and its photograph is what the photoreal student paints there.
"""
import argparse
import base64
import json
import math
from pathlib import Path
import random
import time
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from .capture import ROOT, THREE
from .flight_exposures import POSE, STEP_S, fly, lakeside_traffic, near

PAGE = """<!doctype html><script type="importmap">{"imports":{"three":"/__generative_view/three/build/three.module.js",
"three/addons/":"/__generative_view/three/examples/jsm/"}}</script><script type="module" src="/__generative_view/page.js"></script>"""
EVERY = 2  # simulation steps of 0.04 s between exposures: 12.5 exposures a second, as the reality view's cameras


def plan():
    """The flights of the first dataset.

    The aircraft flies the same line every time, so the runs differ in what the cameras can tell the picture apart
    by: the height of the flight, the traffic setting, the moment the traffic is taken from, the light, and a slow
    wander off the line. The held-out runs use traffic moments no training run has.
    """
    rows = []

    def add(split, level, traffic, lighting, shift_s, wander):
        rows.append(dict(name=f"{split}_{len(rows):02d}_{level}_{traffic}_{lighting}", split=split, level=level,
                         traffic=traffic, lighting=lighting, traffic_shift_s=shift_s, wander=wander))

    shifts = iter(range(0, 4000, 137))
    for lighting, traffics in (("day", ("crossing", "crossing", "parking_pass", "calm", "crossing", "parking_pass")),
                               ("overcast", ("crossing", "parking_pass", "calm")),
                               ("dusk", ("crossing", "crossing", "parking_pass"))):
        for index, traffic in enumerate(traffics):
            for level in ("low", "standard"):
                # Every second flight of a kind wanders, and the first of each light is flown on the line.
                add("train", level, traffic, lighting, next(shifts), None if index % 2 == 0 else 1000 + len(rows))
    add("test", "low", "crossing", "day", 5003, None)
    add("test", "standard", "parking_pass", "overcast", 5411, 77)
    add("test", "low", "crossing", "dusk", 5903, None)
    return rows


def wander(seed):
    """A slow drift off the flown line: metres to the left, metres up and degrees of heading, by flight time."""
    if seed is None:
        return lambda t: (0., 0., 0.)
    rng = random.Random(seed)
    waves = [(rng.uniform(*size), rng.uniform(*period), rng.uniform(0, 2 * math.pi))
             for size, period in (((.6, 1.5), (9, 17)), ((.3, .8), (7, 15)), ((2., 6.), (6, 13)))]
    return lambda t: tuple(size * math.sin(2 * math.pi * t / period + phase) for size, period, phase in waves)


def exposures(run, reach_m=110.):
    """One row per exposure of a run: the pose shown to the page and the road users of the run's own moment."""
    traffic, drift = lakeside_traffic(run["traffic"]), wander(run["wander"])
    for step, state in enumerate(fly(run["level"], 1)):
        if step % EVERY:
            continue
        pose = {name: state[name] for name in POSE}
        # The wander comes in with height, so the takeoff still starts from the pad.
        gain = min(1., max(0., (pose["altitude_m"] - 2) / 3))
        left, up, turn = (gain * value for value in drift(pose["time_s"]))
        bearing = math.radians(pose["heading_deg"])
        pose.update(north_m=pose["north_m"] + left * math.sin(bearing), east_m=pose["east_m"] - left * math.cos(bearing),
                    altitude_m=pose["altitude_m"] + up, heading_deg=(pose["heading_deg"] + turn) % 360)
        actors = near(traffic.sample(pose["time_s"] + run["traffic_shift_s"]), pose, reach_m)
        route = state["urban_course"]
        yield dict(time_s=pose["time_s"], progress_m=route["progress_m"], phase=state["phase"], actors=len(actors),
                   pose={name: pose[name] for name in POSE if name != "time_s"},
                   exposure=dict(pose, rotors_rpm=state.get("rotors_rpm"), urban_actors=actors))


# How the reality view's map looks at the flight (visualization/web/drone_street_scene.js): the point
# looked at leads the aircraft's ground point, the eye stands 36 m behind and 24 m above it, turned 6 degrees.
MAP_EYE_M, MAP_RISE_DEG, MAP_TURN_DEG = math.hypot(36, 24), math.degrees(math.atan2(24, 36)), 6.
# What the top view is asked of the diffusion model as (photoreal_view.py SCENE is the view from behind and above).
TOP_SCENE = ("aerial drone photo looking straight down, campus road by a lake in Seoul, asphalt with lane markings, "
             "crosswalk, sidewalks, cars, buses, pedestrians, cyclists, lawn, tree crowns, building roofs")


def map_view(kind, pose, rng):
    """A viewpoint of the reality view's map for one exposure: the eye and the point looked at in metres east, up
    and south of the launch point, and the vertical field of view.

    `follow` is where the map looks from by itself. `orbit` is that with the spread a viewer gives it, or (nearly
    half the time) turned anywhere round the flight, raised or lowered and pulled in or out by hand. `top` is the
    top view: straight down from 35 to 140 m, north at the top. The field of view spreads over what the panes of
    the page give the picture (a pane that stands upright widens it, a zoom narrows it).
    """
    height, bearing = max(0., pose["altitude_m"]), math.radians(pose["heading_deg"])
    ahead = min(22., max(8., 9 + .58 * height))
    target = [pose["east_m"] + math.sin(bearing) * ahead, max(.5, .53 * height), -(pose["north_m"] + math.cos(bearing) * ahead)]
    if kind == "top":
        eye = rng.uniform(35, 140)
        east, south = target[0] + rng.uniform(-6, 6), target[2] + rng.uniform(-6, 6)
        return dict(position=[east, eye, south + 1e-4 * eye], target=[east, 0., south], fov_deg=rng.uniform(26, 40))
    angle, rise, distance, fov = bearing + math.radians(MAP_TURN_DEG), math.radians(MAP_RISE_DEG), MAP_EYE_M, 46.
    if kind == "orbit":
        fov = rng.uniform(34, 52)
        target = [target[0] + rng.uniform(-3, 3), target[1], target[2] + rng.uniform(-3, 3)]
        if rng.random() < .55:
            angle += math.radians(rng.gauss(0, 12))
            rise += math.radians(rng.uniform(-9, 12))
            distance *= math.exp(rng.uniform(-.55, .35))
        else:
            angle, rise = rng.uniform(0, 2 * math.pi), math.radians(rng.uniform(13, 72))
            distance = math.exp(rng.uniform(math.log(13), math.log(80)))
    flat = distance * math.cos(rise)
    return dict(position=[target[0] - flat * math.sin(angle), target[1] + distance * math.sin(rise), target[2] + flat * math.cos(angle)],
                target=target, fov_deg=fov)


def record_views(folder, url, runs, kind, every=10, size=(896, 512)):
    """Every `every`-th exposure of sealed runs as the reality view's map looks at it (map_view, drawn by
    generative_view_page.js captureOperatorScene), with what every pixel shows.

    Written as a run of its own, <run name>_<kind>, in the shape of a recorded flight scene (frames/<n>_chase896.jpg
    and <n>_class896.png, numbered from 1; meta.jsonl with each picture's exposure and viewpoint; run.json when it is
    complete), so the diffusion model repaints it and the student learns from it as from any other run.
    """
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True, args=["--enable-webgl", "--ignore-gpu-blocklist"])
        try:
            page = browser.new_page(viewport=dict(width=max(1280, size[0]), height=max(720, size[1])))
            page.set_default_timeout(180000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route("**/__generative_view/**", serve)
            page.goto(url.rstrip("/") + "/__generative_view/")
            page.wait_for_function("typeof captureOperatorScene === 'function'")
            for run in runs:
                source, target = folder / run["name"], folder / f"{run['name']}_{kind}"
                if not (source / "run.json").exists() or (target / "run.json").exists():
                    continue
                frames = target / "frames"
                frames.mkdir(parents=True, exist_ok=True)
                rig = page.evaluate("x=>openGenerativeView(x)", dict(condition=run["lighting"], width=size[0], height=size[1]))
                rng, began, count = random.Random(f"{run['name']}/{kind}"), time.perf_counter(), 0
                with (target / "meta.jsonl").open("w", encoding="utf8", newline="\n") as meta:
                    for exposure, row in enumerate(exposures(run), 1):
                        if exposure % every:
                            continue
                        view = map_view(kind, row["exposure"], rng)
                        result = page.evaluate("([x, view])=>captureOperatorScene(x, view)", [row["exposure"], dict(view, size=list(size))])
                        if errors:
                            raise RuntimeError(errors[0])
                        count += 1
                        (frames / f"{count:06d}_chase896.jpg").write_bytes(base64.b64decode(result["chase"]))
                        (frames / f"{count:06d}_class896.png").write_bytes(base64.b64decode(result["classes"]))
                        meta.write(json.dumps(dict(frame=count, exposure=exposure, time_s=row["time_s"], view=view), separators=(",", ":")) + "\n")
                scene = dict(scene=TOP_SCENE) if kind == "top" else {}
                (target / "run.json").write_text(json.dumps(dict(run, name=target.name, source=run["name"], view=kind, every=every,
                    frames=count, interval_s=every * EVERY * STEP_S, size=list(size), rig=rig, course="campus_lakeside", **scene,
                    seconds=round(time.perf_counter() - began, 1)), indent=1) + "\n", encoding="utf8", newline="\n")
                print(target.name, count, "views", f"{time.perf_counter() - began:.0f} s", flush=True)
        finally:
            browser.close()


def serve(route):
    tail = urlsplit(route.request.url).path.removeprefix("/__generative_view/")
    if not tail:
        return route.fulfill(body=PAGE, content_type="text/html")
    if tail == "page.js":
        return route.fulfill(path=str(Path(__file__).with_name("generative_view_page.js")), content_type="text/javascript")
    file = (THREE / tail.removeprefix("three/")).resolve()
    if tail.startswith("three/") and file.is_relative_to(THREE.resolve()) and file.is_file():
        return route.fulfill(path=str(file), content_type="text/javascript")
    route.abort()


def scene_kind(size, traffic, classes=False):
    """The name of a flight scene recorded again: empty (nobody on the road), chase, or class (what every pixel
    shows), with its width unless 640."""
    if traffic and size[0] == 640 and not classes:
        raise ValueError("The flight scene at 640 wide with its traffic is the recording itself")
    return ("class" if classes else "chase" if traffic else "empty") + ("" if size[0] == 640 else str(size[0]))


def record_scene(folder, url, runs, size=(640, 360), traffic=False, classes=False):
    """The flight scene of sealed runs once more: with nobody on the road, or at another size with its traffic, or
    as the class of every pixel (generative_view_page.js, classMap).

    Written as frames/<frame>_<kind>.jpg (.png for classes, scene_kind) and sealed by <kind>.json beside the frames.
    The flight and the traffic are the run's own, so every picture lines up with the one recorded at the same exposure.
    """
    kind = scene_kind(size, traffic, classes)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True, args=["--enable-webgl", "--ignore-gpu-blocklist"])
        try:
            page = browser.new_page(viewport=dict(width=max(1280, size[0]), height=max(720, size[1])))
            page.set_default_timeout(180000)
            page.route("**/__generative_view/**", serve)
            page.goto(url.rstrip("/") + "/__generative_view/")
            page.wait_for_function("typeof captureFlightScene === 'function'")
            for run in runs:
                target = folder / run["name"]
                if not (target / "run.json").exists() or (target / f"{kind}.json").exists():
                    continue
                rig = page.evaluate("x=>openGenerativeView(x)", dict(condition=run["lighting"], width=size[0], height=size[1]))
                count = 0
                for count, row in enumerate(exposures(run), 1):
                    exposure = row["exposure"] if traffic else dict(row["exposure"], urban_actors=[])
                    result = page.evaluate("([x, classes])=>captureFlightScene(x, classes)", [exposure, classes])
                    if classes:
                        (target / "frames" / f"{count:06d}_{kind}.png").write_bytes(base64.b64decode(result["classes"]))
                    else:
                        (target / "frames" / f"{count:06d}_{kind}.jpg").write_bytes(base64.b64decode(result["chase"]))
                (target / f"{kind}.json").write_text(json.dumps(dict(frames=count, size=list(size), rig=rig)) + "\n",
                                                     encoding="utf8", newline="\n")
                print(run["name"], count, kind, "flight scenes", flush=True)
        finally:
            browser.close()


def record(folder, url, runs, size=(640, 360), limit=None):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True, args=["--enable-webgl", "--ignore-gpu-blocklist"])
        try:
            page = browser.new_page(viewport=dict(width=1280, height=720))
            page.set_default_timeout(180000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route("**/__generative_view/**", serve)
            page.goto(url.rstrip("/") + "/__generative_view/")
            page.wait_for_function("typeof captureGenerativeView === 'function'")
            for run in runs:
                target = folder / run["name"]
                if (target / "run.json").exists():
                    continue
                frames = target / "frames"
                frames.mkdir(parents=True, exist_ok=True)
                rig = page.evaluate("x=>openGenerativeView(x)", dict(condition=run["lighting"], width=size[0], height=size[1]))
                began, count = time.perf_counter(), 0
                with (target / "meta.jsonl").open("w", encoding="utf8", newline="\n") as meta:
                    for count, row in enumerate(exposures(run), 1):
                        result = page.evaluate("x=>captureGenerativeView(x)", row.pop("exposure"))
                        if errors:
                            raise RuntimeError(errors[0])
                        for kind in ("lenses", "chase"):
                            (frames / f"{count:06d}_{kind}.jpg").write_bytes(base64.b64decode(result[kind]))
                        meta.write(json.dumps(dict(frame=count, **row), separators=(",", ":")) + "\n")
                        if count % 200 == 0:
                            print(run["name"], count, f"{count / (time.perf_counter() - began):.1f} exposures/s", flush=True)
                        if limit and count >= limit:
                            break
                if limit:
                    print(run["name"], "stopped at", count, "exposures (a trial: not sealed)", flush=True)
                    continue
                (target / "run.json").write_text(json.dumps(dict(run, frames=count, interval_s=EVERY * STEP_S, rig=rig,
                    course="campus_lakeside", seconds=round(time.perf_counter() - began, 1)), indent=1) + "\n",
                    encoding="utf8", newline="\n")
                print(run["name"], count, "exposures", f"{time.perf_counter() - began:.0f} s", flush=True)
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=Path)
    parser.add_argument("--url", default="http://127.0.0.1:18874")
    parser.add_argument("--only", default="0/1", help="Record every n-th run only, as k/n, to share the work between browsers.")
    parser.add_argument("--names", help="Record only the runs whose name holds this text.")
    parser.add_argument("--limit", type=int, help="Stop each run after this many exposures (a trial).")
    parser.add_argument("--list", action="store_true", help="Print the runs and stop.")
    parser.add_argument("--empty", action="store_true",
                        help="Record the flight scene of sealed runs again with nobody on the road.")
    parser.add_argument("--scene", help="Record the flight scene of sealed runs again at this size, as WxH.")
    parser.add_argument("--classes", action="store_true", help="With --scene: record what every pixel shows instead.")
    parser.add_argument("--views", choices=("follow", "orbit", "top"),
                        help="Draw sealed runs again as the reality view's map looks at them (map_view), as runs of their own.")
    parser.add_argument("--every", type=int, default=10, help="With --views: every n-th exposure.")
    args = parser.parse_args()
    k, n = (int(value) for value in args.only.split("/"))
    chosen = [run for index, run in enumerate(plan()) if index % n == k and (not args.names or args.names in run["name"])]
    if args.list:
        for run in chosen:
            print(json.dumps(run))
    elif args.views:
        record_views(args.folder, args.url, chosen, args.views, args.every,
                     tuple(int(value) for value in (args.scene or "896x512").split("x")))
    elif args.empty or args.scene:
        size = tuple(int(value) for value in (args.scene or "640x360").split("x"))
        record_scene(args.folder, args.url, chosen, size, traffic=not args.empty, classes=args.classes)
    else:
        record(args.folder, args.url, chosen, limit=args.limit)
