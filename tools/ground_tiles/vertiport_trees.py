"""Fill the gaps between drone surveys using the mapped vegetation around each vertiport.

python tools/ground_tiles/vertiport_trees.py path/to/south-korea-261211.osm.pbf
Uses osmium, NumPy, Pillow, SciPy and AeroDT's built local DEM reader. Output is staged
under data/workspace/vegetation/ground_trees. Copy the site folders and merged index
to the shared tree layer after reviewing counts and verifying the kit is unchanged.
"""
import argparse
import json
import math
import re
import shutil
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import binary_dilation, binary_erosion

import building_fit
import make_trees
import tree_tiles
from ground_db import LANE_W, road_profile
from osm_extract import osmium

ROOT = building_fit.ROOT
WORK = ROOT / 'data/workspace/vegetation'
ASSETS = ROOT / 'models/visual_assets/environment/ground_trees'
# One distant tile, four intermediate and up to sixteen close tiles per port.
LEVELS = [(1440., 12., 'distant'), (720., 4., 'far'), (360., 0., 'near')]
HALF = 690


def collect(pbf, sites):
    """One streaming pass over the local extract. Keep multipolygon holes."""
    cells = {}
    features = {key: [] for key in sites}
    for key, (lon, lat) in sites.items():
        for i in range(int(lon * 20) - 1, int(lon * 20) + 2):
            for j in range(int(lat * 20) - 1, int(lat * 20) + 2):
                cells.setdefault((i, j), []).append(key)

    def append(lon, lat, kind, obj, geometry):
        for key in cells.get((int(lon * 20), int(lat * 20)), ()):
            x, y = sites[key]
            if abs(x - lon) < .04 and abs(y - lat) < .03:
                features[key].append([kind, obj.id, dict(obj.tags), geometry()])

    keys = ('natural', 'landuse', 'leisure', 'landcover', 'building', 'water',
            'amenity', 'highway', 'railway', 'waterway', 'barrier')
    for obj in osmium.FileProcessor(pbf).with_areas().with_filter(osmium.filter.KeyFilter(*keys)):
        if obj.is_node():
            if obj.tags.get('natural') == 'tree' and obj.location.valid():
                append(obj.location.lon, obj.location.lat, 'point', obj, lambda: [obj.location.lon, obj.location.lat])
        elif obj.is_way():
            if len(obj.nodes) < 2 or not obj.nodes[0].location.valid():
                continue
            if not (any(k in obj.tags for k in ('highway', 'railway', 'waterway')) or
                    obj.tags.get('natural') == 'tree_row' or obj.tags.get('barrier') == 'hedge'):
                continue
            append(obj.nodes[0].lon, obj.nodes[0].lat, 'line', obj,
                   lambda: [(n.lon, n.lat) for n in obj.nodes if n.location.valid()])
        elif obj.is_area():
            for ring in obj.outer_rings():
                if len(ring):
                    append(ring[0].lon, ring[0].lat, 'area', obj,
                           lambda: [[(n.lon, n.lat) for n in r] for r in [ring, *obj.inner_rings(ring)]])
    return features


def cover(origin, records):
    """Metre masks for mapped trees, woods, park edges and places to keep clear."""
    lon, lat = origin
    kx = 111320 * math.cos(math.radians(lat))
    maps = {k: Image.new('1', (2 * HALF, 2 * HALF)) for k in ('tree', 'hedge', 'wood', 'park', 'marsh', 'blocked')}
    draw = {k: ImageDraw.Draw(img) for k, img in maps.items()}

    def pixel(p):
        return HALF + (p[0] - lon) * kx, HALF - (p[1] - lat) * 110574

    for kind, _, tags, geom in records:
        if tags.get('location') == 'underground' or tags.get('tunnel') == 'yes':
            continue
        natural, land, leisure = (tags.get(key) for key in ('natural', 'landuse', 'leisure'))
        if kind == 'point':
            draw['tree'].point(pixel(geom), fill=1)
        elif kind == 'line':
            points = [pixel(p) for p in geom]
            road = tags.get('highway', '').replace('_link', '')
            if natural == 'tree_row' or tags.get('barrier') == 'hedge':
                draw['tree' if natural == 'tree_row' else 'hedge'].line(points, fill=1)
            else:
                width = road_profile(tags)['width'] if road in LANE_W else 6 if 'railway' in tags else 2
                draw['blocked'].line(points, fill=1, width=math.ceil(width))
        else:
            if ('building' in tags or 'water' in tags or 'highway' in tags or natural == 'water' or
                    tags.get('amenity') in ('parking', 'fountain') or land == 'construction' or
                    leisure in ('track', 'stadium', 'pitch', 'playground', 'swimming_pool')):
                layer = 'blocked'
            elif natural == 'wetland':
                layer = 'marsh'
            elif natural == 'wood' or land == 'forest':
                layer = 'wood'
            elif natural == 'scrub' or land == 'flowerbed':
                layer = 'hedge'
            elif leisure in ('garden', 'park') or land in ('grass', 'meadow', 'village_green') or natural == 'grassland':
                layer = 'park'
            else:
                continue
            for i, ring in enumerate(geom):
                draw[layer].polygon([pixel(p) for p in ring], fill=int(i == 0))
    # Reserve the station and its immediate approach even if it overlaps a mapped park.
    draw['blocked'].ellipse((HALF - 155, HALF - 155, HALF + 155, HALF + 155), fill=1)
    masks = {k: np.asarray(img) for k, img in maps.items()}
    masks['blocked'] = binary_dilation(masks['blocked'], iterations=2)
    # Reeds on the margin of mapped wetlands, never over mapped open water.
    marsh = masks['marsh']
    masks['marsh'] = marsh & ~binary_erosion(marsh, iterations=5, border_value=1)
    for k in ('tree', 'park', 'wood', 'hedge'):
        masks[k] = masks[k] & ~marsh
    return masks


