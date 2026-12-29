"""Generate the ground-level road barriers near the Seoul area vertiports.

Run python tools/ground_tiles/road_barriers.py path/to/south-korea-261211.osm.pbf
with osmium, Shapely 2, NumPy, Pillow and the local terrain reader installed.
The inputs are OSM barrier lines, the existing RL01 paved streets, and the
same level-14 bare-earth heights used by the tree tiles. Visual models only.
"""

import argparse
import hashlib
import json
import math
import struct
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
sys.path.insert(0, str(ROOT / 'tools/ground_tiles'))
from build_street_lights import Frame, CELL

ASSETS = ROOT / 'models/visual_assets/environment'
STREETS = ASSETS / 'street_lights'
RADIUS = 1400
CLEARANCE = 165
PANEL = {'guard_rail': 3.0, 'railing': 2.0, 'fence': 2.4, 'mesh': 2.4}
HEIGHT = {'guard_rail': 0.81, 'railing': 1.12, 'fence': 1.32, 'mesh': 1.68}


def barrier_kind(tags):
    """Keep metal and generic fence lines. Never turn a wall or bridge into street furniture."""
    if (
        tags.get('layer', '0') != '0'
        or tags.get('level', '0') != '0'
        or any(tags.get(k, 'no') not in ('no', 'false', '0') for k in ('bridge', 'tunnel', 'covered', 'indoor'))
        or tags.get('location') in ('underground', 'indoor')
        or tags.get('access') == 'private'
        or tags.get('material') not in (None, 'metal', 'steel', 'aluminium', 'iron')
    ):
        return None
    kind = tags.get('barrier')
    if kind in ('guard_rail', 'railing'):
        return kind
    if kind == 'fence':
        return {
            None: 'fence',
            'railing': 'railing',
            'metal': 'fence',
            'steel': 'fence',
            'bars': 'fence',
            'chain_link': 'mesh',
            'wire': 'mesh',
        }.get(tags.get('fence_type'))
    return None


