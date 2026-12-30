"""Bake raised kerbs and block paving from the daylight road map, on the local DEM.

Run from the repository root with numpy, Pillow, osmium and shapely >= 2.1.
python tools/ground_tiles/road_curbs.py data/workspace/datasets/night_roads/<map>.osm.pbf
"""
import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
import shapely as sp
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
sys.path.insert(0, str(ROOT / "tools/ground_tiles"))
from build_road_pavement import PAVED_CLASSES, pavement  # noqa: E402
import jamsil_roads  # noqa: E402
from building_fit import LocalDem, rendered_ground  # noqa: E402
from tree_tiles import ecef, enu_frame, tree_glb  # noqa: E402

DEST = ROOT / "models/visual_assets/environment/road_curbs"
RADIUS = 540
# Distances from the carriageway edge, rise, UV strip and ambient contact shade.
PROFILE = np.array([[-.15, -.23, .01, .30], [-.15, .12, .115, .71], [-.12, .155, .14, 1.],
                    [.04, .155, .21, .98], [.052, .143, .24, .70], [.08, .143, .26, .89],
                    [1.58, .123, .97, .97], [1.58, -.23, .99, .36]])


def paving(path):
    """3 m of staggered pavers, granite kerb and recessed joints. U repeats along the street."""
    y, x = np.indices((256, 512))
    rng = np.random.default_rng(712)
    brick = y >= 64
    row = np.maximum(0, (y - 64) // 32)
    s = (x + row % 2 * 32) % 512
    seam = np.where(brick, (s % 64 < 2) | (y % 32 < 2), (x % 128 < 2) | (y > 56))
    bevel = np.where(brick, (s % 64 == 2) | (y % 32 == 2), x % 128 == 2)
    blocks = rng.normal(0, 8, size=(6, 8))[row, s // 64]
    tone = np.where(brick, 155 + blocks, 188 + (x // 128) * 3)
    tone += rng.normal(0, 10, size=x.shape) - seam * 45 + bevel * 12
    rgb = tone[..., None] + np.where(brick[..., None], [5., 1., -4.], [-2., 0., 1.])
    Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).save(path, quality=88)


def sides(tags):
    """OSM direction is significant for divided roads. Never infer a walk on a median."""
    kind = tags["highway"]
    default = "both" if kind in {"primary", "secondary", "tertiary"} else "no"
    if tags.get("oneway") in {"yes", "1", "true", "-1"}:
        default = "no" if default == "no" else "left" if tags["oneway"] == "-1" else "right"
    walk = tags.get("sidewalk", default)
    return tuple(sign for side, sign in (("left", 1), ("right", -1))
                 if tags.get("sidewalk:" + side, tags.get("sidewalk:both",
                             "yes" if walk in {side, "yes", "both", "separate"} else "no")) in {"yes", "separate"})


def outlines(roads, clip):
    """Cut every side street out of the curb, including driveways too small for their own sidewalk."""
    ground, walks = [], []
    for line, half, edges in roads:
        ground.append(line.buffer(half, quad_segs=4))
        for side in edges:
            # Flat ends on the side masks prevent capping dead ends and tunnel portals.
            walks.append(line.buffer(side * (half + .25), single_sided=True, quad_segs=4))
    if not walks:
        return []
    # Closing removes slivers between paired carriageways, rounds inside corners.
    area = sp.union_all(ground).buffer(1.65, quad_segs=4).buffer(-1.65, quad_segs=4)
    edges = sp.orient_polygons(area, exterior_cw=True).boundary
    mask = sp.union_all(walks).intersection(clip)
    pieces = edges.intersection(mask)
    # Retain direction: the road is to the right of every line.
    merged = sp.line_merge(pieces, directed=True)
    return [part.simplify(.06).segmentize(4.) for part in sp.get_parts(merged)
            if part.geom_type == "LineString" and part.length >= 4.]


def strip(line):
    points = np.asarray(line.coords)
    diff = np.diff(points, axis=0)
    length = np.linalg.norm(diff, axis=1)
    out = diff[:, ::-1] * [-1, 1] / np.maximum(length[:, None], 1e-8)
    before, after = out[np.r_[0, :len(out)]], out[np.r_[:len(out), -1]]
    if line.is_ring:
        before[0], after[-1] = out[-1], out[0]
    bisector = (before + after) / np.maximum(.85, 1 + (before * after).sum(axis=1))[:, None]
    xy = points[:, None, :] + bisector[:, None, :] * PROFILE[None, :, 0, None]
    uv = np.empty_like(xy)
    uv[:, :, 0] = np.r_[0., length.cumsum()][:, None] / 3
    uv[:, :, 1] = PROFILE[:, 2]
    n = len(PROFILE)
    base = np.arange((len(points) - 1) * n).reshape(-1, n)[:, :-1].reshape(-1, 1)
    return xy.reshape(-1, 2), uv.reshape(-1, 2), (base + [0, n, 1, 1, n, n+1]).reshape(-1, 3)


def mesh(lines, centre, scale, dem):
    xy, uv, idx, count = [], [], [], 0
    for line in lines:
        p, tex, faces = strip(line)
        xy.append(p)
        uv.append(tex)
        idx.append(faces + count)
        count += len(p)
    lon, lat = (np.concatenate(xy) / scale + centre).T
    height = rendered_ground(dem, lon, lat) + np.resize(PROFILE[:, 1], count)
    if not np.isfinite(height).all():
        raise ValueError(f"No DEM coverage at {centre}")
    basis = np.stack(enu_frame(*centre))
    origin = ecef(*centre, 0.)
    enu = (ecef(lon, lat, height) - origin) @ basis.T
    xyz = enu[:, [0, 2, 1]] * [1, 1, -1]
    indices = np.concatenate(idx)
    a, b, c = xyz[indices.T]
    normals = np.cross(b-a, c-a)
    norm = np.linalg.norm(normals, axis=1)
    # Skip triangles folded back over themselves on the inside of a sharp bend.
    keep = (norm > 1e-7) & (normals[:, 1] >= -.25 * norm)
    indices = indices[keep]
    normal = np.zeros_like(xyz)
    for corner in indices.T:
        np.add.at(normal, corner, normals[keep] / norm[keep, None])
    size = np.linalg.norm(normal, axis=1)
    normal[size < 1e-6] = [0., 1., 0.]
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    color = np.ones((count, 4))
    color[:, :3] *= np.resize(PROFILE[:, 3], count)[:, None]
    return dict(position=xyz, normal=normal, color=color, uv=np.concatenate(uv), index=indices.ravel()), enu


def sites(pbf):
    import osmium as osm
    source = ROOT / "data/simulation/examples/seoul_uam/vertiports.json"
    places = [v for v in json.loads(source.read_text(encoding="utf8"))["vertiports"] if v["group"] == "수도권"]
    centres = np.asarray([(v["longitude"], v["latitude"]) for v in places])
    scales = np.column_stack((111320 * np.cos(np.radians(centres[:, 1])), np.full(len(places), 110980.)))
    roads = [[] for _ in places]
    ways = (osm.FileProcessor(str(pbf)).with_locations()
            .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
            .with_filter(osm.filter.TagFilter(*[("highway", k) for k in sorted(PAVED_CLASSES)])))
    for way in ways:
        if len(way.nodes) < 2 or not way.nodes[0].location.valid():
            continue
        if not (126 < way.nodes[0].lon < 128 and 37 < way.nodes[0].lat < 38):
            continue
        if any(not n.location.valid() for n in way.nodes):
            continue
        points = np.asarray([(n.lon, n.lat) for n in way.nodes])
        hit = np.flatnonzero(((points.min(axis=0) - centres) * scales < RADIUS + 35).all(axis=1)
                             & ((centres - points.max(axis=0)) * scales < RADIUS + 35).all(axis=1))
        if not len(hit):
            continue
        if way.id == jamsil_roads.REALIGNED:
            continue
        spec = pavement(way.tags)
        if not spec:
            continue
        # A mapped bridge can meet its approach at an angle. Trim the
        # pavement with the actual span to avoid a lip across the joint.
        crossing = way.id in (471814499, 471814501, 46619258, 1096256576, 453143060, 453143057)
        if spec[0].bridge and not crossing:
            continue
        for i in hit:
            line = sp.LineString((points - centres[i]) * scales[i])
            if line.length > .1 and line.distance(sp.Point(0, 0)) < RADIUS + 30:
                walk = (1,) if way.id in jamsil_roads.PARKING_SIDE else sides(way.tags)
                roads[i].append((line, spec[1] / 8., () if crossing else walk))
    for place, centre, scale, district in zip(places, centres, scales, roads):
        if place["id"] == "VP002":
            for street in jamsil_roads.STREETS:
                points = np.asarray(street.path) / jamsil_roads.SCALE + jamsil_roads.ORIGIN
                district.append((sp.LineString((points - centre) * scale), street.width / 2, street.walks))
        yield place, centre, scale, district


def build(pbf, workspace, dest):
    dem = LocalDem(workspace / "terrain/fabdem_v1_2/package")
    dest.mkdir(parents=True, exist_ok=True)
    paving(dest / "paving.jpg")
    atlas = (dest / "paving.jpg").read_bytes()
    palette = {"granite": {"image": "paving.jpg", "wrap": 10497, "roughness": .9, "mask": False}}
    index = {"attribution": "© OpenStreetMap contributors via Geofabrik", "license": "https://opendatacommons.org/licenses/odbl/1-0/",
             "source": pbf.name, "radius_m": RADIUS, "description": "Estimated sidewalks from mapped streets. DEM-fitted visual detail.",
             "places": {}}
    with pbf.open("rb") as stream:
        index["source_sha256"] = hashlib.file_digest(stream, "sha256").hexdigest()
    for place, centre, scale, roads in sites(pbf):
        key = place["id"].lower()
        lines = outlines(roads, sp.Point(0, 0).buffer(RADIUS).difference(sp.Point(0, 0).buffer(125)))
        if not lines:
            print(key, "no eligible street")
            continue
        folder = dest / key
        folder.mkdir(exist_ok=True)
        arrays, enu = mesh(lines, centre, scale, dem)
        tile = folder / "curbs.glb"
        tree_glb.glb([dict(name="sidewalk", parts=[(arrays, "granite", [1., 1., 1.])])], "../", tile, palette=palette)
        version = hashlib.sha256(tile.read_bytes() + atlas).hexdigest()[:12]
        low, high = enu.min(axis=0), enu.max(axis=0)
        box = [*((low + high) / 2), *np.diag((high - low) / 2 + .1).ravel()]
        origin = ecef(*centre, 0)
        transform = np.eye(4)
        transform[:3, :3] = enu_frame(*centre)
        transform[3, :3] = origin
        root = {"boundingVolume": {"box": box}, "transform": transform.ravel().tolist(), "geometricError": 0,
                "refine": "REPLACE", "content": {"uri": "curbs.glb?v=" + version}}
        doc = {"asset": {"version": "1.1"}, "geometricError": 100, "root": root}
        (folder / "tileset.json").write_text(json.dumps(doc, indent=2) + "\n", encoding="utf8")
        entry = dict(center=centre.tolist(), version=version, length_m=round(sum(s.length for s in lines)), triangles=len(arrays["index"]) // 3)
        print(key, entry, "sample lon lat", lines[0].interpolate(.5, normalized=True).coords[0] / scale + centre, flush=True)
        index["places"][key] = entry
    (dest / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--workspace", type=Path, default=ROOT / "data/workspace")
    cli.add_argument("--dest", type=Path, default=DEST)
    build(**vars(cli.parse_args()))
