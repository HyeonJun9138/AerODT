"""Fit the two mapped Gyeongbu Expressway decks over Saimdang-ro to the local DEM.

These two spans were absent in the VWorld scene used at VP013. Heights and
sections are visual estimates. Other bridges retain the provider's geometry.
"""
import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
sys.path.insert(0, str(ROOT / "tools/ground_tiles"))
from build_road_pavement import pavement  # noqa: E402
from building_fit import LocalDem, rendered_ground  # noqa: E402
from tree_tiles import ecef, enu_frame, tree_glb  # noqa: E402

DEST = ROOT / "models/visual_assets/environment/road_bridges"
# Ordered incoming road, bridge, outgoing road. No generic elevated-road fill.
CROSSING = ((59054160, 59054156, 59054157), (59054163, 59054158, 59054159))
APPROACH = 105.
RISE = 6.4


def read_crossing(pbf):
    import osmium as osm
    ids = {key for road in CROSSING for key in road}
    ways = (osm.FileProcessor(str(pbf)).with_locations()
            .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
            .with_filter(osm.filter.IdFilter(list(ids))))
    return {way.id: ([(n.lon, n.lat) for n in way.nodes], dict(way.tags)) for way in ways}


def alignment(ways, route, centre, scale):
    before, span, after = (ways[k] for k in route)
    if before[0][-1] != span[0][0] or span[0][-1] != after[0][0]:
        raise ValueError("The mapped crossing has changed")
    for way, bridge in ((before, False), (span, True), (after, False)):
        spec = pavement(way[1])
        if not spec or spec[0].bridge != bridge or way[1].get("highway") != "trunk":
            raise ValueError("Unexpected highway profile")
    points = before[0][:-1] + span[0] + after[0][1:]
    xy = (np.asarray(points) - centre) * scale
    stations = np.r_[0., np.linalg.norm(np.diff(xy, axis=0), axis=1).cumsum()]
    stations -= stations[len(before[0]) - 1]
    length = stations[len(before[0]) + len(span[0]) - 2]
    if not (35 < length < 45 and stations[0] < -APPROACH and stations[-1] > length + APPROACH):
        raise ValueError("Recheck the extent of the approaches")
    # Include bearings and a pair of narrow expansion joints at each abutment.
    at = np.r_[np.linspace(-APPROACH, -.15, 43), 0., .15, np.linspace(2., length - 2., 15),
               length - .15, length, np.linspace(length + .15, length + APPROACH, 43)]
    path = np.column_stack([np.interp(at, stations, p) for p in xy.T])
    direction = np.gradient(path, at, axis=0)
    left = direction[:, ::-1] * [-1., 1.] / np.linalg.norm(direction, axis=1)[:, None]
    return at, path, left, length, pavement(span[1])[1] / 8.


