"""Capture photographs, first visible surface ranges, classes and moving instance IDs on the campus."""

import base64
from functools import lru_cache
import hashlib
from io import BytesIO
import json
import math
from pathlib import Path
import random
from urllib.parse import urlsplit

import numpy as np
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

from .street_range_geometry import level_vectors
from .capture import ROOT, RIG, THREE, CONDITIONS
from .metric_training import lens_rays
from engine.simulation.campus_street_traffic import CampusStreetTraffic

CLASSES = [
    "sky",
    "person",
    "car",
    "bird",
    "tree",
    "building",
    "ground",
    "water",
    "street_lamp",
    "bicycle",
    "road",
    "van",
    "bus",
]
LOG_RANGE = math.log(129)
PAGE = """<!doctype html><script type="importmap">{"imports":{"three":"/__campus_capture/three/build/three.module.js",
"three/addons/":"/__campus_capture/three/examples/jsm/"}}</script><script type="module" src="/__campus_capture/truth.js"></script>"""


def geographic_anchors(site, seed):
    """Keep all weather, attitudes and lenses from one geographical block in one split."""
    cells = {}
    for way in site["paths"]:
        if way["kind"] not in {"road", "avenue", "service", "walk"}:
            continue
        for (n, e), (nn, ee) in zip(way["points"], way["points"][1:]):
            steps = max(1, math.ceil(math.hypot(nn - n, ee - e) / 18))
            for i in range(steps):
                y, x = n + (nn - n) * i / steps, e + (ee - e) * i / steps
                if math.hypot(y, x) > site["range_m"] - 25:
                    continue
                cell = (math.floor(y / 68), math.floor(x / 68))
                err = (y - (cell[0] + 0.5) * 68) ** 2 + (x - (cell[1] + 0.5) * 68) ** 2
                if cell not in cells or err < cells[cell][0]:
                    cells[cell] = (err, (round(y, 2), round(x, 2)), math.degrees(math.atan2(ee - e, nn - n)))
    candidates = sorted(cells.values())
    random.Random(seed).shuffle(candidates)
    result = []
    for split, count in (("test", 5), ("val", 5), ("train", 27)):
        kept = []
        for _, point, heading in candidates:
            if any(math.dist(point, a["ne"]) < 90 for a in result):
                continue
            if any(math.dist(point, a["ne"]) < (70 if split == "train" else 115) for a in kept):
                continue
            kept.append(dict(split=split, ne=point, heading=heading, block=f"{split}_{len(kept):02d}"))
            if len(kept) == count:
                break
        if len(kept) < (12 if split == "train" else 3):
            raise ValueError(f"Insufficient independent campus zones in {split}")
        result.extend(kept)
    return result


