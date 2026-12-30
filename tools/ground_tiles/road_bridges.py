"""Fit missing Gyeongbu decks and three surveyed river crossings to the local DEM."""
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
from build_places import Ground  # noqa: E402
from build_street_lights import REGIONS, Frame, road_segments  # noqa: E402
from building_fit import LocalDem, rendered_ground  # noqa: E402
from tree_tiles import ecef, enu_frame, tree_glb  # noqa: E402
import river_crossings  # noqa: E402

DEST = ROOT / "models/visual_assets/environment/road_bridges"
# Ordered incoming road, bridge, outgoing road. No generic elevated-road fill.
CROSSING = ((59054160, 59054156, 59054157), (59054163, 59054158, 59054159))
APPROACH = 105.
RISE = 6.4
STRIPE = .15
DASH = 10.
PERIOD = 20.
EDGE = .45
# The concrete foot of the parapet extends 44 cm onto the deck. Leave
# enough room for the entire shoulder stripe on the horizontal surface.
SHOULDER = .52
SIZE = 512
ACROSS = 28.  # texels per metre across the carriageway
CENTRE_ROW = 192


def read_crossing(pbf):
    import osmium as osm
    ids = {key for road in CROSSING for key in road} | river_crossings.IDS
    ways = (osm.FileProcessor(str(pbf)).with_locations()
            .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
            .with_filter(osm.filter.IdFilter(list(ids))))
    return {way.id: ([(n.lon, n.lat) for n in way.nodes], dict(way.tags)) for way in ways}


def lane_profile(ways):
    """Both spans and all four approaches must agree to share the same UV layout."""
    profiles = set()
    for route in CROSSING:
        for key in route:
            tags = ways[key][1]
            spec = pavement(tags)
            if not spec or not spec[0].one_way or spec[0].reverse:
                raise ValueError("Recheck the travel direction")
            # The conditional tag has an extra field. Take only its explicit
            # designation of the median-side lane. Count lanes from lanes=*.
            bus = tags.get("bus:lanes:conditional", "").startswith("designated|")
            profiles.add((spec[0].lanes, spec[1] / 8., bus))
    if len(profiles) != 1:
        raise ValueError("Different lane layouts at the bridge joins")
    lanes, half, bus = profiles.pop()
    if lanes < 2 or (half - SHOULDER) * ACROSS > CENTRE_ROW - 8:
        raise ValueError("Recheck the bridge texture extent")
    return lanes, half, bus


def deck_texture(stone, lanes, half, bus):
    """One repeating material for the road and the existing concrete faces."""
    y, x = np.indices((SIZE, SIZE))
    along = (x + .5) * PERIOD / SIZE
    left = (y + .5 - CENTRE_ROW) / ACROSS
    gravel = np.tile(np.frombuffer(stone, np.uint8).reshape(256, 256), (2, 2)).astype(float) - 127.5
    # The upper three quarters contain the asphalt. Wheel paths are slightly
    # darker than the rough, less trafficked aggregate between the tyres.
    width = 2 * (half - EDGE) / lanes
    offset = abs((left + half - EDGE) % width - width / 2)
    rubber = np.exp(-((offset - .86) / .24)**2)
    base = 115 + gravel * .67 - 7 * rubber
    pixels = base[:, :, None] + [-1., 0., 3.]
    rng = np.random.default_rng(59054156)
    # Edge abrasion, patchy fading and occasional missing paint on coarse stone.
    wear = np.clip(.98 + gravel * .004 + rng.normal(0., .045, x.shape), .65, 1.)
    wear[rng.random(x.shape) < .034] *= .24
    abrasion = rng.normal(0., .007, x.shape)
    for i in range(lanes + 1):
        shoulder = i in (0, lanes)
        reserved = bus and i == lanes - 1
        lateral = (i - lanes / 2) * width
        if shoulder:
            lateral = np.sign(lateral) * (half - SHOULDER)
        coverage = np.clip(.5 + (STRIPE / 2 - abs(left - lateral) + abrasion) * ACROSS, 0., 1.)
        if not shoulder and not reserved:
            coverage *= along < DASH
        paint = np.array([33., 147., 251.] if reserved else [247., 244., 224.])
        pixels += (coverage * wear)[:, :, None] * (paint - pixels)
    # Keep a separate unpainted strip for parapets, abutments and soffits.
    pixels[384:] = (gravel[384:] + 190.5)[:, :, None]
    image = io.BytesIO()
    Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8)).save(image, "JPEG", quality=90, subsampling=0)
    return image.getvalue()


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