def deck(ways, route, centre, dem):
    scale = [111320 * np.cos(np.radians(centre[1])), 110980.]
    at, path, left, length, half = alignment(ways, route, centre, scale)
    # Rise, slab, parapet, battered face, drainage seam, asphalt. Mirrored
    # either side. Sharp creases use independent vertices for each face.
    edge = np.array([[half, -1.27, .31], [half, -.16, .49], [half + .08, -.10, .62],
                     [half + .08, .87, .62], [half + .03, .94, .78], [half - .18, .94, .87],
                     [half - .26, .37, .58], [half - .42, .17, .65], [half - .44, .005, .49],
                     [half - .72, .005, .58], [half - .78, .00, .14],
                     [half - .86, .00, .62], [half - .97, .00, .67], [half - 1.04, .00, .32]])
    profile = np.vstack((edge * [-1., 1., 1.], [0., .03, .35], edge[::-1]))
    xy = path[:, None] + profile[None, :, :1] * left[:, None]
    lon, lat = (xy / scale + centre).transpose(2, 0, 1)
    ground = rendered_ground(dem, lon, lat)
    if not np.isfinite(ground).all():
        raise ValueError("No terrain at the crossing")
    span = (at >= 0.) & (at <= length)
    level = np.max(ground[span]) + RISE
    dist = np.maximum(0., np.maximum(-at, at - length))
    blend = np.clip(1. - dist / APPROACH, 0., 1.)[:, None]
    blend = blend * blend * (3. - 2. * blend)
    top = ground + .08 + (level - ground - .08) * blend
    z = top + profile[None, :, 1] * np.clip((APPROACH - dist[:, None]) / 8., .08, 1.)
    # Retaining walls come down to the terrain on both approaches. Keep the
    # underside of the actual span open over the entire lower street.
    ramps = np.flatnonzero(~span)
    z[ramps[:, None], [0, -1]] = ground[ramps[:, None], [0, -1]] - .4
    enu = (ecef(lon, lat, z) - ecef(*centre, 0.)) @ np.asarray(enu_frame(*centre)).T
    n = len(profile)
    rows = np.arange(len(at))[:, None] * n
    start = (rows[:-1] + np.arange(n - 1)).ravel()[:, None]
    quads = start + [0, n, n+1, 1]
    # Close the underside and the two vertical abutment walls.
    soffit = rows[:-1] + [n-1, 2*n-1, n, 0]
    quads = np.concatenate([quads, soffit])
    xyz = enu.reshape(-1, 3)[quads][:, :, [0, 2, 1]] * [1., 1., -1.]
    normal = np.cross(xyz[:, 1] - xyz[:, 0], xyz[:, 3] - xyz[:, 0])
    if np.any(np.linalg.norm(normal, axis=1) < 1e-7):
        raise ValueError("Degenerate deck face")
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    uv = np.zeros_like(xy)
    uv[:, :, 0] = at[:, None] / 6.
    uv[:, 1:, 1] = np.linalg.norm(np.diff(profile[:, :2], axis=0), axis=1).cumsum() / 6.
    # Retaining wall height varies along the approach.
    uv[:, 0, 1] = uv[:, 1, 1] - (z[:, 1] - z[:, 0]) / 6.
    uv[:, -1, 1] = uv[:, -2, 1] + (z[:, -2] - z[:, -1]) / 6.
    color = np.ones((len(quads), 4, 4))
    color[:, :, :3] = profile[quads % n, 2, None]
    # Sun-faded shoulder strip at either parapet. No painted lane dividers.
    strip = np.isin(quads % n, [11, 12, n-12, n-13])
    wear = .55 + .45 * np.minimum(1., (APPROACH - dist) / 18.)
    color[strip, :3] *= wear[quads // n][strip, None]
    joints = np.minimum(abs(at), abs(at-length)) < .01
    color[joints[quads // n], :3] *= .17
    arrays = dict(position=xyz.reshape(-1, 3), normal=normal.repeat(4, axis=0), color=color.reshape(-1, 4),
                  uv=uv.reshape(-1, 2)[quads].reshape(-1, 2),
                  index=(np.arange(len(quads))[:, None]*4 + [0, 1, 2, 0, 2, 3]).ravel())
    return arrays, enu.reshape(-1, 3), length


def build(pbf, workspace, dest):
    dem = LocalDem(workspace / "terrain/fabdem_v1_2/package")
    ways = read_crossing(pbf)
    places = json.loads((ROOT / "data/simulation/examples/seoul_uam/vertiports.json").read_bytes())
    place = next(p for p in places["vertiports"] if p["id"] == "VP013")
    centre = np.asarray([place["longitude"], place["latitude"]])
    # Reuse the same CC0 asphalt aggregate as the adjacent draped pavement.
    stone = (DEST.parent / "street_lights/road_stone.bin").read_bytes()
    image = io.BytesIO()
    # A common aggregate map, with the concrete and asphalt albedos supplied
    # by the per-vertex colours. Preserve the pale concrete highlights.
    texture = Image.frombytes("L", (256, 256), stone).point(lambda x: x + 63)
    texture.convert("RGB").save(image, "JPEG", quality=90)
    palette = {"deck": {"image": image.getvalue(), "mime": "image/jpeg", "wrap": 10497,
                        "roughness": .92, "mask": False}}
    nodes, bounds, lengths = [], [], []
    for route in CROSSING:
        arrays, enu, length = deck(ways, route, centre, dem)
        nodes.append({"name": f"gyeongbu_{route[1]}", "parts": [(arrays, "deck", [1., 1., 1.])]})
        bounds.append(enu)
        lengths.append(length)
    folder = dest / "vp013"
    folder.mkdir(parents=True, exist_ok=True)
    tile = folder / "bridges.glb"
    tree_glb.glb(nodes, "", tile, palette=palette)
    version = hashlib.sha256(tile.read_bytes()).hexdigest()[:12]
    points = np.concatenate(bounds)
    low, high = points.min(axis=0), points.max(axis=0)
    box = [*((low + high) / 2), *np.diag((high - low) / 2 + .1).ravel()]
    transform = np.eye(4)
    transform[:3, :3] = enu_frame(*centre)
    transform[3, :3] = ecef(*centre, 0)
    root = {"boundingVolume": {"box": box}, "transform": transform.ravel().tolist(), "geometricError": 0,
            "refine": "REPLACE", "content": {"uri": "bridges.glb?v=" + version}}
    doc = {"asset": {"version": "1.1"}, "geometricError": 100, "root": root}
    (folder / "tileset.json").write_text(json.dumps(doc, indent=2) + "\n", encoding="utf8")
    entry = dict(center=centre.tolist(), version=version, length_m=round(sum(lengths)),
                 bridges=[r[1] for r in CROSSING],
                 triangles=sum(len(n["parts"][0][0]["index"]) // 3 for n in nodes))
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    index = {"attribution": "© OpenStreetMap contributors via Geofabrik", "license": "https://opendatacommons.org/licenses/odbl/1-0/",
             "source": pbf.name, "source_sha256": digest, "radius_m": 540, "places": {"vp013": entry},
             "description": "Gyeongbu Expressway above Saimdang-ro. Estimated deck sections and heights fitted to FABDEM.",
             "texture": "Poly Haven asphalt_04 (CC0)"}
    (dest / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--workspace", type=Path, default=ROOT / "data/workspace")
    cli.add_argument("--dest", type=Path, default=DEST)
    build(**vars(cli.parse_args()))