def capture_plan(site, course, seed, views, focused_views=0):
    anchors = geographic_anchors(site, seed)
    rng = random.Random(seed + 37)
    records = []
    for condition in CONDITIONS:
        for a in anchors:
            for view in range(views):
                # Consecutive pairs traverse a short baseline and see the same moving street.
                if view % 2 == 0:
                    n0 = a["ne"][0] - course.launch_ne_m[0] + rng.uniform(-5, 5)
                    e0 = a["ne"][1] - course.launch_ne_m[1] + rng.uniform(-5, 5)
                    heading = a["heading"] + rng.choice([-90, 0, 90, 180]) + rng.uniform(-21, 21)
                    height = rng.uniform(*rng.choice([(2, 6), (7, 15), (15, 23)]))
                    pitch, roll = rng.uniform(-12, 12), rng.uniform(-13, 13)
                    t = rng.uniform(1, 170)
                advance = (view % 2) * 2.4
                angle = math.radians(heading)
                pose = dict(
                    north_m=n0 + advance * math.cos(angle),
                    east_m=e0 + advance * math.sin(angle),
                    altitude_m=height + 0.17 * (view % 2),
                    heading_deg=heading + 2 * (view % 2),
                    roll_deg=roll,
                    pitch_deg=pitch,
                    time_s=t + 0.55 * (view % 2),
                )
                records.append(
                    dict(
                        stem=f"{condition}_{a['block']}_{view:02d}",
                        split=a["split"],
                        block=a["block"],
                        condition=condition,
                        pose=pose,
                        native=view == 0,
                    )
                )
    if focused_views:
        traffic = CampusStreetTraffic(site, course.launch_ne_m)
        samples = [(time, actor) for time in range(1, 174, 3) for actor in traffic.sample(time)]
        counts = {kind: 0 for kind in ("person", "bird", "bicycle", "bus", "van", "car")}
        for condition in CONDITIONS:
            for a in (a for a in anchors if a["split"] == "train"):
                local = (a["ne"][0] - course.launch_ne_m[0], a["ne"][1] - course.launch_ne_m[1])
                nearby = [
                    (t, actor)
                    for t, actor in samples
                    if math.hypot(actor["north_m"] - local[0], actor["east_m"] - local[1]) < 24
                ]
                for view in range(focused_views):
                    if not nearby:
                        break
                    kinds = {actor["kind"] for _, actor in nearby}
                    kind = min(sorted(kinds), key=lambda k: counts[k] + rng.random() * 0.2)
                    t, actor = rng.choice([(t, a) for t, a in nearby if a["kind"] == kind])
                    bearing = rng.uniform(-math.pi, math.pi)
                    distance = rng.uniform(2.8, 10.0)
                    camera_height = actor["height_m"] + rng.uniform(2, 7)
                    if kind == "bird" and counts[kind] % 2 == 0:
                        distance = rng.uniform(.9, 3.2)
                        camera_height = actor["height_m"] + rng.uniform(-.6, 1.2)
                    elif kind == "person" and counts[kind] % 2 == 0:
                        distance = rng.uniform(1.4, 5.0)
                        camera_height = rng.uniform(1.1, 3.4)
                    n = actor["north_m"] - distance * math.cos(bearing)
                    e = actor["east_m"] - distance * math.sin(bearing)
                    # Only training neighbourhoods can contribute the additional close-range actors.
                    if any(
                        math.dist((n + course.launch_ne_m[0], e + course.launch_ne_m[1]), b["ne"]) < 62
                        for b in anchors
                        if b["split"] != "train"
                    ):
                        continue
                    counts[kind] += 1
                    pose = dict(
                        north_m=n,
                        east_m=e,
                        altitude_m=camera_height,
                        heading_deg=math.degrees(bearing) + rng.choice([-90, 90]) + rng.uniform(-30, 30),
                        pitch_deg=rng.uniform(-13, 13),
                        roll_deg=rng.uniform(-12, 12),
                        time_s=t,
                    )
                    records.append(
                        dict(
                            stem=f"{condition}_{a['block']}_actor_{view:02d}",
                            split="train",
                            block=a["block"],
                            condition=condition,
                            pose=pose,
                            native=False,
                            sampling="nearby_actor",
                            actor_kind=kind,
                        )
                    )
        records.sort(key=lambda r: CONDITIONS.index(r["condition"]))
    return anchors, records


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def source_fingerprint():
    optics = ROOT / "visualization/web"
    sources = [
        Path(__file__),
        Path(__file__).with_name("campus_truth.js"),
        RIG,
        ROOT / "data/simulation/drone/konkuk_campus.json",
        ROOT / "data/simulation/drone/konkuk_observation_courses.json",
        ROOT / "engine/simulation/campus_street_traffic.py",
        *(ROOT / "engine/simulation/src").glob("campus_street_traffic*.cpp"),
        optics / "drone_urban_world.js",
        optics / "fisheye_cube_bounds.js",
        *(
            optics / name
            for name in (
                "campus_optical_scene.js",
                "campus_photo_tiles.js",
                "campus_engineering_frontage.js",
                "engineering_elevation_photo.js",
                "library_photo_projection.js",
                "surveyed_facade.js",
                "sanghuh_envelope.js",
                "konkuk_arts.js",
                "campus_street_survey.js",
                "campus_forecourt_stone.js",
                "campus_parked_cars.js",
                "campus_foliage.js",
                "campus_water.js",
                "campus_traffic_models.js",
            )
        ),
    ]
    assets = ROOT / "models/visual_assets"
    sources.extend(
        p
        for p in (assets / "environment/urban_photography").iterdir()
        if p.suffix in {".glb", ".webp", ".png", ".json"}
    )
    return {p.relative_to(ROOT).as_posix(): digest(p) for p in sorted(sources)}


def atomic_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    temp.replace(path)


def frame_files(stem, row):
    files=[stem.with_suffix(".jpg"),stem.with_suffix(".png")]
    if row["native"]:files.append(stem.with_suffix(".native.jpg"))
    if row.get("native_bird_labels"):files.append(stem.with_suffix(".birds.json"))
    if row.get("building_labels"):files.append(stem.with_suffix(".buildings.png"))
    return files


