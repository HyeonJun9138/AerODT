"""Learning material for the visual position fix: every in-flight exposure of the recorded campus flights as the down
lens's north-up ground view at the map's scale (bev.ground_view), with where the drone truly was, and the map it is
matched against (the aerial photograph and the vector map's layers on the same grid).

    python -m intelligence.training.drone_urban.visual_fix.dataset build <out folder> [--size 160] [--workers 8]
        [--sources <folder> ...] [--maps-from <built folder>]
    python -m intelligence.training.drone_urban.visual_fix.dataset merge <out folder> <built folder> <built folder> ...

`--sources` are folders of recorded runs: the lakeside flights (generative_view_capture.py, the lens atlas of every
exposure, the default) or the campus-wide ones (record_flights.py, the down lens alone, exposures under a roof left
out). `--maps-from` takes the maps of an earlier build instead of drawing them again (where the aerial photograph's
tiles are not at hand). `merge` puts built folders of the same map together, one after the other.

Writes views.npy (N x size x size x 4: RGB and the mask of what the lens saw, uint8), poses.npy (N x 8: site north,
east, altitude, heading, pitch, roll, time, run index), frames.json (run names, splits, lighting, frame numbers),
map_photo.npy (H x W x 3), map_layers.npy (H x W x 10, semantic_map.LAYERS) and map.json (metres a pixel, tile
origin).
"""
import argparse
import json
import shutil
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np

from . import bev, geo, semantic_map

DATA = geo.ROOT / "data/workspace/datasets/drone_urban/20261212-generative-view"


def _views(job):
    run_name, folder, frames, metres, size = job
    run = Path(folder) / run_name
    out = np.zeros((len(frames), size, size, 4), np.uint8)
    for k, (frame, pose) in enumerate(frames):
        down = run / "frames" / f"{frame:06d}_down.jpg"
        if down.exists():
            lens = cv2.imread(str(down))
        else:
            atlas = cv2.imread(str(run / "frames" / f"{frame:06d}_lenses.jpg"))
            lens = None if atlas is None else bev.down_lens(atlas)
        if lens is None:
            continue
        view, ok = bev.ground_view(np.ascontiguousarray(lens[..., ::-1]), pose, metres, size)
        out[k, ..., :3] = view
        out[k, ..., 3] = ok * 255
    return run_name, out


def build(args):
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.maps_from:
        info = json.loads((Path(args.maps_from) / "map.json").read_text(encoding="utf8"))
        metres, ortho = info["metres"], None
    else:
        ortho = geo.OrthoMap()
        metres = ortho.metres
    sources = [Path(s) for s in (args.sources or [DATA])]
    runs = sorted(((s, p.name) for s in sources for p in s.iterdir() if p.is_dir() and (p / "run.json").exists() and
                   (p / "meta.jsonl").exists() and not p.name.endswith(("_orbit", "_top", "_follow"))), key=lambda r: r[1])
    jobs, rows, names = [], [], []
    for index, (source, name) in enumerate(runs):
        definition = json.loads((source / name / "run.json").read_text(encoding="utf8"))
        metas = [json.loads(line) for line in (source / name / "meta.jsonl").read_text().splitlines() if line.strip()]
        kept = [m for m in metas if m["pose"]["altitude_m"] >= args.lowest and not m.get("too_low")]
        frames = [(m["frame"], m["pose"]) for m in kept]
        for m in kept:
            p = m["pose"]
            n, e = geo.site_of_pose(p)
            rows.append([n, e, p["altitude_m"], p["heading_deg"], p["pitch_deg"], p["roll_deg"], m["time_s"], index])
        names.append(dict(name=name, split=definition["split"], lighting=definition["lighting"],
                          level=definition.get("level"), traffic=definition.get("traffic"),
                          frames=[m["frame"] for m in kept]))
        # A few hundred exposures a job, so the work spreads over the workers.
        for start in range(0, len(frames), 200):
            jobs.append((name, str(source), frames[start:start + 200], metres, args.size))
    runs = [name for _, name in runs]
    poses = np.array(rows, np.float64)
    views = np.lib.format.open_memmap(out / "views.npy", mode="w+", dtype=np.uint8, shape=(len(poses), args.size, args.size, 4))
    offsets, at = {}, 0
    for name in runs:
        offsets[name] = at
        at += len(next(n for n in names if n["name"] == name)["frames"])
    done = {name: 0 for name in runs}
    with ProcessPoolExecutor(args.workers) as pool:
        for name, chunk in pool.map(_views, jobs):
            start = offsets[name] + done[name]
            views[start:start + len(chunk)] = chunk
            done[name] += len(chunk)
    views.flush()
    np.save(out / "poses.npy", poses)
    (out / "frames.json").write_text(json.dumps(dict(runs=names, size=args.size), indent=1) + "\n", encoding="utf8")
    if ortho is None:
        for name in ("map_photo.npy", "map_layers.npy", "map.json"):
            shutil.copyfile(Path(args.maps_from) / name, out / name)
    else:
        np.save(out / "map_photo.npy", ortho.picture)
        np.save(out / "map_layers.npy", semantic_map.semantic_map(ortho))
        (out / "map.json").write_text(json.dumps(dict(metres=ortho.metres, x0=ortho.x0, y0=ortho.y0, tile=geo.TILE, zoom=geo.ZOOM,
                                                      origin=geo.campus()["origin"], launch_ne=geo.LAUNCH_NE,
                                                      layers=semantic_map.LAYERS), indent=1) + "\n", encoding="utf8")
    print(f"{len(poses)} views from {len(runs)} flights")


def merge(args):
    """Built folders of the same map, one after the other: views, poses (run numbers moved on), frames.json."""
    out, parts = Path(args.out), [Path(p) for p in args.parts]
    out.mkdir(parents=True, exist_ok=True)
    views = [np.load(p / "views.npy", mmap_mode="r") for p in parts]
    poses = [np.load(p / "poses.npy") for p in parts]
    frames = [json.loads((p / "frames.json").read_text(encoding="utf8")) for p in parts]
    merged = np.lib.format.open_memmap(out / "views.npy", mode="w+", dtype=np.uint8,
                                       shape=(sum(len(v) for v in views),) + views[0].shape[1:])
    at, runs, rows = 0, [], []
    for v, p, f in zip(views, poses, frames):
        for start in range(0, len(v), 4000):
            merged[at + start:at + min(len(v), start + 4000)] = v[start:start + 4000]
        moved = p.copy()
        moved[:, 7] += len(runs)
        rows.append(moved)
        runs += f["runs"]
        at += len(v)
    merged.flush()
    np.save(out / "poses.npy", np.concatenate(rows))
    (out / "frames.json").write_text(json.dumps(dict(runs=runs, size=frames[0]["size"]), indent=1) + "\n", encoding="utf8")
    for name in ("map_photo.npy", "map_layers.npy", "map.json"):
        shutil.copyfile(parts[0] / name, out / name)
    print(f"{at} views from {len(runs)} flights")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    b = sub.add_parser("build")
    b.add_argument("out")
    b.add_argument("--size", type=int, default=160)
    b.add_argument("--workers", type=int, default=8)
    b.add_argument("--lowest", type=float, default=3., help="Leave out exposures below this altitude (the pad).")
    b.add_argument("--sources", nargs="+", help="Folders of recorded runs (default: the lakeside flights).")
    b.add_argument("--maps-from", help="Copy the maps of this built folder instead of drawing them.")
    m = sub.add_parser("merge")
    m.add_argument("out")
    m.add_argument("parts", nargs="+")
    args = parser.parse_args()
    {"build": build, "merge": merge}[args.command](args)
