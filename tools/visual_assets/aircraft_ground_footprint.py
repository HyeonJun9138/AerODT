"""What of a parked aircraft a person walking past it would bump into: its ground footprint at walking height.

The deck's boarding walks (model_library/passenger_boarding.py) went round lounges, shelters and charging
cabinets, but not round the aircraft they were walking to: on the AirTaxi the turn ahead of the nose that every
walk made stood inside the front duct, so people walked through the duct ring (2026-11-23, user's screenshot).

Here the flight model the page draws is cut to the band a walker occupies (from just above the deck to 2 m), laid
flat, and split into its separate pieces (fuselage, each duct, each skid ...). Each piece is given as its convex
hull in the aircraft's own frame in drawn metres: [forward, right], forward the nose and right the starboard side,
the origin the model's own (where the stand centre puts it). The planner keeps a margin round each and walks the
last metre to the door straight, since the door is on the fuselage's edge.

    python tools/visual_assets/aircraft_ground_footprint.py [asset_id ...]

It writes `cockpit.ground_door.ground_footprint` into each asset.json (every other field as it was).
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).parent))
import glb_scene  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
FLEET = ROOT / 'models/visual_assets/aircraft/civilian'
VERSION = 'aircraft_ground_footprint_20261123'
BAND_M = (0.05, 2.0)          # what a walking person occupies, above the lowest point of the aircraft
CELL_M = 0.05                 # the raster the band is laid flat on
MIN_PIECE_M2 = 0.02           # smaller than this is a light or an antenna, not something to walk round
MAX_VERTICES = 12
ERODE_CELLS = 3               # pieces joined by less than about 0.3 m are taken apart (see footprint())
JOIN_M = 0.5                  # ...and pieces closer than this put together again


def _hull(points):
    """Convex hull, counter-clockwise (monotone chain)."""
    points = sorted(set(points))
    if len(points) < 3:
        return points

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in points:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(points):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _segment_gap(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    n = dx * dx + dy * dy
    t = 0.0 if n == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / n))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def _gap(first, second):
    """Distance between two convex rings (0 when they touch or overlap)."""
    def inside(p, ring):
        return all((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= 0 for a, b in zip(ring, ring[1:] + ring[:1]))
    if any(inside(p, second) for p in first) or any(inside(p, first) for p in second):
        return 0.0
    return min(min(_segment_gap(p, a, b) for a, b in zip(ring, ring[1:] + ring[:1]))
               for points, ring in ((first, second), (second, first)) for p in points)


def _simplify(hull, limit=MAX_VERTICES):
    """Fewer vertices, the hull growing rather than shrinking: drop the vertex whose removal adds least area, and
    widen the result so it still contains the original (pushed out by the largest gap)."""
    ring = list(hull)

    def area_lost(i):
        a, b, c = ring[i - 1], ring[i], ring[(i + 1) % len(ring)]
        return abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
    while len(ring) > limit:
        ring.pop(min(range(len(ring)), key=area_lost))
    # how far the original reaches outside the simplified ring, and push every edge out by that
    reach = 0.0
    for p in hull:
        for i in range(len(ring)):
            a, b = ring[i], ring[(i + 1) % len(ring)]
            ex, ey = b[0] - a[0], b[1] - a[1]
            length = math.hypot(ex, ey) or 1.0
            outward = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / length    # >0 outside for a ccw ring
            reach = max(reach, outward)
    if reach > 0:
        cx = sum(p[0] for p in ring) / len(ring)
        cy = sum(p[1] for p in ring) / len(ring)
        out = []
        for x, y in ring:
            d = math.hypot(x - cx, y - cy) or 1.0
            out.append((x + (x - cx) / d * reach, y + (y - cy) / d * reach))
        ring = out
    return ring


def _kp2_parked(doc, blob, visual):
    """Apply the renderer's parent-space hinge at zero tilt before measuring the loaded model."""
    tilt = visual['rotors']['tilt']
    hinges = {part['name']: part for part in tilt['nodes']}
    if set(hinges) != {'KP2_front_L', 'KP2_front_R'} or tilt['frame'] != 'parent':
        raise ValueError("KP-2A parking geometry needs both front hinges")
    nodes = doc['nodes'].copy()
    for index,node in enumerate(nodes):
        part = hinges.pop(node.get('name'), None)
        if part is None:
            continue
        if part.get('axis',tilt.get('axis')) != 'z':
            raise ValueError("Unexpected KP-2A tilt axis")
        angle = math.radians(part['offset_deg'])
        c,s = math.cos(angle), math.sin(angle)
        m = glb_scene.node_matrix(node)
        m[:3,:3] = np.array([[c,-s,0],[s,c,0],[0,0,1]]) @ m[:3,:3]
        nodes[index] = {**node, 'matrix': m.T.ravel().tolist()}
    if hinges:
        raise ValueError("Missing hinge node")
    return glb_scene.triangles({**doc,'nodes':nodes}, blob)