def verify_dataset(directory, rows):
    """Bind the definition, pose/split index and every stored image before training or refitting."""
    manifest = directory / "campus_hashes.json"
    previous = json.loads(manifest.read_bytes()) if manifest.exists() else None
    files = [directory / "campus_capture.json", directory / "frames.json"]
    expected = {}
    for row in rows:
        stem = directory / "frames" / row["stem"]
        if stem.parent != directory / "frames":
            raise ValueError("Invalid capture stem")
        for file in frame_files(stem, row):
            files.append(file)
            if "sha256" in row:
                expected[file.relative_to(directory).as_posix()] = row["sha256"][file.name]
    hashes = {p.relative_to(directory).as_posix(): digest(p) for p in files}
    if any(hashes[name] != value for name, value in expected.items()):
        raise ValueError("Capture file checksum mismatch")
    if previous is not None and previous != hashes:
        raise ValueError("Campus images or metadata changed since capture")
    if previous is None:
        atomic_json(manifest, hashes)
    return digest(manifest)


def unpack_truth(pixels):
    raw = np.asarray(pixels, dtype=np.uint8)
    code = raw[..., 0].astype(np.uint16) * 16 + (raw[..., 1] >> 4)
    return code, raw[..., 1] & 15, raw[..., 2]


def native_bird_instances(path):
    """Decode sparse visible native pixels with their simulator ID and radial depth."""
    data=json.loads(path.read_bytes());side=data["side"]
    if side!=2048 or len(data["lenses"])!=4:raise ValueError("Unexpected native bird raster")
    lenses=[]
    for pixels in data["lenses"]:
        indices,ids,codes=np.asarray(pixels,dtype=np.int64).reshape(-1,3).T
        if (np.any(indices<0) or np.any(indices>=side**2) or np.any(np.diff(indices)<=0)
                or np.any(ids<=0) or np.any(codes<=0) or np.any(codes>=4094)):
            raise ValueError("Invalid native bird pixel, instance or distance")
        lens={}
        for key in np.unique(ids):
            mask=ids==key
            y,x=np.divmod(indices[mask],side)
            lens[int(key)]=(np.column_stack((x+.5,y+.5))/side,np.expm1(codes[mask]*math.log(129)/4094))
        lenses.append(lens)
    return lenses


@lru_cache(maxsize=3)
def rays(size):
    return np.asarray(lens_rays(size), dtype=np.float32)



class RoadFootprints:
    def __init__(self, site):
        self.base = min(min(min(n, e) for n, e in w["points"]) for w in site["paths"]) - 8
        end = max(max(max(n, e) for n, e in w["points"]) for w in site["paths"]) + 8
        self.scale = 3
        width = math.ceil((end - self.base) * self.scale) + 1
        image = Image.new("L", (width, width))
        draw = ImageDraw.Draw(image)
        for w in site["paths"]:
            if w["kind"] not in {"road", "avenue", "service"}:
                continue
            points = [((e - self.base) * self.scale, (n - self.base) * self.scale) for n, e in w["points"]]
            draw.line(points, fill=1, width=max(1, round(w["width_m"] * self.scale)), joint="curve")
        self.mask = np.asarray(image)

    def label(self, n, e):
        y = np.rint((n - self.base) * self.scale).astype(int)
        x = np.rint((e - self.base) * self.scale).astype(int)
        valid = (x >= 0) & (y >= 0) & (x < self.mask.shape[1]) & (y < self.mask.shape[0])
        result = np.zeros(x.shape, bool)
        result[valid] = self.mask[y[valid], x[valid]] > 0
        return result