def plant(key, origin, records, dem):
    """A deterministic, irregular stand. Keep shrub groups inside mapped vegetation."""
    masks = cover(origin, records)
    rng = np.random.default_rng(int(key[2:]))
    blocked = masks['blocked'].copy()
    plants = []

    def stand(x, y, kind, height, crown, dense=False):
        if x < 0 or y < 0 or x >= HALF * 2 or y >= HALF * 2 or blocked[y, x]:
            return
        e, n = int(x - HALF), int(HALF - y)
        plants.append(dict(id=f'{key}_{e}_{n}', east_m=e, north_m=n, kind=kind, forest=dense,
                           height_m=height, crown_m=crown, yaw_deg=rng.uniform(0, 360)))
        r = max(2, int(.7 * crown))
        blocked[max(0, y-r):y+r+1, max(0, x-r):x+r+1] = True

    for layer, area, limit in [('tree', 2, 140), ('wood', 78, 560), ('park', 320, 260),
                               ('hedge', 12, 110), ('marsh', 9, 350)]:
        valid = masks[layer] & ~blocked
        ys, xs = np.nonzero(valid)
        count = min(limit, math.ceil(len(xs) / area))
        for i in rng.choice(len(xs), size=count, replace=False):
            x, y = int(xs[i]), int(ys[i])
            if blocked[y, x]:
                continue
            if layer == 'marsh':
                if rng.random() < .22:
                    stand(x, y, 'shrub', rng.uniform(.65, 1.15), 1.75, True)
                else:
                    stand(x, y, 'grass', rng.uniform(.8, 1.7), 1.6)
                    plants[-1]['variant'] = 3
            elif layer != 'hedge':
                kind = ('ginkgo' if layer == 'tree' else 'pine' if rng.random() < .2 else 'broadleaf')
                height = rng.uniform(5., 13.)
                crown = height * rng.uniform(.45, .60) if kind == 'ginkgo' else height * rng.uniform(.65, .90)
                distance = math.hypot(x-HALF, y-HALF)
                stand(x, y, kind, height, crown, distance > (225 if layer == 'wood' else 320))
            else:
                stand(x, y, 'shrub', rng.uniform(.8, 1.8), 2.2)
            if layer == 'park' or layer == 'wood' and rng.random() < .23:
                angle = rng.uniform(0, math.tau)
                for a in (angle, angle + .59, angle + 1.1):
                    px, py = int(x + 6 * math.sin(a)), int(y + 6 * math.cos(a))
                    if 0 <= px < 2 * HALF and 0 <= py < 2 * HALF and valid[py, px]:
                        stand(px, py, 'shrub', rng.uniform(.85, 1.9), rng.uniform(1.7, 3.1),
                              math.hypot(px-HALF, py-HALF) > 220)
    if not plants:
        return []
    lon, lat = origin
    lons = lon + np.array([p['east_m'] for p in plants]) / (111320 * math.cos(math.radians(lat)))
    lats = lat + np.array([p['north_m'] for p in plants]) / 110574
    ground = building_fit.rendered_ground(dem, lons, lats)
    if not np.isfinite(ground).all():
        raise ValueError(f'Missing elevation at {key}')
    for p, x, y, z in zip(plants, lons, lats, ground):
        p.update(lon=x, lat=y, ground_h=z)
    return plants


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('pbf')
    args = parser.parse_args()
    ports = json.loads((ROOT / 'data/workspace/simulation/vertiports.json').read_text(encoding='utf8'))['vertiports']
    sites = {p['id'].lower(): (p['longitude'], p['latitude']) for p in ports}
    if any(not re.fullmatch(r'vp[0-9]+', key) for key in sites):
        raise ValueError('Expected numeric vertiport ids')
    features = collect(args.pbf, sites)
    kit = WORK / 'kit'
    (kit / 'textures').mkdir(parents=True, exist_ok=True)
    shutil.copy(ASSETS / 'shared/textures/atlas.png', kit / 'textures')
    make_trees.write_kit(kit)
    out = WORK / 'ground_trees'
    out.mkdir(exist_ok=True)
    shutil.copy(ASSETS / 'index.json', out)
    dem = building_fit.LocalDem(ROOT / 'data/workspace/terrain/fabdem_v1_2/package')
    for key, center in sites.items():
        if key == 'vp011':  # Within 15 metres of the more detailed Gwangnaru survey.
            continue
        trees = plant(key, center, features[key], dem)
        if not trees:
            print(key, 'no mapped vegetation')
            continue
        credit = '(c) OpenStreetMap contributors (ODbL 1.0), simulated planting, Poly Haven CC0 bark'
        (WORK / 'trees3d.json').write_text(json.dumps(dict(origin=center, trees=trees, credit=credit)), encoding='utf8')
        tree_tiles.main(WORK, kit, out / key, levels=LEVELS)
    dem.close()


if __name__ == '__main__':
    main()