def _walking_band(triangles, deck):
    """Vertices of the exact triangle/slab intersection, projected forward and right."""
    lo,hi = deck + BAND_M[0], deck + BAND_M[1]
    y = triangles[:,:,1]
    triangles = triangles[(y.min(axis=1)<=hi)&(y.max(axis=1)>=lo)]
    y = triangles[:,:,1]
    clouds = [triangles[(y>=lo)&(y<=hi)]]
    for plane in (lo,hi):
        for i,j in [(0,1),(1,2),(2,0)]:
            cut = (y[:,i]-plane)*(y[:,j]-plane)<0
            a,b = triangles[cut,i],triangles[cut,j]
            along = (plane-a[:,1])/(b[:,1]-a[:,1])
            clouds.append(a+(b-a)*along[:,None])
    return np.concatenate(clouds)[:,[0,2]]*[1.,-1.]


def _support_ring(points):
    """A compact enclosing hull. Round after offsetting each supporting line outwards."""
    # Millimetre bins make the choice of directions independent of face order and raster library.
    cells = np.unique(np.rint(points*1000).astype(np.int32),axis=0)
    hull = np.array(_hull(map(tuple,cells.tolist())),float)*.001
    if len(hull)<3:
        raise ValueError("No KP-2A walking outline")
    ring = hull
    while len(ring)>MAX_VERTICES:
        a,b = np.roll(ring,1,axis=0)-ring, np.roll(ring,-1,axis=0)-ring
        lost = abs(a[:,0]*b[:,1]-a[:,1]*b[:,0])
        ring = np.delete(ring, np.argmin(lost),axis=0)
    edges = np.roll(ring,-1,axis=0)-ring
    normal = edges[:,[1,0]]*[1.,-1.]
    normal /= np.linalg.norm(normal,axis=1)[:,None]
    # At most 0.71 mm for the input bins and another 0.71 mm for the output vertices.
    distance = (hull @ normal.T).max(axis=0)+.002
    corners = []
    for i in range(len(ring)):
        pair = [i-1,i]
        x,y = np.linalg.solve(normal[pair],distance[pair])
        corners.append((round(float(x),3),round(float(y),3)))
    return [list(pt) for pt in _hull(corners)]


def _duct_rings(doc, blob, visual, scale, deck):
    """Hull of every duct that reaches the walking band, without the boss that carries it to its arm."""
    worlds, rings = glb_scene.world_matrices(doc), []
    for index, node in enumerate(doc['nodes']):
        if node.get('name') not in visual['rotors']['tilt']['nodes'] or 'Shroud' not in node['name']:
            continue
        points = glb_scene.triangles(doc, blob, lambda name, material: name == node['name']).reshape(-1, 3) * scale
        points = points[(points[:, 1] > deck + BAND_M[0]) & (points[:, 1] < deck + BAND_M[1])]
        if not len(points):
            continue
        centre = worlds[index][:3, 3] * scale
        away = np.hypot(*(points - centre)[:, [0, 2]].T)
        far_side = (points - centre)[:, 2] * np.sign(centre[2]) > 0      # the half with no boss on it
        ring = points[away <= away[far_side].max() + .001][:, [0, 2]] * [1., -1.]
        rings.append(_hull([tuple(p) for p in ring.round(3).tolist()]))
    return rings