def validate_exposure(data, pose, rig, launch, roads, instances):
    pixels = data.copy() if isinstance(data,np.ndarray) else np.array(Image.open(BytesIO(data)).convert("RGB"))
    size = pixels.shape[0] // 2
    if pixels.shape != (2 * size, 2 * size, 3):
        raise ValueError("Invalid campus atlas")
    checks = []
    for lens, mount in enumerate(rig["reality_cameras"]["mounts"]):
        oy, ox = divmod(lens, 2)
        tile = pixels[oy * size : (oy + 1) * size, ox * size : (ox + 1) * size]
        code, cls, ids = unpack_truth(tile)
        if np.any(cls >= len(CLASSES)) or np.any((ids > 0) & (instances[ids] != cls)):
            raise ValueError("Campus truth lost a discrete class or instance ID")
        ys, xs = np.where((cls == 6) & (code > 0) & (code < 4094))
        if len(ys) == 0:
            continue
        d = np.expm1(code[ys, xs].astype(np.float32) * (LOG_RANGE / 4094))
        ray = level_vectors(rays(size)[lens, ys, xs], pose["pitch_deg"], pose["roll_deg"])
        origin = level_vectors(np.array(mount["offset_frd_m"]), pose["pitch_deg"], pose["roll_deg"])
        f = origin[0] + d * ray[:, 0]
        r = origin[1] + d * ray[:, 1]
        height = pose["altitude_m"] + rig["body_clearance_m"] - origin[2] - d * ray[:, 2]
        checks.extend(np.abs(height[(d > 2) & (d < 32)])[::75].tolist())
        h = math.radians(pose["heading_deg"])
        n = launch[0] + pose["north_m"] + f * math.cos(h) - r * math.sin(h)
        e = launch[1] + pose["east_m"] + f * math.sin(h) + r * math.cos(h)
        street = roads.label(n, e)
        tile[ys[street], xs[street], 1] = (tile[ys[street], xs[street], 1] & 240) | 10
    ground_p95 = float(np.percentile(checks, 95)) if checks else None
    if ground_p95 is not None and ground_p95 > 0.29:
        raise ValueError(f"Camera depth does not intersect the known ground: {ground_p95:.3f} m")
    return Image.fromarray(pixels), ground_p95