def pavement(data, sites):
    """Read only nearby blocks of the RL01 street layer, in its own shared ENU plane."""
    magic, cols, rows, _, lon, lat = struct.unpack_from('<4sIIIdd', data)
    if magic != b'RL01':
        raise ValueError('Expected RL01 pavement')
    frame = Frame(lon, lat)
    offsets = struct.unpack_from(f'<{cols * rows + 1}I', data, 32)
    start = 32 + 4 * len(offsets)
    buffers = set()
    for site in sites.values():
        x, y = frame.local(*site)
        i, j = math.floor(x / CELL) + cols // 2, math.floor(y / CELL) + rows // 2
        for c in range(max(0, i - 1), min(cols, i + 2)):
            for r in range(max(0, j - 1), min(rows, j + 2)):
                buffers.add((c, r))
    roads = []
    for c, r in sorted(buffers):
        idx = c + cols * r
        east, north = (c - cols // 2) * CELL, (r - rows // 2) * CELL
        chunk = data[start + 12 * offsets[idx] : start + 12 * offsets[idx + 1]]
        for a, b, u, v, _, flags in struct.iter_unpack('<hhhhHH', chunk):
            roads.append((east + a / 4, north + b / 4, east + u / 4, north + v / 4, (flags >> 8) / 8, bool(flags & 16)))
    return frame, roads


def collect(pbf):
    import osmium as osm

    features = []
    tags = [('barrier', v) for v in ('guard_rail', 'railing', 'fence')]
    tags += [
        ('natural', 'water'),
        ('waterway', 'riverbank'),
        ('waterway', 'river'),
        ('waterway', 'stream'),
        ('bridge', 'yes'),
        ('man_made', 'bridge'),
    ]
    stream = (
        osm.FileProcessor(str(pbf))
        .with_areas()
        .with_filter(osm.filter.EntityFilter(osm.osm.WAY | osm.osm.AREA))
        .with_filter(osm.filter.TagFilter(*tags))
    )

    def near(node):
        return 126.40 < node.lon < 127.24 and 37.39 < node.lat < 37.72

    for obj in stream:
        if obj.is_way():
            if len(obj.nodes) < 2 or not obj.nodes[0].location.valid() or not near(obj.nodes[0]):
                continue
            if not ('barrier' in obj.tags or 'bridge' in obj.tags or obj.tags.get('waterway') in ('river', 'stream')):
                continue
            if all(n.location.valid() for n in obj.nodes):
                features.append(('way', obj.id, dict(obj.tags), [(n.lon, n.lat) for n in obj.nodes]))
        elif obj.is_area():
            if not ('waterway' in obj.tags or 'natural' in obj.tags or 'man_made' in obj.tags):
                continue
            for ring in obj.outer_rings():
                if not any(near(node) for node in ring):
                    continue
                features.append(
                    (
                        'area',
                        obj.orig_id(),
                        dict(obj.tags),
                        [[(n.lon, n.lat) for n in r] for r in [ring, *obj.inner_rings(ring)]],
                    )
                )
    return features


def matches_road(segment, roads, tree):
    """Require a parallel roadside. Reject bridge spans, junctions and carriageway centres."""
    (x, y), (a, b) = segment.coords
    length = segment.length
    aligned = False
    for j in tree.query(segment, predicate='dwithin', distance=31):
        u, v, e, n, half, bridge = roads[j]
        line = tree.geometries[j]
        distance = segment.distance(line)
        if bridge and distance < half + 5:
            return False
        if distance < max(1.35, half - 0.45):
            return False
        cosine = abs((a - x) * (e - u) + (b - y) * (n - v)) / (length * line.length)
        if not bridge and cosine > 0.85 and distance < half + 8:
            aligned = True
    return aligned


def select(features, sites):
    import numpy as np
    import shapely as shp

    frame, roads = pavement((STREETS / 'capital_pavement.bin').read_bytes(), sites)
    tree = shp.STRtree(shp.linestrings(np.asarray(roads)[:, :4].reshape(-1, 2, 2)))
    centers = {key: frame.local(*point) for key, point in sites.items()}
    blocked, candidates = [], []
    for shape, way, tags, coords in features:
        if shape == 'area':
            ring, *holes = [[frame.local(x, y) for x, y in r] for r in coords]
            blocked.append(shp.Polygon(ring, holes).buffer(2))
        elif tags.get('bridge') == 'yes' or tags.get('waterway') in ('stream', 'river'):
            line = shp.LineString([frame.local(x, y) for x, y in coords])
            blocked.append(line.buffer(7 if tags.get('waterway') == 'river' else 3))
        elif kind := barrier_kind(tags):
            candidates.append((way, kind, tags, coords))
    water_bridges = shp.STRtree(blocked)
    result = defaultdict(list)
    for way, kind, tags, coords in candidates:
        for start, end in zip(coords, coords[1:]):
            a, b = frame.local(*start), frame.local(*end)
            length = math.dist(a, b)
            if length < 0.5:
                continue
            if min(math.dist(a, c) for c in centers.values()) > RADIUS + length:
                continue
            count = max(1, round(length / PANEL[kind]))
            xs = np.linspace(start, end, count + 1)
            for p, q in zip(xs, xs[1:]):
                left, right = frame.local(*p), frame.local(*q)
                distance, site = min((math.dist(left, c), key) for key, c in centers.items())
                if not CLEARANCE + 3 < distance < RADIUS:
                    continue
                section = shp.LineString([left, right])
                if water_bridges.query(section, predicate='intersects').size or not matches_road(section, roads, tree):
                    continue
                result[site].append((way, kind, p, q, tags.get('height')))
    return {name: sections for name, sections in result.items() if sections}


def section(name, detailed):
    """One bay or upright in east/north/up, returned by Mesh in the GLB's east/up/south."""
    from landmark_mesh import Mesh
    import numpy as np

    m = Mesh()
    kind, _, post = name.partition(':')
    span, top = PANEL[kind], HEIGHT[kind]
    steel = (0.47, 0.51, 0.54)
    graphite = (0.071, 0.098, 0.112)
    paint = (0.10, 0.18, 0.17) if kind == 'mesh' else graphite
    zinc = (0.32, 0.36, 0.38)
    amber = (0.96, 0.41, 0.038)

    def box(a, b, y, depth, z, height, color):
        m.box(a, b, y - depth / 2, y + depth / 2, z, z + height, colour=color)

    def tube(start, end, r, color, sides=8):
        # Open ends terminate inside the next cap or fitting.
        axis = np.subtract(end, start)
        axis /= np.linalg.norm(axis)
        u = np.cross(axis, (0.0, 0.0, 1.0) if abs(axis[2]) < 0.99 else (1.0, 0.0, 0.0))
        u /= np.linalg.norm(u)
        v = np.cross(axis, u)
        angle = np.linspace(0, math.tau, sides + 1)[:, None]
        ring = r * (np.cos(angle) * u + np.sin(angle) * v)
        m.surface([ring + start, ring + end], u, colour=color)

    if post:
        # The post is vertical, independent of the terrain pitch of the joining rail.
        r = 0.064 if kind == 'guard_rail' else 0.038
        box(-r, r, 0, 2 * r, -0.28, top + 0.28, zinc if kind == 'guard_rail' else paint)
        if detailed:
            box(-r - 0.008, r + 0.008, 0, 2 * r + 0.016, top, 0.019, steel if kind == 'guard_rail' else zinc)
            box(-0.098, 0.098, 0, 0.182, -0.075, 0.113, zinc)
            if kind == 'guard_rail':
                box(-0.076, 0.076, 0, 0.186, 0.49, 0.18, graphite)
                box(-0.043, 0.043, 0, 0.039, top, 0.092, zinc)
                box(-0.032, 0.032, 0, 0.044, top + 0.016, 0.062, amber)
            else:
                box(-r - 0.004, r + 0.004, 0, 2 * r + 0.008, top - 0.086, 0.024, (0.57, 0.49, 0.31))
                for x in (-0.071, 0.071):
                    for y in (-0.065, 0.065):
                        box(x - 0.009, x + 0.009, y, 0.018, 0.038, 0.015, steel)
    elif kind == 'guard_rail':
        if detailed:
            # A folded W beam with rolled lips, a recessed web and bolt heads.
            profile = [
                (0.065, 0.419),
                (0.097, 0.419),
                (0.139, 0.45),
                (0.139, 0.506),
                (0.083, 0.557),
                (0.083, 0.608),
                (0.139, 0.658),
                (0.139, 0.714),
                (0.097, 0.748),
                (0.065, 0.748),
            ]
            for i, (lower, upper) in enumerate(zip(profile, profile[1:])):
                face = [[(x, y, z) for x in (0, span)] for y, z in (lower, upper)]
                outward = (0.0, upper[1] - lower[1], lower[0] - upper[0])
                m.surface(face, outward, colour=zinc if i in (0, 3, 4) else steel)
            for x in (0.045, 0.14):
                for z in (0.476, 0.685):
                    box(x - 0.012, x + 0.012, 0.143, 0.018, z - 0.012, 0.024, zinc)
        else:
            box(0, span, 0.103, 0.049, 0.42, 0.327, steel)
    else:
        if detailed:
            tube((0.0, 0.0, top - 0.035), (span, 0.0, top - 0.035), 0.03, zinc if kind == 'railing' else paint)
        else:
            box(0, span, 0, 0.054, top - 0.065, 0.06, paint)
        box(0, span, 0, 0.036, 0.142, 0.044, paint)
        if detailed and kind == 'mesh':
            # Opposite diagonal strands, clipped to the surrounding frame.
            width = top - 0.232
            for sign in (-1, 1):
                for i in range(math.floor(-width / 0.105), math.ceil(span / 0.105)):
                    x = i * 0.105
                    a, b = max(0.0, -x), min(width, span - x)
                    if b - a < 0.01:
                        continue
                    points = [
                        [(x + t + dx, sign * 0.002, 0.17 + (t if sign == 1 else width - t)) for dx in (-0.003, 0.003)]
                        for t in (a, b)
                    ]
                    m.surface(points, (0.0, 1.0, 0.0), colour=(0.19, 0.29, 0.25))
        elif detailed:
            if kind == 'railing':
                tube((0.0, 0.0, 0.73), (span, 0.0, 0.73), 0.023, paint)
                tube((0.0, 0.0, 0.86), (span, 0.0, 0.86), 0.017, zinc)
            # A slender steel infill on a pedestrian railing or a full-height perimeter fence.
            for x in np.linspace(0.132, span - 0.132, 13 if kind == 'railing' else 16):
                box(x - 0.011, x + 0.011, 0, 0.022, 0.17, (0.73 if kind == 'railing' else top - 0.042) - 0.17, paint)
    return m.node(name)['parts'][0][0]


def append_array(blob, array, fmt):
    import numpy as np

    blob.extend(b'\0' * (-len(blob) % 4))
    values = np.ascontiguousarray(array, dtype=fmt)
    offset = len(blob)
    blob.extend(values.tobytes())
    return offset, values.nbytes, values.shape[0]


def kit_for(names):
    """One shared buffer of cross sections. Every tile stores transforms only."""
    import numpy as np

    blob, kit = bytearray(), {}
    for name in sorted(names):
        for detailed in (False, True):
            data = section(name, detailed)
            colors = np.rint(255 * np.clip(data['color'], 0.0, 1.0))
            attrs = {
                'POSITION': append_array(blob, data['position'], '<f4'),
                'NORMAL': append_array(blob, data['normal'], '<f4'),
                'COLOR_0': append_array(blob, colors, 'u1'),
                'indices': append_array(blob, data['index'], '<u2'),
            }
            kit[name, detailed] = (attrs, data['position'].min(0).tolist(), data['position'].max(0).tolist())
    return blob, kit


def build_glb(groups, detailed, kit, shared):
    """EXT_mesh_gpu_instancing stores the rigid transforms in east/up/south order."""
    blob, views, accessors, meshes, nodes = bytearray(), [], [], [], []

    def field(spec, fmt, buf=0, component=5126, **kwargs):
        at, size, count = spec
        views.append(dict(buffer=buf, byteOffset=at, byteLength=size))
        if buf:
            views[-1]['target'] = 34963 if fmt == 'SCALAR' else 34962
        accessors.append(dict(bufferView=len(views) - 1, componentType=component, type=fmt, count=count, **kwargs))
        return len(accessors) - 1

    for name, rows in sorted(groups.items()):
        attrs, lo, hi = kit[name, detailed]
        vertex = dict(
            POSITION=field(attrs['POSITION'], 'VEC3', 1, min=lo, max=hi),
            NORMAL=field(attrs['NORMAL'], 'VEC3', 1),
            COLOR_0=field(attrs['COLOR_0'], 'VEC4', 1, 5121, normalized=True),
        )
        primitive = dict(
            attributes=vertex,
            indices=field(attrs['indices'], 'SCALAR', 1, 5123),
            material=int(name.startswith('guard_rail')),
        )
        meshes.append({'primitives': [primitive]})
        instances = {
            attr: field(append_array(blob, value, '<f4'), fmt)
            for attr, value, fmt in zip(('TRANSLATION', 'ROTATION', 'SCALE'), zip(*rows), ('VEC3', 'VEC4', 'VEC3'))
        }
        nodes.append(
            dict(mesh=len(meshes) - 1, name=name, extensions={'EXT_mesh_gpu_instancing': {'attributes': instances}})
        )
    materials = [
        dict(name=name, doubleSided=True, pbrMetallicRoughness=dict(metallicFactor=metal, roughnessFactor=roughness))
        for name, metal, roughness in [('powder_coat', 0.15, 0.59), ('galvanised_steel', 0.43, 0.44)]
    ]
    ext = ['EXT_mesh_gpu_instancing']
    doc = dict(
        asset={'version': '2.0'},
        scene=0,
        scenes=[{'nodes': list(range(len(nodes)))}],
        nodes=nodes,
        meshes=meshes,
        materials=materials,
        extensionsUsed=ext,
        extensionsRequired=ext,
        buffers=[dict(byteLength=len(blob)), shared],
        bufferViews=views,
        accessors=accessors,
    )
    js = json.dumps(doc, separators=(',', ':')).encode()
    js += b' ' * (-len(js) % 4)
    return (
        struct.pack('<4sIII4s', b'glTF', 2, 28 + len(js) + len(blob), len(js), b'JSON')
        + js
        + struct.pack('<I4s', len(blob), b'BIN\0')
        + blob
    )


def frame_at(lon, lat):
    import numpy as np
    from tree_tiles import ecef, enu_frame

    matrix = np.eye(4)
    matrix[:3, 0], matrix[:3, 1], matrix[:3, 2] = enu_frame(lon, lat)
    matrix[:3, 3] = ecef(lon, lat, 0.0)
    return matrix


def angles(yaw, pitch=0.0):
    """Bay along local X in an east/up/south GLB. Pitch first, then turn the rail."""
    sy, cy = math.sin(0.5 * yaw), math.cos(0.5 * yaw)
    sp, cp = math.sin(0.5 * pitch), math.cos(0.5 * pitch)
    return sy * sp, sy * cp, cy * sp, cy * cp


def instances(center, sections, dem):
    import numpy as np
    from building_fit import rendered_ground
    from tree_tiles import ecef

    transform = frame_at(*center)
    xy = np.array([[p, q] for _, _, p, q, _ in sections]).reshape(-1, 2)
    heights = rendered_ground(dem, xy[:, 0], xy[:, 1])
    xyz = (ecef(xy[:, 0], xy[:, 1], heights) - transform[:3, 3]) @ transform[:3, :3]
    if not np.isfinite(xyz).all():
        raise ValueError('Missing elevation at roadside')
    tiles = defaultdict(lambda: defaultdict(list))
    counts, ways, posts = Counter(), set(), set()
    # Avoid floating slivers at the ends of exclusion zones. Only neighbouring
    # bays on the very same way can support each other.
    bars = []
    for spec, (a, b) in zip(sections, xyz.reshape(-1, 2, 3)):
        if abs(b[2] - a[2]) <= 0.125 * math.dist(a[:2], b[:2]):
            bars.append((spec, a, b))
    joints = Counter((spec[0], tuple(p)) for spec, a, b in bars for p in (a, b))
    for (way, kind, _, _, height), a, b in bars:
        if all(joints[way, tuple(p)] == 1 for p in (a, b)):
            continue
        dx, dy, dz = b - a
        along = math.hypot(dx, dy)
        try:
            sy = float(height) / HEIGHT[kind]
        except (ValueError, TypeError):
            sy = 1.0
        if not 0.7 <= sy <= 1.45:
            sy = 1.0
        key = (math.floor((a[0] + b[0]) / 400), math.floor((a[1] + b[1]) / 400))
        group = tiles[key]
        yaw, pitch = math.atan2(dy, dx), math.atan2(dz, along)
        length = math.hypot(along, dz)
        scale = (length / PANEL[kind], sy, 1.0)
        # Pitch about the middle rail height so the joining faces reach upright posts on slopes.
        offset = math.sin(pitch) * HEIGHT[kind] * 0.55 * sy
        base = (a[0] + math.cos(yaw) * offset, a[2], -a[1] - math.sin(yaw) * offset)
        group[kind].append((base, angles(yaw, pitch), scale))
        for x, y, z in (a, b):
            ident = round(x, 2), round(y, 2)
            if ident not in posts:
                posts.add(ident)
                group[kind + ':post'].append(((x, z, -y), angles(yaw), (1.0, sy, 1.0)))
        counts[kind] += 1
        ways.add(way)
    return transform, tiles, counts, sorted(ways)


def make_site(folder, center, sections, dem, kit, shared):
    import numpy as np

    transform, tiles, counts, ways = instances(center, sections, dem)
    if not tiles:
        return None
    folder.mkdir(parents=True, exist_ok=True)
    children = []
    digest = hashlib.sha256()
    bounds = []
    for (col, row), groups in sorted(tiles.items()):
        points = np.asarray([p for rows in groups.values() for p, _, _ in rows])[:, [0, 2, 1]] * [1.0, -1.0, 1.0]
        low, high = points.min(0) - [5.0, 5.0, 0.6], points.max(0) + [5.0, 5.0, 3.0]
        mid = (low + high) / 2
        radii = (high - low) / 2
        bounds.extend([low, high])
        box = dict(box=mid.tolist() + np.diag(radii).ravel().tolist())
        files = []
        for detailed in (False, True):
            filename = f"{'near' if detailed else 'far'}_{col}_{row}.glb"
            blob = build_glb(groups, detailed, kit, shared)
            (folder / filename).write_bytes(blob)
            digest.update(blob)
            files.append({'uri': filename})
        request = {'sphere': mid.tolist() + [float(np.linalg.norm(radii)) + 350.0]}
        children.append(
            dict(
                boundingVolume=box,
                viewerRequestVolume=request,
                geometricError=0.45,
                content=files[0],
                children=[dict(boundingVolume=box, geometricError=0, content=files[1])],
            )
        )
    low, high = np.min(bounds, 0), np.max(bounds, 0)
    volume = dict(box=((low + high) / 2).tolist() + np.diag((high - low) / 2).ravel().tolist())
    root = dict(
        boundingVolume=volume,
        transform=transform.T.ravel().tolist(),
        geometricError=12,
        refine='REPLACE',
        children=children,
    )
    tile = {'asset': {'version': '1.1'}, 'geometricError': 12, 'root': root}
    data = json.dumps(tile, separators=(',', ':')).encode()
    (folder / 'tileset.json').write_bytes(data)
    digest.update(data)
    return dict(version=digest.hexdigest()[:12], center=list(center), bays=dict(counts), ways=ways)


def build(pbf, destination):
    from building_fit import LocalDem

    sources = json.loads((STREETS / 'pavement_sources.json').read_text(encoding='utf8'))
    with pbf.open('rb') as f:
        digest = hashlib.file_digest(f, 'sha256').hexdigest()
    if digest != sources['input_sha256']:
        raise ValueError('Use the same OSM extract as the pavement layer')
    metadata = {key: sources[key] for key in ('input', 'input_sha256', 'attribution', 'copyright', 'license')}
    metadata.update(
        pavement_sha256=sources['capital']['sha256'],
        description='Derived roadside barriers. OSM lines only. Profiles, heights and colours are visual approximations.',
    )
    ports = json.loads((ROOT / 'data/workspace/simulation/vertiports.json').read_text(encoding='utf8'))['vertiports']
    sites = {
        p['id'].lower(): (p['longitude'], p['latitude'])
        for p in ports
        if p['group'] == '수도권' and p['id'].startswith('VP') and p['id'][2:].isdigit()
    }
    entries = select(collect(pbf), sites)
    names = {kind for sections in entries.values() for _, kind, *_ in sections}
    blob, kit = kit_for(names | {n + ':post' for n in names})
    filename = 'sections_' + hashlib.sha256(blob).hexdigest()[:12] + '.bin'
    destination.mkdir(parents=True, exist_ok=True)
    (destination / filename).write_bytes(blob)
    shared = dict(uri='../' + filename, byteLength=len(blob))
    places = {}
    dem = LocalDem(ROOT / 'data/workspace/terrain/fabdem_v1_2/package')
    try:
        for name, sections in sorted(entries.items()):
            info = make_site(destination / name, sites[name], sections, dem, kit, shared)
            if info:
                places[name] = info
    finally:
        dem.close()
    document = dict(schema_version=1, places=places, source=metadata)
    (destination / 'index.json').write_text(json.dumps(document, indent=2, ensure_ascii=False) + '\n', encoding='utf8')
    return places


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('pbf', type=Path)
    cli.add_argument('--destination', type=Path, default=ASSETS / 'road_barriers')
    for key, record in build(**vars(cli.parse_args())).items():
        print(key, record['bays'])