def footprint(asset_id):
    folder = FLEET / asset_id
    meta = json.loads((folder / 'asset.json').read_text(encoding='utf-8'))
    visual = meta.get('flight_visual') or {}
    path = folder / (visual.get('path') or meta['model']['path'])
    scale = float(visual.get('display_extent_m', 1.0)) / float(visual.get('measured_extent_m', 1.0))
    doc, blob = glb_scene.read_glb(path)
    if asset_id in ('kp2a','kp2a_skid'):
        tris = _kp2_parked(doc,blob,visual)*scale
        band = _walking_band(tris,tris[:,:,1].min())
        return {'version': 'aircraft_ground_footprint_20261213',
                'tool': 'tools/visual_assets/aircraft_ground_footprint.py',
                'band_m': list(BAND_M), 'frame': '[forward, right] in drawn metres from the model origin',
                'source_sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                'pieces': [_support_ring(band)]}
    tris = np.asarray(glb_scene.triangles(doc, blob), float) * scale
    low = tris[:, :, 1].min()
    band = (tris[:, :, 1].min(axis=1) < low + BAND_M[1]) & (tris[:, :, 1].max(axis=1) > low + BAND_M[0])
    flat = tris[band][:, :, [0, 2]] * [1.0, -1.0]            # (forward = +x, right = -z): glTF right is -z
    x0, y0 = flat[:, :, 0].min() - 0.5, flat[:, :, 1].min() - 0.5
    w = int((flat[:, :, 0].max() - x0 + 0.5) / CELL_M) + 1
    h = int((flat[:, :, 1].max() - y0 + 0.5) / CELL_M) + 1
    image = Image.new('L', (w, h), 0)
    draw = ImageDraw.Draw(image)
    for tri in flat:
        draw.polygon([((p[0] - x0) / CELL_M, (p[1] - y0) / CELL_M) for p in tri], fill=1, outline=1)
    grid = np.asarray(image, np.uint8).copy()
    # Struts and booms join a duct to the fuselage; at walking height they are thinner than a person is wide and
    # are walked under or round, not a wall. Eroded away, the pieces come apart; each is grown back afterwards.
    solid = grid.astype(bool)
    for _ in range(ERODE_CELLS):
        shrunk = solid.copy()
        shrunk[1:, :] &= solid[:-1, :]; shrunk[:-1, :] &= solid[1:, :]
        shrunk[:, 1:] &= solid[:, :-1]; shrunk[:, :-1] &= solid[:, 1:]
        solid = shrunk
    grid = solid.astype(np.uint8)
    pieces, seen = [], np.zeros_like(grid, bool)
    for j, i in zip(*np.nonzero(grid)):
        if seen[j, i]:
            continue
        cells, queue = [], deque([(j, i)])
        seen[j, i] = True
        while queue:
            a, b = queue.popleft()
            cells.append((a, b))
            for da in (-1, 0, 1):
                for db in (-1, 0, 1):
                    c, d = a + da, b + db
                    if 0 <= c < h and 0 <= d < w and grid[c, d] and not seen[c, d]:
                        seen[c, d] = True
                        queue.append((c, d))
        if len(cells) * CELL_M * CELL_M < MIN_PIECE_M2:
            continue
        corners = set()
        grow = ERODE_CELLS                                   # every cell's corners, grown back by what was eroded
        for a, b in cells:
            for da in (-grow, 1 + grow):
                for db in (-grow, 1 + grow):
                    corners.add((round(x0 + (b + db) * CELL_M, 3), round(y0 + (a + da) * CELL_M, 3)))
        pieces.append(_hull(corners))
    # The erosion also opens a thin ring (a duct) into arcs: pieces closer than JOIN_M are one thing again. The
    # body (the largest piece) is not joined to anything: what stands off it on struts stays apart from it.
    area = lambda ring: abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))) / 2
    body = max(pieces, key=area) if pieces else None
    joined = True
    while joined:
        joined = False
        for a in range(len(pieces)):
            for b in range(a + 1, len(pieces)):
                if pieces[a] is not body and pieces[b] is not body and _gap(pieces[a], pieces[b]) < JOIN_M:
                    pieces[a] = _hull(pieces[a] + pieces[b])
                    pieces.pop(b)
                    joined = True
                    break
            if joined:
                break
    if asset_id == 'projectairsim_airtaxi':
        # Its ducts are nodes of their own, so each is outlined by itself, whole; the raster only finds the body.
        pieces = [body] + _duct_rings(doc, blob, visual, scale, low)
    pieces = [[[round(x, 3), round(y, 3)] for x, y in _simplify(ring)] for ring in pieces]
    pieces.sort(key=lambda ring: (round(sum(p[0] for p in ring) / len(ring), 1), round(sum(p[1] for p in ring) / len(ring), 1)))
    result = {'version': VERSION, 'tool': 'tools/visual_assets/aircraft_ground_footprint.py',
              'band_m': list(BAND_M), 'frame': '[forward, right] in drawn metres from the model origin',
              'source_sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'pieces': pieces}
    if asset_id == 'projectairsim_airtaxi':
        # The narrow landing runners disappear in the erosion used to separate ducts from struts.
        # The only geometry within 35 cm of deck level is the two skids.
        vertices = tris.reshape(-1, 3)
        feet = vertices[vertices[:, 1] <= low + .35][:, [0, 2]] * [1., -1.]
        result['skids_m'] = []
        for side in (-1, 1):
            skid = feet[side * feet[:, 1] > 0]
            result['skids_m'].append(np.r_[skid.min(axis=0), skid.max(axis=0)].round(3).tolist())
    return result


def write(asset_id):
    path = FLEET / asset_id / 'asset.json'
    raw = path.read_bytes()
    meta = json.loads(raw)
    door = meta.get('cockpit', {}).get('ground_door')
    if not door:
        return None
    door['ground_footprint'] = footprint(asset_id)
    newline = b'\r\n' if b'\r\n' in raw else b'\n'
    escaped = b'\\u' in raw
    text = json.dumps(meta, ensure_ascii=escaped, indent=2) + '\n'
    path.write_bytes(text.encode('utf-8').replace(b'\n', newline))
    return door['ground_footprint']


def main():
    ids = sys.argv[1:] or sorted(p.name for p in FLEET.iterdir() if (p / 'asset.json').is_file()
                                 and json.loads((p / 'asset.json').read_bytes()).get('cockpit', {}).get('ground_door'))
    for asset_id in ids:
        result = write(asset_id)
        if result:
            print(asset_id, len(result['pieces']), 'pieces', [len(p) for p in result['pieces']])


if __name__ == '__main__':
    main()
