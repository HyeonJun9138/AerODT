"""The AMVLab eVTOL's exterior, refined: its propellers, spinners, canopy glazing and paint (2026-11-24).

User, 2026-11-24, on the AMVLab eVTOLs standing on a vertiport deck: "check this aircraft's exterior, interior and
materials and improve them: some parts stick out, and the propellers and the materials - optimise and improve those."

The acquired model (AMVLab EVTOL_nologo, CC BY 4.0) is a low-polygon game model on one texture atlas. Seen at the
deck's distance its weak points were:

  * propellers -- each blade a flat plank 0.05 units thick of uniform chord, eight of them per rotor node as four
                  blades: no twist, no aerofoil, no taper. They are drawn again here as propeller blades: a cambered
                  aerofoil section (NACA four-digit form) thinning from 16 % of the chord at the root to 8 % at the
                  tip, pitched from about 41 degrees at the root to 10 at the tip (a constant geometric pitch), with
                  a chord that widens out of the hub and narrows to a rounded tip swept slightly back, a satin
                  graphite composite with the original's white tips. Same rotor nodes, same radius, same number
                  of blades, same place on the disc, twisted the way the rotor turns (asset.json rotors[].turn);
  * spinners   -- a cylinder of 54 triangles ending in a straight cone. Drawn again as a smooth turned spinner of
                  the same length and base: the cylinder, then an ogive to a rounded point. The same atlas texel
                  colours it, so the livery (recolour_evtol_livery.py) still decides its blue. Two rotors (4 and 8)
                  had their cone welded into the fuselage mesh, which does not tilt, so in hover it pointed forward
                  beside a disc turned up: that cone is taken out of the fuselage mesh and a spinner put on the
                  rotor's hinge;
  * glazing    -- alpha 0.12 (clear_uam_glazing.py): from outside, the interior read as boxes floating in the nose.
                  It takes the KP-2A's tinted windshield instead (slate blue, alpha 0.36, clear coat), through which
                  the cabin still shows but reads as inside;
  * paint      -- a matte finish (roughness 0.55, specular 0.25). It takes a clear-coated paint like the KP-2A's.

The fuselage, wings, booms, tail, control surfaces, doors and the rig are not touched: no vertex of them moves (the
fuselage mesh only loses the two welded spinner cones' triangles).

It works in place on the flight model asset.json names, as the last of the AMVLab's cabin steps and before the ground
footprint: build_realistic_cabins.py (--rebuild) -> cabin_people.py --reseat-kp2a amvlab_evtol -> this ->
aircraft_ground_footprint.py. A model that already has the blade material is left alone.

    python project_support/tools/visual_assets/refine_amvlab_exterior.py [--check OUT.glb]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
TOOL = 'project_support/tools/visual_assets/refine_amvlab_exterior.py'
ASSET = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian/amvlab_evtol'
VERSION = 'amvlab_exterior_20261124'
BLADE = 'EVTOL_blade_composite'
TIP = 'EVTOL_blade_tip'
PAINT = 'evtol_mat'
GLASS = 'AeroDT_Cabin_Glazing'

# blade shape, as fractions of the rotor radius R (the original blades' reach) and of the chord
ROOT_AT = 0.12                 # where the blade leaves the hub, inside the spinner (radius 0.14 R)
PITCH_RATIO = 0.55             # geometric pitch over the diameter's pi: 41 degrees at 0.2 R, 10 at the tip
TIP_FROM = 0.89                # the white tips start here, as on the original blades
STATIONS = 18
SECTION = 9                    # points along each face of the aerofoil


def chord(s):
    """Chord over R at the fraction s of the radius: out of the hub, widest at 0.35 R, narrowing to a rounded tip."""
    base = 0.085 + 0.045 * np.exp(-((s - 0.35) / 0.28) ** 2) - 0.03 * np.clip((s - 0.35) / 0.65, 0, 1)
    tip = np.sqrt(np.clip(1 - ((s - 0.93) / 0.07) ** 2, 0.0, 1.0)) if s > 0.93 else 1.0
    return base * max(tip, 0.06)


def thickness(s):
    return 0.16 - 0.08 * np.clip((s - ROOT_AT) / (1 - ROOT_AT), 0, 1)


def aerofoil(t, th, camber=0.035, at=0.4):
    """NACA four-digit thickness and camber at chord fractions t: (camber line, half thickness)."""
    yt = 5 * th * (0.2969 * np.sqrt(t) - 0.126 * t - 0.3516 * t ** 2 + 0.2843 * t ** 3 - 0.1036 * t ** 4)
    yc = np.where(t < at, camber / at ** 2 * (2 * at * t - t ** 2), camber / (1 - at) ** 2 * ((1 - 2 * at) + 2 * at * t - t ** 2))
    return yc, yt


def smooth_normals(vertices, indices):
    tri = indices.reshape(-1, 3)
    face = np.cross(vertices[tri[:, 1]] - vertices[tri[:, 0]], vertices[tri[:, 2]] - vertices[tri[:, 0]])
    normals = np.zeros_like(vertices)
    for k in range(3):
        np.add.at(normals, tri[:, k], face)
    return normals / (np.linalg.norm(normals, axis=1, keepdims=True) + 1e-12)


def blade(radius, angle, turn):
    """One blade along the direction `angle` (radians, in the rotor's x-z plane; the axis is y), as two parts (the
    composite and the white tip): [(vertices, normals, indices)] each, smooth inside a part, sharp at the trailing
    edge."""
    radial = np.array([np.cos(angle), 0.0, np.sin(angle)])
    axis = np.array([0.0, 1.0, 0.0])
    ahead = turn * np.cross(axis, radial)                  # the way this blade moves
    t = (1 - np.cos(np.linspace(0, np.pi, SECTION))) / 2   # chord fractions, close at both edges
    s_all = np.unique(np.concatenate([np.linspace(ROOT_AT, 1.0, STATIONS), [TIP_FROM], np.linspace(0.93, 1.0, 6)]))
    rings = []
    for s in s_all:
        c, th = chord(s) * radius, thickness(s)
        beta = np.arctan(PITCH_RATIO / (np.pi * s))
        to_le = np.cos(beta) * ahead + np.sin(beta) * axis        # trailing edge -> leading edge
        up = -np.sin(beta) * ahead + np.cos(beta) * axis          # the forward face
        sweep = -0.05 * radius * max(s - 0.5, 0) ** 2 / 0.25 * ahead
        yc, yt = aerofoil(t, th)
        upper = [(0.35 - tt) * c * to_le + (cy + ty) * c * up for tt, cy, ty in zip(t, yc, yt)]
        lower = [(0.35 - tt) * c * to_le + (cy - ty) * c * up for tt, cy, ty in zip(t, yc, yt)]
        loop = upper[::-1] + lower[1:]                            # trailing edge over the top, round the nose, back under
        rings.append((s, s * radius * radial + sweep + np.array(loop)))
    parts = {'composite': [], 'tip': []}
    for (s0, a), (s1, b) in zip(rings[:-1], rings[1:]):
        mid = (s0 + s1) / 2
        parts['tip' if mid >= TIP_FROM else 'composite'].append((a, b))
    out = {}
    n = 2 * SECTION - 1
    for part, strips in parts.items():
        vertices, indices = [], []
        for a, b in strips:
            base = sum(len(v) for v in vertices)
            vertices += [a, b]
            for k in range(n - 1):
                i0, i1, j0, j1 = base + k, base + k + 1, base + n + k, base + n + k + 1
                indices += [i0, j0, i1, i1, j0, j1]
        if not vertices:
            continue
        v = np.concatenate(vertices)
        idx = np.array(indices, np.uint32)
        # weld the rings shared by neighbouring strips so the surface shades as one
        _, first, inverse = np.unique(np.round(v, 7), axis=0, return_index=True, return_inverse=True)
        v, idx = v[first], inverse.ravel()[idx].astype(np.uint32)
        out[part] = (v, idx)
    # the very tip: close the last ring with a fan
    v, idx = out['tip']
    last = rings[-1][1]
    centre = last.mean(axis=0)
    match = [int(np.argmin(np.linalg.norm(v - p, axis=1))) for p in last]
    v = np.vstack([v, centre])
    fan = [[match[k], match[k + 1], len(v) - 1] for k in range(len(match) - 1)]
    out['tip'] = (v, np.concatenate([idx, np.array(fan, np.uint32).ravel()]))
    return {part: orient(v, idx, radial) for part, (v, idx) in out.items()}


def orient(vertices, indices, radial):
    """Faces wound outward, and their smooth normals: a face's normal points away from the blade's span line (the
    line out along `radial` that every section is drawn round)."""
    tri = indices.reshape(-1, 3)
    face = np.cross(vertices[tri[:, 1]] - vertices[tri[:, 0]], vertices[tri[:, 2]] - vertices[tri[:, 0]])
    centre = vertices[tri].mean(axis=1)
    off = centre - np.outer(centre @ radial, radial)
    if (np.einsum('ij,ij->i', face, off) < 0).mean() > 0.5:
        tri = tri[:, ::-1]
    idx = tri.ravel().astype(np.uint32)
    return vertices, smooth_normals(vertices, idx), idx


def spinner(base_y, shoulder_y, tip_y, radius, sides=32, rings=12):
    """A turned spinner on the rotor axis (y): a cylinder from base_y to shoulder_y, then an ogive to a rounded point.
    It may point either way along the axis."""
    if tip_y < base_y:                                   # pointing down the axis: draw it pointing up, then mirror it
        v, n, idx = spinner(-base_y, -shoulder_y, -tip_y, radius, sides, rings)
        v[:, 1] *= -1
        n[:, 1] *= -1
        return v, n, idx.reshape(-1, 3)[:, ::-1].ravel().copy()
    profile = [(base_y, radius), (shoulder_y, radius)]
    for u in np.linspace(0, 1, rings)[1:]:
        profile.append((shoulder_y + u * (tip_y - shoulder_y), radius * max((1 - u ** 1.8) ** 0.72, 0.0)))
    profile[-1] = (tip_y, 0.0)
    angles = np.linspace(0, 2 * np.pi, sides, endpoint=False)
    v = np.array([[r * np.cos(a), y, r * np.sin(a)] for y, r in profile for a in angles])
    idx = []
    for i in range(len(profile) - 1):
        for k in range(sides):
            a, b = i * sides + k, i * sides + (k + 1) % sides
            c, d = a + sides, b + sides
            idx += [a, c, b, b, c, d]
    idx = np.array(idx, np.uint32)
    # normals of a surface of revolution, from its profile's slope (the cylinder's edge kept sharp by its own ring)
    n = []
    for i, (y, r) in enumerate(profile):
        y0, r0 = profile[max(i - 1, 0)]
        y1, r1 = profile[min(i + 1, len(profile) - 1)]
        if i <= 1:
            y0, r0, y1, r1 = profile[0][0], radius, profile[1][0], radius
        slope = np.array([r1 - r0, y1 - y0])               # d(r, y) along the profile
        normal = np.array([slope[1], -slope[0]])            # outward in (r, y)
        normal /= np.linalg.norm(normal) + 1e-12
        n += [[normal[0] * np.cos(a), normal[1], normal[0] * np.sin(a)] for a in angles]
    return v, np.array(n), idx


def profile_of(points):
    """(base, shoulder, tip, radius) of a spinner drawn by these points in its rotor's frame: the cylinder's two ends
    and the point, along the axis (y)."""
    r = np.hypot(points[:, 0], points[:, 2])
    radius = float(r.max())
    tip = float(points[np.argmin(r), 1])
    ends = points[r > 0.97 * radius, 1]
    lo, hi = float(ends.min()), float(ends.max())
    shoulder, base = (hi, lo) if tip > hi else (lo, hi)
    return base, shoulder, tip, radius


# ---- the document ---------------------------------------------------------------------------------------------

def _add(doc, blob, array, kind, component, target, bounds=False):
    data = np.ascontiguousarray(array).tobytes()
    blob.extend(b'\0' * (-len(blob) % 4))
    doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(data), 'target': target})
    blob.extend(data)
    acc = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': component, 'count': int(len(array)), 'type': kind}
    if bounds:
        acc['min'] = [float(x) for x in array.min(axis=0)]
        acc['max'] = [float(x) for x in array.max(axis=0)]
    doc['accessors'].append(acc)
    return len(doc['accessors']) - 1


def primitive(doc, blob, vertices, normals, indices, material, uv=None):
    attributes = {'POSITION': _add(doc, blob, vertices.astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                  'NORMAL': _add(doc, blob, normals.astype(np.float32), 'VEC3', 5126, 34962)}
    if uv is not None:
        attributes['TEXCOORD_0'] = _add(doc, blob, np.tile(np.asarray(uv, np.float32), (len(vertices), 1)), 'VEC2', 5126, 34962)
    return {'attributes': attributes, 'indices': _add(doc, blob, indices.astype(np.uint32), 'SCALAR', 5125, 34963),
            'material': material, 'mode': 4}


def material(doc, name, colour, roughness, clearcoat=None):
    mat = {'name': name, 'doubleSided': True,
           'pbrMetallicRoughness': {'baseColorFactor': [*colour, 1.0], 'roughnessFactor': roughness, 'metallicFactor': 0.0}}
    if clearcoat:
        mat['extensions'] = {'KHR_materials_clearcoat': {'clearcoatFactor': clearcoat[0], 'clearcoatRoughnessFactor': clearcoat[1]}}
    doc['materials'].append(mat)
    return len(doc['materials']) - 1


def use_extension(doc, name):
    used = doc.setdefault('extensionsUsed', [])
    if name not in used:
        used.append(name)


def refine(doc, blob, rotors):
    """Change the document in place. Returns the record."""
    nodes = {node.get('name'): node for node in doc['nodes']}
    mats = {m.get('name'): i for i, m in enumerate(doc['materials'])}
    composite = material(doc, BLADE, [0.030, 0.034, 0.040], 0.42, clearcoat=(0.35, 0.28))
    tip = material(doc, TIP, [0.86, 0.87, 0.88], 0.36, clearcoat=(0.5, 0.2))
    use_extension(doc, 'KHR_materials_clearcoat')
    record = {'version': VERSION, 'tool': TOOL, 'rotors': {}, 'spinners': {}}
    world = world_matrices(doc)
    index = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    for entry in rotors['nodes']:
        name = entry['name']
        node = nodes[name]
        old = doc['meshes'][node['mesh']]['primitives'][0]
        p = accessor(doc, blob, old['attributes']['POSITION'])
        r = np.hypot(p[:, 0], p[:, 2])
        radius = float(r.max())
        far = p[r > 0.8 * radius]
        ang = np.arctan2(far[:, 2], far[:, 0])
        # the blades' directions: the original's far vertices, gathered by quadrant
        count = 4
        phase = float(np.angle(np.exp(1j * count * ang).mean()) / count)
        drawn = [(part, v, n, idx) for k in range(count)
                 for part, (v, n, idx) in blade(radius, phase + 2 * np.pi * k / count, int(entry.get('turn', 1))).items()]
        # no further out along the aircraft's axes than the original blades: the aircraft's measured extent
        # (asset.json measured_extent_m, which sets its drawn size) stays the original's
        # (across the disc only: along the axis the new blades are thicker, by their pitch, than the flat planks)
        dirs = np.concatenate([world[index[name]][:3, :3].T, -world[index[name]][:3, :3].T], axis=1).T
        dirs[:, 1] = 0.0
        dirs = dirs[np.linalg.norm(dirs, axis=1) > 0.5 * np.linalg.norm(world[index[name]][:3, 0])]
        flat = lambda q: q * np.array([1.0, 0.0, 1.0])
        new = np.concatenate([v for _, v, _, _ in drawn])
        reach = (flat(p) @ dirs.T).max(axis=0) / np.maximum((flat(new) @ dirs.T).max(axis=0), 1e-9)
        shrink = float(min(1.0, reach.min()))
        prims, tris = [], 0
        for part, v, n, idx in drawn:
            v = v * np.array([shrink, 1.0, shrink])
            prims.append(primitive(doc, blob, v, n, idx, composite if part == 'composite' else tip))
            tris += len(idx) // 3
        doc['meshes'].append({'name': name + '_blades', 'primitives': prims})
        node['mesh'] = len(doc['meshes']) - 1
        record['rotors'][name] = {'radius_units': round(radius, 4), 'blades': count, 'phase_deg': round(np.degrees(phase), 2),
                                  'turn': int(entry.get('turn', 1)), 'radial_fit': round(shrink, 4), 'triangles': [int(doc['accessors'][old['indices']]['count'] // 3), tris]}
    # spinners: where the rotor has its own motor node, that node's cone is drawn again as a turned spinner
    welded, colour = [], None
    for entry in rotors['nodes']:
        motor = nodes.get(entry['name'].replace('rotor', 'motor'))
        if motor is None or 'mesh' not in motor:
            welded.append(entry['name'])
            continue
        old = doc['meshes'][motor['mesh']]['primitives'][0]
        q = accessor(doc, blob, old['attributes']['POSITION'])
        colour = np.median(accessor(doc, blob, old['attributes']['TEXCOORD_0']), axis=0)
        v, n, idx = spinner(*profile_of(q))
        doc['meshes'].append({'name': motor['name'] + '_spinner',
                              'primitives': [primitive(doc, blob, v, n, idx, old.get('material', mats[PAINT]), colour)]})
        motor['mesh'] = len(doc['meshes']) - 1
        record['spinners'][motor['name']] = {'triangles': [int(doc['accessors'][old['indices']]['count'] // 3), len(idx) // 3]}
    # Two rotors have their cone welded into the fuselage mesh, which does not tilt: in hover their cone stayed
    # pointing forward beside a disc turned up (seen on the deck, 2026-11-24). That cone is taken out of the fuselage
    # mesh and a spinner is put on the rotor's hinge instead, so that it tilts with the rotor as the others do.
    body = [(i, m) for i, m in world.items() if doc['nodes'][i].get('name') == 'eVTOL' and 'mesh' in doc['nodes'][i]]
    drop = {}                                            # (node, primitive) -> triangles to take out
    for name in welded:
        rotor = index[name]
        hinge = next(i for i, node in enumerate(doc['nodes']) if rotor in node.get('children', []))
        to_rotor = np.linalg.inv(world[rotor])
        frames = []
        for i, m in body:
            for k, prim in enumerate(doc['meshes'][doc['nodes'][i]['mesh']]['primitives']):
                q = accessor(doc, blob, prim['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
                frames.append((i, k, prim, q @ to_rotor[:3, :3].T + to_rotor[:3, 3]))
        q = np.concatenate([f[3][(np.hypot(f[3][:, 0], f[3][:, 2]) < 0.26) & (np.abs(f[3][:, 1]) < 1.2)] for f in frames])
        if not len(q) or colour is None:
            continue
        base, shoulder, tip, radius = profile_of(q)
        lo, hi = sorted((tip, base - 0.01 * np.sign(base - tip)))
        for i, k, prim, local in frames:
            if 'indices' not in prim:
                continue
            inside = (np.hypot(local[:, 0], local[:, 2]) < radius * 1.03) & (local[:, 1] >= lo - 1e-4) & (local[:, 1] <= hi + 1e-4)
            tri = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
            mask = inside[tri].all(axis=1)
            if mask.any():
                drop[(i, k)] = drop.get((i, k), np.zeros(len(tri), bool)) | mask
        v, n, idx = spinner(base, shoulder, tip, radius)
        doc['meshes'].append({'name': name.replace('rotor', 'spinner'), 'primitives': [primitive(doc, blob, v, n, idx, mats[PAINT], colour)]})
        local = np.linalg.inv(world[hinge]) @ world[rotor]
        doc['nodes'].append({'name': name.replace('rotor', 'spinner'), 'mesh': len(doc['meshes']) - 1,
                             'matrix': [float(x) for x in local.T.ravel()]} if not np.allclose(local, np.eye(4)) else
                            {'name': name.replace('rotor', 'spinner'), 'mesh': len(doc['meshes']) - 1})
        doc['nodes'][hinge].setdefault('children', []).append(len(doc['nodes']) - 1)
        record['spinners'][name.replace('rotor', 'spinner')] = {'triangles': [0, len(idx) // 3],
                                                                'replaces': 'cone welded in the eVTOL mesh, which did not tilt'}
    removed = 0
    for (i, k), mask in drop.items():
        prim = doc['meshes'][doc['nodes'][i]['mesh']]['primitives'][k]
        tri = accessor(doc, blob, prim['indices']).astype(np.uint32).reshape(-1, 3)
        prim['indices'] = _add(doc, blob, tri[~mask].ravel(), 'SCALAR', 5125, 34963)
        removed += int(mask.sum())
    record['welded_cone_triangles_removed'] = removed
    # glazing: the KP-2A's tinted windshield
    glass = doc['materials'][mats[GLASS]]
    glass['pbrMetallicRoughness'] = {'baseColorFactor': [0.051, 0.111, 0.168, 0.36], 'roughnessFactor': 0.17, 'metallicFactor': 0.0}
    glass['extensions'] = {**glass.get('extensions', {}), 'KHR_materials_clearcoat': {'clearcoatFactor': 0.48, 'clearcoatRoughnessFactor': 0.14}}
    # paint: clear-coated, as the KP-2A's
    paint = doc['materials'][mats[PAINT]]
    paint['pbrMetallicRoughness']['roughnessFactor'] = 0.36
    paint.setdefault('extensions', {})['KHR_materials_specular'] = {'specularFactor': 0.5}
    paint['extensions']['KHR_materials_clearcoat'] = {'clearcoatFactor': 0.55, 'clearcoatRoughnessFactor': 0.18}
    record.update(glazing={'material': GLASS, 'base_color': [0.051, 0.111, 0.168, 0.36], 'clearcoat': [0.48, 0.14],
                           'was': 'clear_uam_glazing.py alpha 0.12'},
                  paint={'material': PAINT, 'roughness': [0.55, 0.36], 'specular': [0.25, 0.5], 'clearcoat': [0.55, 0.18]},
                  blade_materials={BLADE: 'satin graphite composite', TIP: 'white tips'})
    return record


def write_glb(doc, blob):
    blob = bytes(blob) + b'\0' * (-len(blob) % 4)
    doc['buffers'] = [{'byteLength': len(blob)}]
    js = json.dumps(doc, separators=(',', ':'), ensure_ascii=True).encode()
    js += b' ' * (-len(js) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(blob)) + struct.pack('<I4s', len(js), b'JSON') + js
            + struct.pack('<I4s', len(blob), b'BIN\x00') + blob)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--check', type=Path, help='write the refined model here instead of publishing it')
    parser.add_argument('--model', type=Path, help='refine this model instead of the one asset.json names (with --check)')
    args = parser.parse_args()
    raw_meta = (ASSET / 'asset.json').read_bytes()
    meta = json.loads(raw_meta)
    flight = meta['flight_visual']
    path = args.model or ASSET / flight['path']
    doc, raw = read_glb(path)
    if any(m.get('name') == BLADE for m in doc['materials']):
        print(json.dumps({'skipped': f'{path.name} is already refined'}))
        return
    blob = bytearray(raw)
    record = refine(doc, blob, flight['rotors'])
    record.update(source=path.name, source_sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    out = write_glb(doc, blob)
    if args.check:
        args.check.write_bytes(out)
        print(json.dumps({'written': str(args.check), 'bytes': len(out), **{k: record[k] for k in ('spinners',)},
                          'rotor_1': record['rotors'].get('EVTOL_rotor_1')}, indent=1))
        return
    temporary = path.with_suffix('.glb.tmp')
    temporary.write_bytes(out)
    temporary.replace(path)
    flight.update(sha256=hashlib.sha256(out).hexdigest(), bytes=len(out), exterior_refine=record)
    newline = b'\r\n' if b'\r\n' in raw_meta else b'\n'
    text = json.dumps(meta, ensure_ascii=b'\\u' in raw_meta, indent=2) + '\n'
    (ASSET / 'asset.json').write_bytes(text.encode('utf-8').replace(b'\n', newline))
    print(json.dumps({'published': flight['path'], 'bytes': len(out)}))


if __name__ == '__main__':
    main()