def paint_offset(ways, route, centre, midpoint, at, length):
    """Match the ground marking shader's quarter-metre centreline through both ramps."""
    lon, lat, *_ = REGIONS["capital"]
    frame = Frame(lon, lat)
    world = midpoint @ enu_frame(*centre) + ecef(*centre, 0.)
    xy = ((world - ecef(lon, lat, 0.)) @ np.asarray(enu_frame(lon, lat)).T)[:, :2]
    offset = np.zeros_like(at)
    for way, mask in ((route[0], at <= 0.), (route[2], at >= length)):
        line, tags = ways[way]
        segments = list(road_segments([frame.local(*p) for p in line], pavement(tags)[0]))
        points = np.asarray([segments[0][:2]] + [s[2:4] for s in segments])
        grid = np.rint(points * 4) / 4
        vector = np.diff(grid, axis=0)
        size = np.linalg.norm(vector, axis=1)
        axis = vector / size[:, None]
        delta = xy[mask, None] - grid[:-1]
        along = np.clip((delta * axis).sum(axis=2), 0., size)
        nearest = np.linalg.norm(delta - along[:, :, None] * axis, axis=2).argmin(axis=1)
        left = axis[:, ::-1] * [-1., 1.]
        offset[mask] = (delta[np.arange(len(nearest)), nearest] * left[nearest]).sum(axis=1)
    ramps = (at <= 0.) | (at >= length)
    return np.interp(at, at[ramps], offset[ramps])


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
    columns = quads % n
    station = at[quads // n]
    road = ((columns >= 8) & (columns < n - 8)).all(axis=1)
    uv = np.empty((*quads.shape, 2))
    uv[:, :, 0] = station / 6.
    uv[:, :, 1] = .765
    depth = np.linalg.norm(xyz[:, [2, 3]] - xyz[:, [1, 0]], axis=2)
    uv[:, 2:, 1] += np.minimum(.22, depth * .055)
    # Station zero is the first mapped bridge node. One painted length of
    # phase there matches the ground network at both 105 m approach ends.
    uv[road, :, 0] = (station[road] + DASH) / PERIOD
    offset = paint_offset(ways, route, centre, enu[:, n // 2], at, length)
    lateral = profile[columns[road], 0]
    # Anchor the shoulder to the actual parapet. Move only the asphalt UVs,
    # tapering across the strip just before the drainage channel.
    adjust = np.clip((half - .78 - abs(lateral)) / .26, 0., 1.)
    lateral += adjust * offset[quads[road] // n]
    uv[road, :, 1] = (CENTRE_ROW + lateral * ACROSS) / SIZE
    color = np.ones((len(quads), 4, 4))
    color[~road, :, :3] = profile[columns[~road], 2, None]
    color[road, :, :3] = (.97 + .03 * np.sin(station[road] * .13))[:, :, None]
    joints = np.minimum(abs(at), abs(at-length)) < .01
    color[joints[quads // n], :3] *= .17
    arrays = dict(position=xyz.reshape(-1, 3), normal=normal.repeat(4, axis=0), color=color.reshape(-1, 4),
                  uv=uv.reshape(-1, 2),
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
    lanes, half, bus = lane_profile(ways)
    palette = {"deck": {"image": deck_texture(stone, lanes, half, bus), "mime": "image/jpeg", "wrap": 10497,
                        "roughness": .92, "mask": False}}
    nodes, bounds, lengths = [], [], []
    for route in CROSSING:
        arrays, enu, length = deck(ways, route, centre, dem)
        nodes.append({"name": f"gyeongbu_{route[1]}", "parts": [(arrays, "deck", [1., 1., 1.])]})
        bounds.append(enu)
        lengths.append(length)
    entry = write_site(dest / "vp013", centre, nodes, palette, bounds, lengths)
    entry.update(bridges=[r[1] for r in CROSSING], lanes_per_direction=lanes)
    records = {"vp013": entry}
    # At the Olympic-daero join the rendered bank is 5 m below the raw
    # DEM. Sample the pages' own triangulated tiles, including the banks.
    ground = Ground(ROOT, workspace=workspace)
    frame = Frame(*REGIONS["capital"][:2])
    palette = {"deck": river_crossings.texture(stone)}
    for key, spans in river_crossings.SPANS.items():
        place = next(p for p in places["vertiports"] if p["id"].lower() == key)
        centre = np.asarray([place["longitude"], place["latitude"]])
        nodes, bounds, lengths, traffic = [], [], [], []
        for spec in spans:
            crossing = river_crossings.Crossing(spec, ways, centre, ground)
            arrays, enu = crossing.draw()
            nodes.append({"name": spec.name, "parts": [(arrays, "deck", [1., 1., 1.])]})
            bounds.append(enu)
            lengths.append(crossing.end-crossing.start)
            traffic.extend(crossing.traffic(ways, frame))
        entry = write_site(dest / key, centre, nodes, palette, bounds, lengths)
        entry.update(replaces_deck=True, bridges=[i for span in spans for i in span.pair], traffic=traffic)
        records[key] = entry
    dem.close()
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    index = {"attribution": "© OpenStreetMap contributors via Geofabrik", "license": "https://opendatacommons.org/licenses/odbl/1-0/",
             "source": pbf.name, "source_sha256": digest, "radius_m": 850, "places": records,
             "description": "Gyeongbu Expressway above Saimdang-ro, Seoul Bridge and the Olympic-ro and Bongeunsa-ro crossings of Tancheon. "
                            "Mapped alignments, estimated approach grades, sections and paint fitted to FABDEM.",
             "texture": "Poly Haven asphalt_04 (CC0)"}
    (dest / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def write_site(folder, centre, nodes, palette, bounds, lengths):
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
    return dict(center=centre.tolist(), version=version, length_m=round(sum(lengths)),
                triangles=sum(len(n["parts"][0][0]["index"]) // 3 for n in nodes))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--workspace", type=Path, default=ROOT / "data/workspace")
    cli.add_argument("--dest", type=Path, default=DEST)
    build(**vars(cli.parse_args()))