def collect_campus(
    directory, base_url, site, course, size, views, seed, progress, focused_views=0, reference_test=None,
    *, traffic_holdout=None, traffic_training=None
):
    parsed = urlsplit(base_url)
    if parsed.scheme not in {"http", "https"} or parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Use the local AeroDT dashboard")
    base_url = base_url.rstrip("/")
    rig = json.loads(RIG.read_bytes())["models"]["camera"]
    # The four-view metric capture renders only the calibrated fisheye mounts.
    rig["reality_cameras"].pop("axial_mounts", None)
    rig["reality_cameras"].pop("lateral_mounts", None)
    if traffic_training is not None:
        anchors,rows=traffic_training
        if (traffic_holdout is not None or reference_test is not None or not rows
                or any(r["split"]!="train" or not r.get("subject") for r in rows)):
            raise ValueError("Focused training captures require training blocks")
    elif traffic_holdout is not None:
        anchors,rows=traffic_holdout
        if reference_test is not None or not rows or any(r["split"] not in {"val","test"} or not r.get("subject") for r in rows):
            raise ValueError("Traffic observations require reserved validation and test blocks")
    elif reference_test is None:
        anchors, rows = capture_plan(site, course, seed, views, focused_views)
    else:
        anchors, rows = reference_test
        if not rows or any(r["split"] != "test" for r in rows):
            raise ValueError("Optical rechecks require frozen test exposures")
    traffic = CampusStreetTraffic(site, course.launch_ne_m)
    roads = RoadFootprints(site)
    actors = sorted(traffic.sample(0), key=lambda a: a["id"])
    instances = [(a["id"], a["kind"]) for a in actors]
    instances.extend(("rider:" + a["id"], "person") for a in actors if a["kind"] == "bicycle")
    moving_count = len(instances)
    survey = ROOT / "models/visual_assets/environment/urban_photography/campus_street_survey.json"
    for group in json.loads(survey.read_bytes())["groups"]:
        if group["kind"] == "parked":
            instances.extend((f"parked:{group['id']}-{i}", "car") for i in range(len(group["centres"])))
    if len(instances) > 255:
        raise ValueError("Too many visible campus instances for the optical label format")
    ids = {key: i + 1 for i, (key, _) in enumerate(instances)}
    lookup = np.zeros(256, dtype=np.uint8)
    for key, kind in instances:
        lookup[ids[key]] = CLASSES.index(kind)
    frames = directory / "frames"
    frames.mkdir(exist_ok=True, parents=True)
    definition = dict(
        version=4,
        purpose=("traffic_training" if traffic_training is not None else "traffic_holdout" if traffic_holdout is not None
                 else "optical_recheck" if reference_test else "training"),
        seed=seed,
        size=size,
        views=views,
        focused_views=focused_views,
        classes=CLASSES,
        anchors=anchors,
        source_sha256=source_fingerprint(),
        native_size=rig["reality_cameras"]["width_px"],
        calibration=rig["reality_cameras"],
        body_clearance_m=rig["body_clearance_m"],
        dynamic_ids={key: [ids[key], kind] for key, kind in instances[:moving_count]},
        parked_ids={key: [ids[key], kind] for key, kind in instances[moving_count:]},
        source="VWorld campus aerial imagery and textured buildings, OpenStreetMap road footprints, AeroDT simulated actors",
    )
    definition_path = directory / "campus_capture.json"
    definition = json.loads(json.dumps(definition))
    if definition_path.exists() and json.loads(definition_path.read_bytes()) != definition:
        raise ValueError("Campus capture definition changed")
    if not definition_path.exists():
        atomic_json(definition_path, definition)
    truth_source = Path(__file__).with_name("campus_truth.js").read_bytes()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"])
        try:
            page = browser.new_page()
            page.set_default_timeout(90000)

            def serve(route):
                path = urlsplit(route.request.url).path.removeprefix("/__campus_capture/")
                if path == "":
                    route.fulfill(body=PAGE, content_type="text/html")
                    return
                if path == "truth.js":
                    route.fulfill(body=truth_source, content_type="text/javascript")
                    return
                file = (THREE / path.removeprefix("three/")).resolve()
                if path.startswith("three/") and file.is_relative_to(THREE.resolve()) and file.is_file():
                    route.fulfill(path=str(file), content_type="text/javascript")
                    return
                route.abort()

            page.route("**/__campus_capture/**", serve)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text[:1200]) if "Shader Error" in m.text else None)
            page.goto(base_url + "/__campus_capture/")
            try:
                page.wait_for_function("typeof window.captureCampus==='function'", timeout=20000)
            except Exception as exc:
                raise RuntimeError(f"Campus optical harness could not load: {errors}") from exc
            condition = None
            for i, row in enumerate(rows):
                stem = frames / row["stem"]
                meta = stem.with_suffix(".json")
                if meta.exists():
                    extra = json.loads(meta.read_bytes())
                    if all(
                        p.is_file() and extra.get("sha256", {}).get(p.name) == digest(p)
                        for p in frame_files(stem, row)
                    ):
                        row.update(extra)
                        continue
                if condition != row["condition"]:
                    condition = row["condition"]
                    page.evaluate(
                        "args=>window.openCampusCapture(args)",
                        dict(condition=condition, size=size, rig=rig, ids=list(ids.items()),
                             captureBuildingIds=any(r.get("building_labels") for r in rows)),
                    )
                pose = row["pose"]
                state = dict(pose, urban_actors=traffic.sample(pose["time_s"]))
                result = page.evaluate(
                    "args=>window.captureCampus(args)", dict(state=state, keepNative=row["native"],keepBirdPixels=row.get("native_bird_labels",False),
                                                            keepBuildings=row.get("building_labels",False),
                                                            encounterPerson=row["instance"] if row.get("encounter")=="bus" else None)
                )
                if errors:
                    raise RuntimeError(errors[0])
                encoded=base64.b64decode(result["truth"])
                if row.get("building_labels"):
                    with Image.open(BytesIO(encoded)) as image:encoded=np.array(image.convert("RGB"))
                    mask=(encoded[:,:,1]&15)==5
                    feature_pixels=np.where(mask,encoded[:,:,2],0).astype(np.uint8)
                    keys=set(map(int,result["buildingFeatures"]))
                    if set(np.unique(feature_pixels))-{0}-keys:raise ValueError("Unknown photographed building identity")
                    Image.fromarray(feature_pixels).save(stem.with_suffix(".buildings.png"))
                    encoded[:,:,2][mask]=0
                truth, ground_error = validate_exposure(encoded,pose,rig,course.launch_ne_m,roads,lookup)
                stem.with_suffix(".jpg").write_bytes(base64.b64decode(result["rgb"]))
                truth.save(stem.with_suffix(".png"))
                if row["native"]:
                    stem.with_suffix(".native.jpg").write_bytes(base64.b64decode(result["native"]))
                if row.get("native_bird_labels"):
                    atomic_json(stem.with_suffix(".birds.json"),result["birds"])
                extra = dict(
                    ground_check_p95_m=ground_error,
                    tiles=result["counts"],
                    sha256={p.name: digest(p) for p in frame_files(stem, row)},
                )
                if result.get("encounterHeights"):
                    extra["encounter_heights"]=result["encounterHeights"]
                if row.get("building_labels"):
                    extra["building_features"]=result["buildingFeatures"]
                atomic_json(meta, extra)
                row.update(extra)
                if i % 4 == 0 or i + 1 == len(rows):
                    progress(i + 1, len(rows), row)
        finally:
            browser.close()
    if source_fingerprint() != definition["source_sha256"]:
        raise ValueError("Campus optics changed during capture; the dataset cannot be sealed")
    atomic_json(directory / "frames.json", rows)
    return rows
