"""Paint and finish the nine NASA reference aircraft (2026-11-30).

The nine NASA UAM reference vehicles came from OpenVSP as plain parametric surfaces: one blue paint for every
part, and propellers that are flat plates round a disc of a hub (repair_nasa_assets.py, 2026-09). This gives each
of them a livery after a real aircraft of its kind and redraws what is worst about the shapes:

  * paint     every part takes a role (body, belly, stripe, accent, boom, nacelle, duct inside, metal, tyre ...)
              and each aircraft its own colours. The cheat lines on the fuselage are exact planar cuts of its own
              triangles: no vertex of the outer shape moves, the cut points lie on the old edges.
  * rotors    the blades are drawn again by rotor_blades.py from design rules for their kind of rotor (solidity,
              ideal or linear twist, a NACA section thick at the root, a round shank, an erosion strip, the tip of
              the kind), with the rotor's own blade count, diameter and turn and the phase of the old blades. A
              blade starts at the hub or nacelle it turns in and a ducted fan's ends 0.5 % of its radius short of
              the duct wall, both measured from the airframe. Propellers get a spinner, helicopter and large
              multirotor heads a hub, grips, pitch horns and links and a beanie. The node, its name, its frame and
              its turn stay as they were, so the rigs (RotorSpin, tilt hinges) are unchanged.
  * windows   the source chose its window triangles one by one, which left a saw-tooth edge round every window.
              The cabin's own envelope (measured as openvsp_cabin.py measured it) is cut exactly instead: a canopy
              ahead of the first row and a row of side windows with pillars between, in a dark smoked tint.
  * tilting   a tilting nacelle, duct or wing turns about where it is carried, not about its rotor hub as the
              2026-09 rig had it (a 2.3 m nacelle then swung clear of its wing in cruise). The pivot moves onto the
              structure: a nacelle's onto the wing or pylon its shaft line crosses, a duct's onto the plane of the
              strut or vane that carries its hub (a spindle through the fan plane would cut the blades), a tail
              pod's onto its boom. The rest pose is unchanged to the vertex; the hinge and its children are
              re-based. A duct's pivot gets its hardware: a spindle along the tilt axis from the wing tip into the
              duct wall, in a trunnion fairing, with a bearing collar either side. A tilting wing whose root would
              pass through the cabin roof as it turns (the NASA tilt-wing's did, by 0.39 m at hover) is raised by
              the clearance it needs onto a pylon saddle over the roof, its rotors' hubs with it.
  * lights    navigation lenses (red port, green starboard, white tail) and a red beacon, as small lit shapes.
  * inside    the source's analysis volumes inside the hull (fuel tanks, engine groups, payload boxes) are kept,
              in one dark neutral colour.

Liveries are after real aircraft of the same kind; they carry no maker's marks, logos or registration.

    python project_support/tools/visual_assets/refine_nasa_airframes.py [asset_id ...]
    python project_support/tools/visual_assets/refine_nasa_airframes.py --thumbnails [asset_id ...]   (NODE=<node.exe>)

reads each model from data/workspace/visual_assets/nasa_refine_source/<asset_id>/ (the shelf models as they were
before this, which are also the repository's version of 2026-11-30 before the change) and writes the shelf's
model.glb and the model/refine records of its asset.json. Running it again gives the same bytes.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from split_rotor_nodes import read_accessor, read_glb  # noqa: E402
import rotor_blades as RB  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
SHELF = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian'
SOURCE = ROOT / 'data/workspace/visual_assets/nasa_refine_source'
VERSION = 'nasa_livery_20261130'


# ---------------------------------------------------------------------------------------------------- colours

def linear(hex_colour: str) -> list[float]:
    """sRGB '#rrggbb' to the linear factors glTF wants."""
    rgb = [int(hex_colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [round(((c + .055) / 1.055) ** 2.4 if c > .04045 else c / 12.92, 5) for c in rgb]


def paint(hex_colour, *, metal=.06, rough=.34, coat=.55, alpha=None, emissive=None, double=False):
    material = {'pbrMetallicRoughness': {'baseColorFactor': linear(hex_colour) + [1.0 if alpha is None else alpha],
                                         'metallicFactor': metal, 'roughnessFactor': rough}}
    if coat:
        material['extensions'] = {'KHR_materials_clearcoat': {'clearcoatFactor': coat, 'clearcoatRoughnessFactor': .08}}
    if alpha is not None:
        material['alphaMode'] = 'BLEND'
    if emissive:
        material['emissiveFactor'] = linear(emissive)
    if double or alpha is not None:
        material['doubleSided'] = True
    return material


# The parts every aircraft shares, whatever its livery.
COMMON = {
    'Blade': ('#1c1e21', dict(metal=.15, rough=.38, coat=.3)),            # carbon composite
    'Spinner_Metal': ('#b9bfc5', dict(metal=.4, rough=.38, coat=.2)),
    'Pillar': ('#15181b', dict(metal=.1, rough=.25, coat=.8)),             # blacked-out window frames
    'Metal': ('#aab1b8', dict(metal=.7, rough=.36, coat=0)),               # struts, shafts, grips
    'Metal_Dark': ('#3b4147', dict(metal=.45, rough=.42, coat=0)),         # stators, vanes, rotor heads
    'Tyre': ('#1a1b1d', dict(metal=0, rough=.86, coat=0)),
    'Duct_Inner': ('#2b3034', dict(metal=.1, rough=.55, coat=0)),
    'Rub_Ring': ('#5b6168', dict(metal=.6, rough=.45, coat=0)),             # the duct wall where the blade tips pass
    'Erosion': ('#c9ced3', dict(metal=.85, rough=.3, coat=0)),               # leading-edge erosion strips (nickel)
    'Spindle': ('#8d949b', dict(metal=.9, rough=.28, coat=0)),               # tilt spindles (steel)
    'Interior': ('#2a2d31', dict(metal=0, rough=.8, coat=0)),
    'Glazing': ('#0c1218', dict(metal=0, rough=.05, coat=.9, alpha=.74)),
    'Light_Red': ('#ff2a14', dict(metal=0, rough=.25, coat=0, emissive='#ff2a14')),
    'Light_Green': ('#1cff5a', dict(metal=0, rough=.25, coat=0, emissive='#1cff5a')),
    'Light_White': ('#ffffff', dict(metal=0, rough=.25, coat=0, emissive='#fff7e8')),
}

# One livery per aircraft, after a real aircraft of its kind (no marks of any maker). Lines on the fuselage are in
# its own proportions: u runs 0 at the tail to 1 at the nose, v 0 at the keel to 1 at the crown. A line passes
# through its height at u = 0.6 (the cabin) and rises toward the tail by `slope` (v per unit u, negative = rising aft).
#   belly    (v, slope): below it the belly colour
#   stripe_line (gap, slope, width): a band whose top edge is `gap` below the window sill, from span[0] to span[1] in u
#   spinner  the colour of the spinner on each rotor, or None where the nacelle already ends in one
#   pillars  'dark' for blacked-out window frames, 'body' for frames in the body colour
LIVERIES = {
    'nasa_lift_cruise': dict(
        after='Wisk Generation 6 and Cora: a warm white airframe and one signal-yellow line',
        body='#f3f4f1', belly='#c4c9ce', stripe='#f2b230', accent='#f2b230', boom='#eceeed', nacelle='#b9bfc5',
        belly_line=(.18, .0), stripe_line=(.05, -.22, .045), span=(.02, .86), spinner='body', pillars='dark',
        tail_fin='accent_tip', tips=None),
    'nasa_multi_tiltrotor': dict(
        after='Joby S4: a white airframe and nacelles, a charcoal belly and a slate pinstripe',
        body='#f5f6f7', belly='#3b4148', stripe='#5f7f9f', accent='#5f7f9f', boom='#f5f6f7', nacelle='#e4e7ea',
        belly_line=(.22, .06), stripe_line=(.06, .0, .025), span=(.0, 1.0), spinner=None, pillars='dark',
        tail_fin='accent_tip', tips=None),
    'nasa_qsmr': dict(
        after='Bell 525 and Airbus H160 in executive dark: graphite with a champagne line',
        body='#363a3f', belly='#22252a', stripe='#c9b27c', accent='#c9b27c', boom='#363a3f', nacelle='#2b2f34',
        body_finish=dict(metal=.45, rough=.32), belly_line=(.2, .0), stripe_line=(.05, -.18, .035), span=(.0, .97),
        spinner='Metal_Dark', pillars='dark', tips='#f2c230', heli=True),
    'nasa_quadrotor_collflap': dict(
        after='EHang 216 and air-ambulance multirotors: white with a crimson belly',
        body='#f5f5f3', belly='#c21f32', stripe='#c21f32', accent='#c21f32', boom='#f5f5f3', nacelle='#2b2f34',
        belly_line=(.26, .0), stripe_line=(.05, .0, .03), span=(.0, 1.0), spinner=None, pillars='dark',
        tail_fin='accent_tip', tips='#f5f5f3'),
    'nasa_quadrotor_rpm': dict(
        after='Volocopter VoloCity: white with a cobalt line and pale grey booms',
        body='#f4f5f6', belly='#cdd3d8', stripe='#2d6cdf', accent='#2d6cdf', boom='#bcc3ca', nacelle='#2b2f34',
        belly_line=(.22, .0), stripe_line=(.05, .0, .035), span=(.0, 1.0), spinner=None, pillars='dark',
        tail_fin='accent_tip', tips='#f4f5f6'),
    'nasa_side_by_side': dict(
        after='Kaman K-MAX: signal red over a white belly, a black line between',
        body='#b5262c', belly='#ecece8', stripe='#1b1d20', accent='#1b1d20', boom='#b5262c', nacelle='#3a3f45',
        belly_line=(.22, .0), stripe_line=(.05, .0, .04), span=(.0, 1.0), spinner='Metal_Dark', pillars='dark',
        duct='nacelle', tips='#f2c230', heli=True),
    'nasa_tiltduct_cross': dict(
        after='Lilium Jet in a darker scheme: pearl grey over navy, navy ducts',
        body='#d9dde1', belly='#1f3550', stripe='#f4f6f7', accent='#1f3550', boom='#1f3550', nacelle='#3a4046',
        belly_line=(.26, .05), stripe_line=(.06, .05, .02), span=(.0, 1.0), spinner=None, pillars='dark',
        duct='boom', tips=None),
    'nasa_tiltduct_direct': dict(
        after='Lilium Jet: a white airframe, dark duct throats and a teal flash',
        body='#f4f6f6', belly='#d3d9dc', stripe='#12857f', accent='#12857f', boom='#f4f6f6', nacelle='#3a4046',
        belly_line=(.22, .0), stripe_line=(.05, -.2, .04), span=(.04, .9), spinner=None, pillars='dark',
        duct='body', tips=None),
    'nasa_tiltwing': dict(
        after='Airbus A3 Vahana: white over graphite with an orange flash',
        body='#f2f3f4', belly='#3a3f46', stripe='#e8672c', accent='#e8672c', boom='#f2f3f4', nacelle='#3a3f46',
        belly_line=(.26, .04), stripe_line=(.05, .04, .035), span=(.06, .95), spinner='body', pillars='dark',
        tail_fin='accent_tip', tips=None),
}


# ------------------------------------------------------------------------------------------------- the source

def node_matrix(node) -> np.ndarray:
    if 'matrix' in node:
        return np.array(node['matrix'], float).reshape(4, 4, order='F')
    x, y, z, w = node.get('rotation', [0, 0, 0, 1])
    r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    m = np.eye(4)
    m[:3, :3] = r @ np.diag(node.get('scale', [1, 1, 1]))
    m[:3, 3] = node.get('translation', [0, 0, 0])
    return m


class Source:
    """The model as it came: nodes, their world matrices and their primitives as arrays."""

    def __init__(self, path: Path):
        self.doc, self.bin = read_glb(path)
        self.nodes = self.doc['nodes']
        self.world, self.parent = {}, {}

        def walk(i, parent_matrix, parent):
            self.world[i] = parent_matrix @ node_matrix(self.nodes[i])
            self.parent[i] = parent
            for child in self.nodes[i].get('children', []):
                walk(child, self.world[i], i)
        for root in self.doc['scenes'][self.doc.get('scene', 0)]['nodes']:
            walk(root, np.eye(4), None)
        self.root = self.doc['scenes'][self.doc.get('scene', 0)]['nodes'][0]

    def index(self, name):
        return next(i for i, n in enumerate(self.nodes) if n.get('name') == name)

    def primitives(self, i):
        """(positions, normals, triangles, material name) of a node, in the node's own frame."""
        out = []
        node = self.nodes[i]
        if 'mesh' not in node:
            return out
        for p in self.doc['meshes'][node['mesh']]['primitives']:
            if p.get('mode', 4) != 4:
                continue
            pos = np.asarray(read_accessor(self.doc, self.bin, p['attributes']['POSITION']), float)
            nrm = (np.asarray(read_accessor(self.doc, self.bin, p['attributes']['NORMAL']), float)
                   if 'NORMAL' in p['attributes'] else vertex_normals(pos, np.arange(len(pos)).reshape(-1, 3)))
            tri = (np.asarray(read_accessor(self.doc, self.bin, p['indices']), int).reshape(-1, 3)
                   if 'indices' in p else np.arange(len(pos)).reshape(-1, 3))
            material = self.doc['materials'][p['material']]['name'] if 'material' in p else None
            out.append((pos, nrm, tri, material))
        return out


def vertex_normals(pos, tri):
    n = np.zeros_like(pos)
    face = np.cross(pos[tri[:, 1]] - pos[tri[:, 0]], pos[tri[:, 2]] - pos[tri[:, 0]])
    for k in range(3):
        np.add.at(n, tri[:, k], face)
    length = np.linalg.norm(n, axis=1, keepdims=True)
    return np.where(length > 1e-12, n / np.maximum(length, 1e-12), [0, 1, 0])


def to_world(matrix, pos, nrm):
    p = pos @ matrix[:3, :3].T + matrix[:3, 3]
    rot = matrix[:3, :3] / np.cbrt(np.linalg.det(matrix[:3, :3]))
    n = nrm @ rot.T
    return p, n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def to_local(matrix, pos, nrm):
    return to_world(np.linalg.inv(matrix), pos, nrm)


# ------------------------------------------------------------------------------------------- triangle soups

def soup(pos, nrm, tri):
    """Triangles as (T, 3, 3) positions and normals."""
    return pos[tri], nrm[tri]


def weld(positions, normals):
    """A triangle soup back to an indexed mesh (vertices equal to 1e-6 in position and normal are one)."""
    p = positions.reshape(-1, 3)
    n = normals.reshape(-1, 3)
    key = np.round(np.c_[p, n * 1e3] * 1e6).astype(np.int64)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    return p[first], n[first], inverse.reshape(-1, 3)


def cut(positions, normals, distance):
    """Split a soup along a plane: `distance(points) -> signed distance`. Returns (above, below), each a soup.
    A triangle that crosses is cut exactly at the plane; normals are interpolated along its edges."""
    d = distance(positions.reshape(-1, 3)).reshape(-1, 3)
    up_all, down_all = (d >= 0).all(1), (d <= 0).all(1)
    above = [(positions[up_all], normals[up_all])]
    below = [(positions[down_all & ~up_all], normals[down_all & ~up_all])]
    crossing = np.where(~up_all & ~down_all)[0]
    extra_up, extra_down = [], []
    for t in crossing:
        p, n, s = positions[t], normals[t], d[t]
        polys = {True: [], False: []}
        for k in range(3):
            a, b = k, (k + 1) % 3
            side_a = s[a] >= 0
            polys[side_a].append((p[a], n[a]))
            if (s[a] >= 0) != (s[b] >= 0):
                f = s[a] / (s[a] - s[b])
                q = p[a] + (p[b] - p[a]) * f
                m = n[a] + (n[b] - n[a]) * f
                m = m / max(np.linalg.norm(m), 1e-12)
                polys[True].append((q, m))
                polys[False].append((q, m))
        for side, target in ((True, extra_up), (False, extra_down)):
            poly = polys[side]
            for i in range(1, len(poly) - 1):
                target.append(([poly[0][0], poly[i][0], poly[i + 1][0]], [poly[0][1], poly[i][1], poly[i + 1][1]]))
    for target, extra in ((above, extra_up), (below, extra_down)):
        if extra:
            target.append((np.array([e[0] for e in extra]), np.array([e[1] for e in extra])))
    return join(above), join(below)


def join(parts):
    parts = [x for x in parts if len(x[0])]
    if not parts:
        return np.zeros((0, 3, 3)), np.zeros((0, 3, 3))
    return np.concatenate([x[0] for x in parts]), np.concatenate([x[1] for x in parts])


def keep(soup_, planes):
    """The part of a soup on the positive side of every plane, and the rest."""
    inside, outside = soup_, []
    for plane in planes:
        if not len(inside[0]):
            break
        inside, out = cut(inside[0], inside[1], plane)
        outside.append(out)
    return inside, join(outside)


def envelope(points):
    """The cabin, measured as openvsp_cabin.py measured it (2026-09), in model metres with the nose on +X: the run
    of the fuselage that stays above 80 % of its widest, its floor, the window sill and roof line and the first row."""
    lo, hi = points.min(0), points.max(0)
    span = hi[0] - lo[0]
    widths = []
    for step in range(20):
        a, b = lo[0] + span * step / 20, lo[0] + span * (step + 1) / 20
        band = points[(points[:, 0] >= a) & (points[:, 0] < b)]
        widths.append(0.0 if not len(band) else float(np.ptp(band[:, 2])))
    widest = max(widths)
    keep_ = [k for k, w in enumerate(widths) if w > widest * .8]
    x0, x1 = lo[0] + span * min(keep_) / 20, lo[0] + span * (max(keep_) + 1) / 20
    band = points[(points[:, 0] >= x0) & (points[:, 0] <= x1)]
    blo, bhi = band.min(0), band.max(0)
    height = bhi[1] - blo[1]
    floor = blo[1] + height * .16
    low, high = floor + height * .18, floor + height * .72
    return {'x0': float(x0), 'x1': float(x1), 'height': float(height), 'floor': float(floor), 'low': float(low),
            'high': float(high), 'first_row': float(x1 - (x1 - x0) * .22),
            'v_sill': float((low - lo[1]) / (hi[1] - lo[1]))}


# --------------------------------------------------------------------------------------------- new shapes

def ellipsoid(centre, radii, rings=10, segments=16):
    profile = [(radii[0] * math.sin(t), -radii[1] * math.cos(t)) for t in np.linspace(.02, math.pi - .02, rings)]
    v, t = RB.lathe(profile, segments)
    v = v * [1, 1, radii[2] / radii[0]] + centre
    return v, t


# -------------------------------------------------------------------------------------------- the refiner

def role_of(name: str, material: str | None) -> str:
    """What a source part is, from its OpenVSP name and its old material."""
    n = name.lower()
    if 'disk' in n or 'disc' in n:
        return 'drop'          # actuator disks are analysis surfaces, not shape
    if material == 'AeroDT_Glazing':
        return 'glass'
    if name.startswith(('Cabin_', 'AeroDT_Cabin', 'Retired_Cabin')):
        return 'cabin'
    tyre = any(w in n.replace('retired', '') for w in ('wheel', 'tire', 'tyre'))   # not the 'tire' in 'retired'
    if material == 'AeroDT_Gear':
        return 'tyre' if tyre else 'gear'
    if tyre:
        return 'tyre'
    if 'fuselage' in n:
        return 'fuselage'
    if material == 'AeroDT_Duct' and 'duct' in n and 'strut' not in n:
        return 'duct'
    if any(w in n for w in ('fueltank', 'enginegroup', 'payload', 'seat', 'propulsion')):
        return 'suspect'
    if material == 'AeroDT_Duct':
        if 'duct' in n and 'strut' not in n:
            return 'duct'
        return 'nacelle'
    if any(w in n for w in ('vane', 'strut', 'shaft', 'strake')):
        return 'metal_dark'
    if any(w in n for w in ('hub', 'motor', 'cowling', 'notar', 'inlet')):
        return 'nacelle'
    if any(w in n for w in ('support', 'pylon', 'boom')):
        return 'boom'
    if any(w in n for w in ('tail', 'fin')) and 'horz' not in n:
        return 'tail'
    return 'surface'      # wings, canards, horizontal tails, strakes


class Refiner:
    def __init__(self, asset_id: str):
        self.id = asset_id
        self.livery = LIVERIES[asset_id]
        self.meta = json.loads((SOURCE / asset_id / 'asset.json').read_text(encoding='utf-8'))
        self.src = Source(SOURCE / asset_id / 'model.glb')
        self.materials, self.material_index = [], {}
        self.meshes, self.accessors, self.views, self.blob = [], [], [], bytearray()
        self.report = {'parts': {}, 'rotors': [], 'lights': []}
        hull, cabin = [], None
        for i, node in enumerate(self.src.nodes):
            if 'fuselage' in node.get('name', '').lower() and 'mesh' in node and i in self.src.world:
                prims = self.src.primitives(i)
                pts = []
                for p, n, t, m in prims:
                    wp, wn = to_world(self.src.world[i], p, n)
                    hull.append(wp[t])
                    pts.append(wp)
                pts = np.concatenate(pts)
                volume = float(np.prod(np.ptp(pts, 0)))
                glazed = any(m == 'AeroDT_Glazing' for *_, m in prims)
                if cabin is None or (glazed, volume) > (cabin[0], cabin[1]):
                    cabin = (glazed, volume, i, pts)
        self.hull = np.concatenate(hull)                  # the closed skin, glass included, for inside tests
        rotor_names = {sp['name'] for sp in self.meta['rotors']['nodes']}
        self.static = []                                  # (node, world points) of every part that does not turn
        for i, node in enumerate(self.src.nodes):
            name = node.get('name', '')
            if 'mesh' not in node or i not in self.src.world or name in rotor_names or name.startswith(('Cabin', 'AeroDT_Cabin')):
                continue
            prims = self.src.primitives(i)
            if role_of(name, prims[0][3] if prims else None) in ('drop', 'cabin'):
                continue
            self.static.append((i, np.concatenate([to_world(self.src.world[i], p, n)[0] for p, n, t, m in prims])))
        self.cabin_node = cabin[2]
        pts = cabin[3]
        self.box = pts.min(0), pts.max(0)
        self.envelope = envelope(pts)

    def inside(self, i) -> float:
        """The share of a part's points that lie inside the fuselage skin (a ray to +Z crosses it an odd number
        of times)."""
        pts = np.concatenate([to_world(self.src.world[i], p, n)[0] for p, n, t, m in self.src.primitives(i)])
        pts = pts[:: max(1, len(pts) // 160)]
        a, b, c = self.hull[:, 0], self.hull[:, 1], self.hull[:, 2]
        inside = 0
        for q in pts:
            v0, v1, v2 = b[:, :2] - a[:, :2], c[:, :2] - a[:, :2], q[:2] - a[:, :2]
            den = v0[:, 0] * v1[:, 1] - v1[:, 0] * v0[:, 1]
            ok = np.abs(den) > 1e-12
            safe = np.where(ok, den, 1)
            u = np.where(ok, (v2[:, 0] * v1[:, 1] - v1[:, 0] * v2[:, 1]) / safe, -1)
            w = np.where(ok, (v0[:, 0] * v2[:, 1] - v2[:, 0] * v0[:, 1]) / safe, -1)
            hit = ok & (u >= 0) & (w >= 0) & (u + w <= 1)
            z = a[:, 2] + u * (b[:, 2] - a[:, 2]) + w * (c[:, 2] - a[:, 2])
            inside += int(np.count_nonzero(hit & (z > q[2])) % 2)
        return inside / len(pts)

    # -- materials
    def material(self, role: str) -> int:
        if role in self.material_index:
            return self.material_index[role]
        lv = self.livery
        finish = lv.get('body_finish', {})
        if role in COMMON:
            colour, options = COMMON[role]
            if role == 'Blade' and lv.get('blade'):
                colour = lv['blade']
            m = paint(colour, **options)
        elif role == 'Blade_Tip':
            m = paint(lv['tips'], metal=.05, rough=.4, coat=.2)
        elif role in ('body', 'belly', 'stripe', 'accent', 'boom', 'nacelle'):
            options = dict(metal=finish.get('metal', .06), rough=finish.get('rough', .34))
            if role == 'nacelle':
                options = dict(metal=.35, rough=.4)
            m = paint(lv[role], **options)
        elif role.startswith('Cabin:'):
            m = copy.deepcopy(next(x for x in self.src.doc['materials'] if x['name'] == role[6:]))
            m['name'] = role[6:]
            self.material_index[role] = len(self.materials)
            self.materials.append(m)
            return self.material_index[role]
        else:
            raise KeyError(role)
        m['name'] = 'NASA_Livery_' + role if not role.startswith(('Light', 'Glazing')) else 'NASA_' + role
        self.material_index[role] = len(self.materials)
        self.materials.append(m)
        return self.material_index[role]

    # -- buffer
    def accessor(self, values, kind):
        values = np.asarray(values)
        if kind == 'index':
            values = values.astype(np.uint32 if values.max(initial=0) > 65535 else np.uint16).reshape(-1)
            data, component, typ, target = values.tobytes(), (5125 if values.dtype == np.uint32 else 5123), 'SCALAR', 34963
        else:
            values = values.astype(np.float32).reshape(-1, 3)
            data, component, typ, target = values.tobytes(), 5126, 'VEC3', 34962
        while len(self.blob) % 4:
            self.blob.append(0)
        self.views.append({'buffer': 0, 'byteOffset': len(self.blob), 'byteLength': len(data), 'target': target})
        self.blob += data
        acc = {'bufferView': len(self.views) - 1, 'componentType': component, 'count': int(len(values)), 'type': typ}
        if kind == 'position':
            # exactly the float32 values (a rounded bound is an invalid accessor to the glTF validator)
            acc['min'] = [float(x) for x in values.min(0)]
            acc['max'] = [float(x) for x in values.max(0)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

    def mesh(self, name, parts):
        """parts: [(positions, normals, triangles, material index)] in one node's frame."""
        primitives = []
        for pos, nrm, tri, mat in parts:
            if not len(tri):
                continue
            primitives.append({'attributes': {'POSITION': self.accessor(pos, 'position'),
                                              'NORMAL': self.accessor(nrm, 'normal')},
                               'indices': self.accessor(tri, 'index'), 'material': mat})
        if not primitives:
            return None
        self.meshes.append({'name': name, 'primitives': primitives})
        return len(self.meshes) - 1

    # -- the fuselage's livery
    def uv(self, points):
        lo, hi = self.box
        return (points[:, 0] - lo[0]) / (hi[0] - lo[0]), (points[:, 1] - lo[1]) / (hi[1] - lo[1])

    def line(self, height, slope):
        """Signed distance (in v) above the line through `height` at u = 0.6 rising aft by `slope`."""
        return lambda pts: (lambda u, v: v - (height + slope * (u - .6)))(*self.uv(pts))

    def windows(self, P, N):
        """Cut the cabin's windows out of the whole skin: (glass, pillars, rest), each a soup in model space."""
        env, lv = self.envelope, self.livery
        x0, x1, low, high, first = env['x0'], env['x1'], env['low'], env['high'], env['first_row']
        h = env['height']
        rest = (P, N)
        glass, pillars = [], []
        # the windscreen: everything ahead of the first row, above the sill; an A pillar behind it
        canopy, rest = keep(rest, [lambda q: q[:, 0] - (first + .05), lambda q: q[:, 1] - low])
        glass.append(canopy)
        a_pillar, rest = keep(rest, [lambda q: q[:, 0] - (first - .04), lambda q: (first + .05) - q[:, 0],
                                     lambda q: q[:, 1] - low])
        pillars.append(a_pillar)
        # the side windows, between the sill and the roof line, with pillars between them
        start, end = x0 + .12 * (x1 - x0), first - .04
        if end - start > .5:
            count = max(1, round((end - start) / .95))
            pillar = .09
            width = (end - start - (count - 1) * pillar) / count
            top, bottom = high - .04 * h, low + .03 * h
            frame, rest = keep(rest, [lambda q: q[:, 0] - (start - .05), lambda q: end - q[:, 0],
                                      lambda q: q[:, 1] - (bottom - .035), lambda q: (top + .035) - q[:, 1]])
            for k in range(count):
                a = start + k * (width + pillar)
                b = a + width
                pane, frame = keep(frame, [lambda q, a=a: q[:, 0] - a, lambda q, b=b: b - q[:, 0],
                                           lambda q: q[:, 1] - bottom, lambda q: top - q[:, 1]])
                glass.append(pane)
            pillars.append(frame)
        return join(glass), join(pillars), rest

    def fuselage_parts(self, i, prims):
        lv = self.livery
        world = self.src.world[i]
        Ps, Ns = [], []
        for pos, nrm, tri, material in prims:
            wp, wn = to_world(world, pos, nrm)
            P, N = soup(wp, wn, tri)
            Ps.append(P); Ns.append(N)
        P, N = np.concatenate(Ps), np.concatenate(Ns)
        parts = []
        if i == self.cabin_node:
            glass, pillars, (P, N) = self.windows(P, N)
            parts += [(glass[0], glass[1], 'Glazing'),
                      (pillars[0], pillars[1], 'Pillar' if lv.get('pillars') == 'dark' else 'body')]
        upper, belly = cut(P, N, self.line(*lv['belly_line']))
        parts.append((belly[0], belly[1], 'belly'))
        gap, slope, width = lv['stripe_line']
        top = self.envelope['v_sill'] - gap
        u0, u1 = lv['span']
        over, under = cut(upper[0], upper[1], self.line(top, slope))
        band, below = cut(under[0], under[1], self.line(top - width, slope))
        after_start, before_start = cut(band[0], band[1], lambda q: self.uv(q)[0] - u0)
        inside, after_end = cut(after_start[0], after_start[1], lambda q: u1 - self.uv(q)[0])
        parts += [(over[0], over[1], 'body'), (below[0], below[1], 'body'), (before_start[0], before_start[1], 'body'),
                  (after_end[0], after_end[1], 'body'), (inside[0], inside[1], 'stripe')]
        out = []
        for Q, M, role in parts:
            if not len(Q):
                continue
            lp, ln = to_local(world, Q.reshape(-1, 3), M.reshape(-1, 3))
            v, n, t = weld(lp.reshape(-1, 3, 3), ln.reshape(-1, 3, 3))
            out.append((v, n, t, self.material(role)))
        return self.merge(out)

    @staticmethod
    def merge(parts):
        """Primitives of the same material in one node become one."""
        by = {}
        for v, n, t, m in parts:
            by.setdefault(m, []).append((v, n, t))
        out = []
        for m, items in by.items():
            vs, ns, ts, base = [], [], [], 0
            for v, n, t in items:
                vs.append(v); ns.append(n); ts.append(t + base); base += len(v)
            out.append((np.concatenate(vs), np.concatenate(ns), np.concatenate(ts), m))
        return out

    # -- ducts: the throat dark, the outside in the livery
    def duct_parts(self, i, prims, role):
        world = self.src.world[i]
        pts = np.concatenate([to_world(world, p, n)[0] for p, n, t, m in prims])
        hub, axis = self.nearest_rotor(pts.mean(0))
        if np.linalg.norm(pts.mean(0) - hub) > .5 * np.ptp(pts, 0).max():
            return [(p, n, t, self.material(self.livery.get('nacelle_role', 'nacelle'))) for p, n, t, m in prims]
        width = .045 * np.ptp(pts, 0).max()            # the band the blade tips sweep, either side of the plane
        out = []
        for pos, nrm, tri, _ in prims:
            wp, wn = to_world(world, pos, nrm)
            centre = wp[tri].mean(1)
            face_n = wn[tri].mean(1)
            rel = centre - hub
            radial = rel - np.outer(rel @ axis, axis)
            inner = (face_n * radial).sum(1) < 0
            out.append((pos, nrm, tri[~inner], self.material(role)))
            P, N = soup(wp, wn, tri[inner])
            band, rest = keep((P, N), [lambda q: width - (q - hub) @ axis, lambda q: width + (q - hub) @ axis])
            for (Q, M), part in ((band, 'Rub_Ring'), (rest, 'Duct_Inner')):
                if len(Q):
                    lp, ln = to_local(world, Q.reshape(-1, 3), M.reshape(-1, 3))
                    out.append((*weld(lp.reshape(-1, 3, 3), ln.reshape(-1, 3, 3)), self.material(part)))
        return self.compact(out)

    def nearest_rotor(self, centre):
        """Hub and shaft of the rotor nearest a point (the parts under one hinge share its origin, so the part's
        own centre is used, not its node's)."""
        best = None
        for spec in self.meta['rotors']['nodes']:
            j = self.src.index(spec['name'])
            m = self.src.world[j]
            d = np.linalg.norm(m[:3, 3] - centre)
            if best is None or d < best[0]:
                best = (d, m[:3, 3], m[:3, 1] / np.linalg.norm(m[:3, 1]))
        return best[1], best[2]

    @staticmethod
    def compact(parts):
        out = []
        for pos, nrm, tri, m in parts:
            if not len(tri):
                continue
            used, inverse = np.unique(tri.reshape(-1), return_inverse=True)
            out.append((pos[used], nrm[used], inverse.reshape(-1, 3), m))
        return Refiner.merge(out)

    # -- rotors
    def rotor_kind(self, i, spec):
        if self.livery.get('heli'):
            return 'heli'
        if self.id.startswith('nasa_tiltduct'):
            return 'fan'
        if self.id == 'nasa_quadrotor_rpm':
            return 'multirotor_fixed'           # rigid rotors governed by their speed: fixed pitch, one helix
        if self.id.startswith('nasa_quadrotor'):
            return 'multirotor'                 # collective and flapping: a helicopter's blade
        if 'tilt' in self.meta['rotors']:
            return 'proprotor'
        shaft = self.src.world[i][:3, 1]
        return 'lift' if abs(shaft[1]) / np.linalg.norm(shaft) > .7 else 'cruise'

    def surroundings(self, i, radius, centre_words=('hub', 'nacelle', 'motor', 'spinner')):
        """What a rotor turns in, in its own frame: the radius of the hub, nacelle or puck it sits on at the blade
        plane (only parts named as a centre body count: a boom or a fuselage passing under a rotor is not its hub),
        and the inner radius of a duct round it (None without one)."""
        inverse = np.linalg.inv(self.src.world[i])
        hub_r, duct_r = 0.0, None
        for j, pts in self.static:
            local = pts @ inverse[:3, :3].T + inverse[:3, 3]
            axial, radial = local[:, 1], np.hypot(local[:, 0], local[:, 2])
            near = np.abs(axial) < .12 * radius
            core = near & (radial < .35 * radius)
            if core.any() and any(w in self.src.nodes[j].get('name', '').lower() for w in centre_words):
                hub_r = max(hub_r, float(radial[core].max()))
            ring = (np.abs(axial) < .05 * radius) & (radial > .75 * radius) & (radial < 1.35 * radius)
            if ring.any():
                inner = float(radial[ring].min())
                duct_r = inner if duct_r is None else min(duct_r, inner)
        return hub_r, duct_r

    def rotor_parts(self, i, spec):
        prims = self.src.primitives(i)
        pos = np.concatenate([p for p, n, t, m in prims])
        scale = float(np.cbrt(np.linalg.det(self.src.world[i][:3, :3])))
        radius = spec['declared_diameter'] / 2 / scale
        kind = self.rotor_kind(i, spec)
        blades = int(spec['blades'])
        turn = int(spec['turn'])
        # the old blades' phase: the angle of the blade-count harmonic of the outer half
        r = np.hypot(pos[:, 0], pos[:, 2])
        theta = np.arctan2(pos[:, 2], pos[:, 0])
        far = r > .5 * radius
        phase = float(np.angle(np.sum(r[far] * np.exp(1j * blades * theta[far]))) / blades)
        heli = kind in ('heli', 'multirotor', 'multirotor_fixed')
        hub_r, duct_r = self.surroundings(i, radius, ('hub',) if heli else ('hub', 'nacelle', 'motor', 'spinner'))
        tip = radius
        if kind == 'fan' and duct_r:
            tip = duct_r - .005 * radius        # tip clearance 0.5 % of the radius
        spin_role = self.livery.get('spinner')
        k = RB.KINDS[kind]
        if heli:
            root = max(.16 * tip, hub_r * 1.2)
            shank_from = .8 * root
        elif kind == 'fan':
            root = max(hub_r * .98, .25 * tip)  # the fan blade grows out of the centre body
            shank_from = root
        else:
            spinner_r = max(hub_r * .92, .09 * tip) if spin_role else max(hub_r, .09 * tip)
            root = spinner_r + .05 * tip
            shank_from = .7 * spinner_r
        tips = self.livery.get('tips') if heli else None
        bodies = {'blade': [], 'strip': [], 'tip': []}
        for b in range(blades):
            v, tris = RB.blade(kind, tip, blades, phase + 2 * math.pi * b / blades, turn, root=root, hub=shank_from,
                               tip_band=.06 if tips else 0.0)
            for key, t in tris.items():
                if len(t):
                    bodies[key].append((v, t))
        parts = []
        for key, role in (('blade', 'Blade'), ('strip', 'Erosion'), ('tip', 'Blade_Tip')):
            if bodies[key]:
                v, t = RB.merge(bodies[key])
                parts.append(self.flat_part(*compact_mesh(v, t), role))
        if heli:
            head = RB.rotor_head(tip, blades, phase, root, turn)
            for key, role in (('hub', 'Metal_Dark'), ('grip', 'Metal'), ('link', 'Metal'),
                              ('beanie', spin_role or 'Metal_Dark')):
                parts.append(self.flat_part(*head[key], role))
        elif spin_role and kind != 'fan':
            length = {'lift': 1.15, 'cruise': 1.9, 'proprotor': 1.6}.get(kind, 1.3) * spinner_r
            v, t = RB.spinner(spinner_r, length)
            parts.append(self.flat_part(v, t, spin_role))
        k75 = RB.design(kind, tip, blades)[1]
        self.report['rotors'].append({
            'node': spec['name'], 'kind': kind, 'blades': blades, 'turn': turn, 'phase_deg': round(math.degrees(phase), 1),
            'tip_radius_m': round(tip * scale, 3), 'declared_radius_m': round(radius * scale, 3),
            'root_m': round(root * scale, 3), 'hub_m': round(hub_r * scale, 3),
            'duct_inner_m': round(duct_r * scale, 3) if duct_r else None,
            'solidity': k['sigma'], 'chord75_m': round(k75 * scale, 3), 'pitch75_deg': k['pitch75']})
        return self.merge(parts)

    def flat_part(self, v, t, role, smooth=True):
        return (v, vertex_normals(v, t), t, self.material(role))

    # -- lights
    def lights(self):
        """Navigation lenses at the outermost points of the airframe either side (red port at -Z, green
        starboard at +Z; on the part that carries them, so a tilting wing takes its lights with it), a white
        tail light and a red beacon on the crown."""
        src = self.src
        lights = []
        extreme = None
        for i, pts in self.static:
            if role_of(src.nodes[i].get('name', ''), None) in ('tyre', 'gear', 'inside', 'suspect'):
                continue
            z = np.abs(pts[:, 2])
            k = int(np.argmax(z))
            if extreme is None or z[k] > extreme[0]:
                extreme = (z[k], i, pts[k])
        _, i, point = extreme
        for sign, role in ((-1, 'Light_Red'), (1, 'Light_Green')):
            # half sunk into the tip, so the aircraft's overall size (asset.json reference_extent_m) stays as it was
            centre = np.array([point[0], point[1], sign * (abs(point[2]) - .035)])
            lights.append((src.parent[i], centre, role, 'AeroDT_Light_' + ('Port' if sign < 0 else 'Starboard')))
        body = np.concatenate([pts for j, pts in self.static if j == self.cabin_node] or
                              [to_world(src.world[self.cabin_node], p, n)[0] for p, n, t, m in src.primitives(self.cabin_node)])
        tail = body[np.argmin(body[:, 0])]
        lights.append((src.root, tail + [.03, 0, 0], 'Light_White', 'AeroDT_Light_Tail'))
        mid = body[np.abs(body[:, 0] - (body[:, 0].min() + .45 * np.ptp(body[:, 0]))) < .25]
        top = mid[np.argmax(mid[:, 1])] if len(mid) else body[np.argmax(body[:, 1])]
        lights.append((src.root, top + [0, .035, 0], 'Light_Red', 'AeroDT_Beacon'))
        return lights

    # -- tilting assemblies
    def descendants(self, i):
        out = []
        for c in self.src.nodes[i].get('children', []):
            out.append(c)
            out += self.descendants(c)
        return out

    def tilt_plan(self):
        """For each tilt hinge: where it should turn (world, rest pose), its tilt axis, and the hardware to draw.
        Returns [(hinge index, pivot, axis, [(world vertices, triangles, role, 'static'|'tilting', name)])]."""
        src = self.src
        plans = []
        for h in self.meta['rotors'].get('tilt', {}).get('nodes', []):
            i = src.index(h['name'])
            parent = src.world[src.parent[i]]
            axis = parent[:3, 0] / np.linalg.norm(parent[:3, 0])
            kids = self.descendants(i)
            names = {k: src.nodes[k].get('name', '').lower() for k in kids}
            rotors = [k for k in kids if names[k].startswith('aerodt_rotor_')]
            pivot = src.world[i][:3, 3].copy()
            parts = []
            fixed = [(j, pts) for j, pts in self.static if j not in kids]
            tilting = [(j, pts) for j, pts in self.static if j in kids]
            if any('wing' in names[k] for k in kids):
                lift = self.wing_clearance(i, h, pivot, axis, [pts for j, pts in tilting if 'wing' in names[j]])
                parts = self.wing_saddle(pivot + [0, lift, 0], axis)
                plans.append((i, pivot + [0, lift, 0], axis, parts, lift))
                continue
            if not rotors:
                continue
            w = src.world[rotors[0]]
            hub, shaft = w[:3, 3], w[:3, 1] / np.linalg.norm(w[:3, 1])

            def along_shaft(pts):
                rel = pts - hub
                s_ = rel @ shaft
                return s_, np.linalg.norm(rel - np.outer(s_, shaft), axis=1)
            carriers = [pts for j, pts in tilting if any(w_ in names[j] for w_ in ('strut', 'hvane'))]
            duct = [pts for j, pts in tilting if names[j].startswith('vsp_duct_') or 'duct_' in names[j] and 'strut' not in names[j]]
            pods = [pts for j, pts in tilting if any(w_ in names[j] for w_ in ('nacelle', 'motor'))]
            if duct and carriers:
                # a duct turns in the plane of the strut or vane that carries its hub, behind the fan
                s_c = float(np.mean([along_shaft(c)[0].mean() for c in carriers]))
                pivot = hub + s_c * shaft
                parts = self.spindle(pivot, axis, np.concatenate(duct), fixed, through=True)
            elif pods:
                pod = np.concatenate(pods)
                s_pod, lat_pod = along_shaft(pod)
                lo = float(s_pod[lat_pod < .5].min()) if (lat_pod < .5).any() else -.3
                best = None
                for j, pts in fixed:
                    s_, lat = along_shaft(pts)
                    sel = (lat < .45) & (s_ > lo - .2) & (s_ < .05)
                    if sel.any():
                        k = int(np.argmin(np.where(sel, lat, np.inf)))
                        if best is None or lat[k] < best[0]:
                            best = (float(lat[k]), float(s_[k]))
                # onto the wing or pylon the shaft line crosses; failing that, the pod's own rear end on its boom
                s_p = best[1] if best else lo
                s_p = min(max(s_p, lo - .1), 0.0)
                pivot = hub + s_p * shaft
                parts = []
            plans.append((i, pivot, axis, parts, 0.0))
        return plans

    def wing_clearance(self, i, hinge, pivot, axis, wing):
        """How far a tilting wing must rise so that, at every tilt from hover to cruise, nothing of it over the
        cabin comes within 6 cm of the roof."""
        if not wing:
            return 0.0
        wing = np.concatenate(wing)
        body = np.concatenate([pts for j, pts in self.static if j == self.cabin_node])
        need = 0.0
        for tilt in range(0, 91, 10):
            a = math.radians(tilt * hinge.get('sign', -1) + hinge.get('offset_deg', 0))
            rel = wing - pivot
            q = pivot + rel * math.cos(a) + np.cross(axis, rel) * math.sin(a) + np.outer(rel @ axis, axis) * (1 - math.cos(a))
            over = q[np.abs(q[:, 2]) < np.ptp(body[:, 2]) / 2 + .1][::3]
            for point in over:
                col = body[(np.abs(body[:, 0] - point[0]) < .08) & (np.abs(body[:, 2] - point[2]) < .08)]
                if len(col):
                    need = max(need, float(col[:, 1].max()) + .06 - point[1])
        return float(round(need + .03, 2)) if need > 0 else 0.0

    def spindle(self, pivot, axis, carried, fixed, through):
        """A steel spindle along the tilt axis at the pivot, with a bearing collar on the fixed side and one on
        the tilting side. through=True: from the fixed structure beside the part (a wing tip beside a duct) into
        the part's wall; False: across the part itself (a nacelle on a wing or pylon), proud of it either side."""
        rel = carried - pivot
        a_c = rel @ axis
        lat_c = np.linalg.norm(rel - np.outer(a_c, axis), axis=1)
        near_c = lat_c < .25
        if not near_c.any():
            return []
        span = max(np.ptp(carried, 0))
        radius = float(np.clip(.045 * span, .045, .11))
        out = []
        if through:
            side = 1.0 if (np.sign(pivot[2]) or 1) > 0 else -1.0      # outboard along the axis
            inboard = -side * axis if abs(axis[2]) > .5 else -axis
            # the duct wall on the inboard side, and the fixed structure beyond it
            a_in = (rel[near_c] @ inboard)
            wall = float(a_in.max())
            reach = None
            for j, pts in fixed:
                r2 = pts - pivot
                a_f = r2 @ inboard
                lat_f = np.linalg.norm(r2 - np.outer(r2 @ axis, axis), axis=1)
                sel = (lat_f < .3) & (a_f > wall - .05) & (a_f < wall + 1.0)
                if sel.any():
                    v = float(a_f[sel].min())
                    reach = v if reach is None else min(reach, v)
            if reach is None:
                return []
            start, end = wall - .12, reach + .25
            out.append((*cylinder(pivot + inboard * start, inboard, end - start, radius), 'Spindle', 'static', 'spindle'))
            # the trunnion fairing round it, from the wing tip out to the duct wall, rounded at the duct end
            length = max(reach + .2 - (wall + .03), .1)
            fr = radius * 2.3
            profile = [(0, 0)] + [(fr * math.sin(t), fr * (1 - math.cos(t))) for t in np.linspace(.1, math.pi / 2, 6)] + \
                      [(fr, length), (0, length)]
            fv, ft = RB.lathe(profile, 24)
            out.append((RB.along(fv, pivot + inboard * (wall + .03), inboard), ft, self.livery.get('duct', 'body')
                        if self.livery.get('duct') in ('body', 'boom', 'nacelle') else 'body', 'static', 'trunnion'))
            # the bearings are inside the wing tip and the duct wall (a collar on the outside cut through the
            # wing's skin as a dark crescent)
        # a nacelle on a wing or pylon: the spindle and its bearings are inside the structure, as on a tiltrotor's
        # wing tip; nothing is drawn (external collars read as eyes on the nacelle)
        return out

    def wing_saddle(self, pivot, axis):
        """A tilting wing's pivot on the cabin roof: a spindle along the tilt axis and a streamlined saddle fairing
        from the roof up to it."""
        body = np.concatenate([pts for j, pts in self.static if j == self.cabin_node])
        near = body[(np.abs(body[:, 0] - pivot[0]) < .35) & (np.abs(body[:, 2]) < .25)]
        roof = float(near[:, 1].max()) if len(near) else pivot[1] - .2
        height = max(pivot[1] - roof + .08, .12)
        out = []
        v, t = RB.lathe([(0, 0)] + [(math.sin(a) * .5, -math.cos(a) * 1.0 + 1.0) for a in np.linspace(.05, math.pi - .05, 14)]
                        + [(0, 2.0)], 24)
        # unit lathe along +Y of length 2 and radius .5 -> stretch: length 1.6 m along x, width .55 m, height `height`
        v = np.c_[(v[:, 1] - 1.0) * .8, v[:, 0] * 2 * height, v[:, 2] * .55]
        v[:, 1] = np.maximum(v[:, 1], -.25 * height)
        out.append((v + [pivot[0], roof - .02, pivot[2]], t, 'body', 'static', 'saddle'))
        out.append((*cylinder(pivot - axis * .45, axis, .9, .075), 'Spindle', 'static', 'spindle'))
        for sgn in (-1, 1):
            out.append((*cylinder(pivot + axis * sgn * .3 - axis * .04, axis, .08, .14), 'Metal_Dark', 'tilting',
                        f'bearing_{"a" if sgn < 0 else "b"}'))
        return out

    def raise_hinge(self, nodes, i, lift):
        """Carry hinge i and all it holds up by `lift` metres (world), unchanged otherwise."""
        src = self.src
        node = nodes[i]
        parent = src.world[src.parent[i]]
        shift = np.linalg.inv(parent[:3, :3]) @ np.array([0, lift, 0])
        node['translation'] = [round(float(x), 7) for x in np.add(node.get('translation', [0, 0, 0]), shift)]
        return parent @ node_matrix(node)

    def repivot(self, nodes, i, pivot):
        """Move hinge i's origin onto `pivot` (world, rest pose) and re-base its children so nothing moves at rest."""
        src = self.src
        node = nodes[i]
        assert 'matrix' not in node, node.get('name')
        parent = src.world[src.parent[i]]
        local = node_matrix(node)
        new_t = (np.linalg.inv(parent) @ np.r_[pivot, 1])[:3]
        shift = np.linalg.inv(local[:3, :3]) @ (local[:3, 3] - new_t)
        node['translation'] = [round(float(x), 7) for x in new_t]
        for c in node.get('children', []):
            assert 'matrix' not in nodes[c], nodes[c].get('name')
            nodes[c]['translation'] = [round(float(x), 7) for x in np.add(nodes[c].get('translation', [0, 0, 0]), shift)]
        new_local = node_matrix(node)
        return parent @ new_local

    # -- the whole model
    def build(self) -> dict:
        src = self.src
        rotor_names = {s['name']: s for s in self.meta['rotors']['nodes']}
        nodes = copy.deepcopy(src.nodes)
        counts = {}
        for i, node in enumerate(nodes):
            if 'mesh' not in node:
                continue
            if i not in src.world:                 # not in the scene (retired parts): nothing to draw
                node.pop('mesh')
                counts['unreachable'] = counts.get('unreachable', 0) + 1
                continue
            name = node.get('name', '')
            if name in rotor_names:
                parts = self.rotor_parts(i, rotor_names[name])
                role = 'rotor'
            else:
                prims = src.primitives(i)
                role = role_of(name, prims[0][3] if prims else None)
                if role == 'drop':
                    parts = []
                elif any(m == 'AeroDT_Glazing' for *_, m in prims) or role == 'fuselage':
                    parts = self.fuselage_parts(i, prims)
                    role = 'fuselage'
                elif role == 'cabin':
                    parts = [(p, n, t, self.material('Cabin:' + m)) for p, n, t, m in prims]
                elif role == 'duct':
                    parts = self.duct_parts(i, prims, self.livery.get('duct', 'body'))
                else:
                    if role == 'suspect':
                        share = self.inside(i)
                        role = 'inside' if share > .9 else 'boom'
                        self.report.setdefault('inside_share', {})[name] = round(share, 2)
                    target = {'tyre': 'Tyre', 'gear': 'Metal', 'inside': 'Interior', 'metal_dark': 'Metal_Dark',
                              'nacelle': 'nacelle', 'boom': 'boom',
                              'tail': 'body', 'surface': 'body', 'glass': 'Glazing'}[role]
                    if role == 'nacelle' and 'cowling' in name.lower() and self.livery.get('duct'):
                        target = self.livery['duct']
                    parts = [(p, n, t, self.material(target)) for p, n, t, m in prims]
                    if role == 'tail' and self.livery.get('tail_fin') == 'accent_tip' and upright(self.src, i, prims):
                        parts = self.tail_tip(i, prims)
            counts[role] = counts.get(role, 0) + 1
            mesh = self.mesh(name, parts)
            if mesh is None:
                node.pop('mesh', None)
            else:
                node['mesh'] = mesh
        # lights: new nodes under the part they belong to, in that part's frame (before the tilt work below, which
        # re-bases a hinge's children, lights included, or carries them up with a raised wing)
        for parent, centre, role, name in self.lights():
            frame = src.world[parent]
            local = (np.linalg.inv(frame) @ np.r_[centre, 1])[:3]
            scale = float(np.cbrt(np.linalg.det(frame[:3, :3])))
            radius = (.055 if 'Beacon' not in name else .06) / scale
            v, t = ellipsoid([0, 0, 0], [radius, radius * (.6 if 'Beacon' in name else 1), radius], 8, 12)
            mesh = self.mesh(name, [(v, vertex_normals(v, t), t, self.material(role))])
            nodes.append({'name': name, 'mesh': mesh, 'translation': local.round(6).tolist()})
            nodes[parent].setdefault('children', []).append(len(nodes) - 1)
            self.report['lights'].append({'name': name, 'at_m': np.round(centre, 3).tolist()})
        # tilting assemblies: pivots onto the structure, and their hardware
        self.report['tilt'] = []
        self.raised = {}
        for i, pivot, axis, parts, lift in self.tilt_plan():
            before = self.src.world[i][:3, 3]
            if lift:
                hinge_world = self.raise_hinge(nodes, i, lift)
                for k in self.descendants(i):
                    self.raised[self.src.nodes[k].get('name')] = float(lift)
            else:
                hinge_world = self.repivot(nodes, i, pivot)
            parent = self.src.parent[i]
            for v, t, role, side, label in parts:
                frame = hinge_world if side == 'tilting' else self.src.world[parent]
                local = v @ np.linalg.inv(frame)[:3, :3].T + np.linalg.inv(frame)[:3, 3]
                mesh = self.mesh(f"{nodes[i]['name']}_{label}", [(local, vertex_normals(local, t), t, self.material(role))])
                nodes.append({'name': f"AeroDT_Tilt_{nodes[i]['name'].replace('AeroDT_', '')}_{label}", 'mesh': mesh})
                owner = i if side == 'tilting' else parent
                nodes[owner].setdefault('children', []).append(len(nodes) - 1)
            self.report['tilt'].append({'hinge': nodes[i]['name'], 'pivot_moved_m': round(float(np.linalg.norm(pivot - before)), 3),
                                        'raised_m': float(lift), 'pivot_m': np.round(pivot, 3).tolist(), 'hardware': [p[4] for p in parts]})
        self.report['parts'] = counts
        doc = {'asset': {'version': '2.0', 'generator': f'AeroDT refine_nasa_airframes.py ({VERSION})'},
               'scene': 0, 'scenes': copy.deepcopy(src.doc['scenes']), 'nodes': nodes, 'meshes': self.meshes,
               'materials': self.materials, 'accessors': self.accessors, 'bufferViews': self.views,
               'buffers': [{'byteLength': len(self.blob)}], 'extensionsUsed': ['KHR_materials_clearcoat']}
        return doc

    def tail_tip(self, i, prims):
        """A vertical tail painted in the accent colour above 70 % of its height."""
        world = self.src.world[i]
        pts = np.concatenate([to_world(world, p, n)[0] for p, n, t, m in prims])
        y0 = pts[:, 1].min() + .7 * np.ptp(pts[:, 1])
        out = []
        for pos, nrm, tri, _ in prims:
            wp, wn = to_world(world, pos, nrm)
            P, N = soup(wp, wn, tri)
            top, low = cut(P, N, lambda q: q[:, 1] - y0)
            for (Q, M), role in ((top, 'accent'), (low, 'body')):
                if not len(Q):
                    continue
                lp, ln = to_local(world, Q.reshape(-1, 3), M.reshape(-1, 3))
                v, n, t = weld(lp.reshape(-1, 3, 3), ln.reshape(-1, 3, 3))
                out.append((v, n, t, self.material(role)))
        return self.merge(out)


def cylinder(start, axis, length, radius, segments=20):
    """A closed cylinder from `start` along `axis` for `length` (world)."""
    v, t = RB.lathe([(0, 0), (radius, 0), (radius, length), (0, length)], segments)
    return RB.along(v, np.asarray(start, float), axis), t


def compact_mesh(v, t):
    used, inverse = np.unique(t.reshape(-1), return_inverse=True)
    return v[used], inverse.reshape(-1, 3)


def upright(src, i, prims):
    pts = np.concatenate([to_world(src.world[i], p, n)[0] for p, n, t, m in prims])
    return np.ptp(pts[:, 1]) > .8 * np.ptp(pts[:, 2])


def write(path: Path, doc: dict, blob: bytearray) -> bytes:
    body = bytes(blob) + b'\0' * (-len(blob) % 4)
    doc['buffers'][0]['byteLength'] = len(blob)
    text = json.dumps(doc, separators=(',', ':')).encode('utf-8')
    text += b' ' * (-len(text) % 4)
    out = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(text) + 8 + len(body))
    out += struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', len(body), 0x004E4942) + body
    path.write_bytes(out)
    return out


def refine(asset_id: str, out_folder: Path | None = None) -> dict:
    r = Refiner(asset_id)
    doc = r.build()
    folder = out_folder or SHELF / asset_id
    from bake_cockpit_footwell import bake
    profile = json.loads((SHELF / asset_id / 'asset.json').read_bytes())['cockpit']
    bake(doc, r.blob, asset_id, profile)
    data = write(folder / 'model.glb', doc, r.blob)
    sha = hashlib.sha256(data).hexdigest()
    source_sha = hashlib.sha256((SOURCE / asset_id / 'model.glb').read_bytes()).hexdigest()
    triangles = sum(doc['accessors'][p['indices']]['count'] // 3 for m in doc['meshes'] for p in m['primitives'])
    r.report['raised'] = r.raised
    before = sum((r.src.doc['accessors'][p['indices']]['count'] // 3) for m in r.src.doc['meshes'] for p in m['primitives'] if 'indices' in p)
    return {'asset_id': asset_id, 'sha256': sha, 'bytes': len(data), 'source_sha256': source_sha,
            'triangles': [before, triangles], 'materials': [m['name'] for m in doc['materials']], **r.report}


def record_form(asset_id: str):
    """The shelf asset.json and how it is written (these records are two-space JSON with CRLF line ends and no
    newline at the end); refuses a record in any other form rather than reformat it."""
    path = SHELF / asset_id / 'asset.json'
    raw = path.read_bytes()
    meta = json.loads(raw)
    text = raw.decode('utf-8')
    crlf = '\r\n' in text
    body = text.replace('\r\n', '\n')
    end = body[len(body.rstrip('\n')):]
    if json.dumps(meta, ensure_ascii=False, indent=2) != body.rstrip('\n'):
        raise SystemExit(f'{asset_id}: asset.json is not in the form this tool writes; nothing written')
    return path, meta, crlf, end


def record(asset_id: str, result: dict) -> None:
    """The shelf asset.json: the model's hash and size, and what was done (the rest of the record as it is)."""
    path, meta, crlf, end = record_form(asset_id)
    lv = LIVERIES[asset_id]
    meta['model'].update(bytes=result['bytes'], sha256=result['sha256'])
    source_hubs = {n['name']: n['hub'] for n in json.loads((SOURCE / asset_id / 'asset.json').read_text(encoding='utf-8'))['rotors']['nodes']}
    for spec in meta['rotors']['nodes']:
        lift = result.get('raised', {}).get(spec['name'], 0.0)
        spec['hub'] = [source_hubs[spec['name']][0], source_hubs[spec['name']][1] + lift, source_hubs[spec['name']][2]]
    meta['refine'] = {
        'tool': 'project_support/tools/visual_assets/refine_nasa_airframes.py', 'version': VERSION,
        'source_sha256': result['source_sha256'],
        'livery': {'after': lv['after'], 'colours': {k: lv[k] for k in ('body', 'belly', 'stripe', 'accent', 'boom', 'nacelle')},
                   'window_frames': lv.get('pillars'),
                   'blade_tips': lv.get('tips'), 'marks': 'none: no maker, operator or NASA insignia'},
        'rotors': 'Blades redrawn from blade count, declared diameter and the measured phase of the source blades; '
                  'node names, frames and turn directions unchanged.',
        'triangles': {'before': result['triangles'][0], 'after': result['triangles'][1]},
        'tilt': result.get('tilt', []),
    }
    text = json.dumps(meta, ensure_ascii=False, indent=2) + end
    path.write_bytes((text.replace('\n', '\r\n') if crlf else text).encode('utf-8'))


def thumbnails(ids, node='node'):
    """Each shelf model's library picture, drawn from the GLB by render_aircraft_views.cjs (front quarter, studio
    light) and cut to the 760 x 428 the records had; its record's thumbnail and validation updated."""
    import os
    import subprocess
    import tempfile
    from PIL import Image
    for asset_id in ids:
        path, meta, crlf, end = record_form(asset_id)
        folder = SHELF / asset_id
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run([node, str(Path(__file__).with_name('render_aircraft_views.cjs')), '--model', str(folder / 'model.glb'),
                            '--out', tmp, '--views', 'front_quarter', '--validate', 'yes'], check=True, capture_output=True)
            report = json.loads((Path(tmp) / 'render.json').read_text(encoding='utf-8'))
            image = Image.open(Path(tmp) / 'front_quarter.png').convert('RGB')
            # cut round what was drawn (not the backdrop), with a margin, at the records' 760:428
            pixels = np.asarray(image).astype(int)
            drawn = np.abs(pixels - pixels[2, 2]).sum(2) > 18
            ys, xs = np.where(drawn)
            cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
            half_w = max((xs.max() - xs.min()) * .56, (ys.max() - ys.min()) * .56 * 760 / 428)
            half_h = half_w * 428 / 760
            box = tuple(int(round(v)) for v in (cx - half_w, cy - half_h, cx + half_w, cy + half_h))
            framed = Image.new('RGB', (box[2] - box[0], box[3] - box[1]), tuple(int(c) for c in pixels[2, 2]))
            framed.paste(image, (-box[0], -box[1]))
            framed.resize((760, 428), Image.LANCZOS).save(folder / 'thumbnail.jpg', quality=88, optimize=True)
        data = (folder / 'thumbnail.jpg').read_bytes()
        meta['thumbnail'] = {'path': 'thumbnail.jpg', 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
                             'width': 760, 'height': 428,
                             'view': 'Refined model (refine_nasa_airframes.py), front quarter, three.js studio light in headless Edge'}
        v = meta.setdefault('validation', {})
        v.update(gltf_validator='passed' if not report['gltf']['errors'] else 'failed',
                 gltf_validator_version=report['gltf']['version'], gltf_errors=report['gltf']['errors'],
                 gltf_warnings=report['gltf']['warnings'], browser_sha256=report['sha256'])
        text = json.dumps(meta, ensure_ascii=False, indent=2) + end
        path.write_bytes((text.replace('\n', '\r\n') if crlf else text).encode('utf-8'))
        print(asset_id, 'thumbnail', len(data), 'gltf', report['gltf'])


if __name__ == '__main__':
    if sys.argv[1:2] == ['--thumbnails']:
        import os
        thumbnails(sys.argv[2:] or sorted(LIVERIES), os.environ.get('NODE', 'node'))
        raise SystemExit
    ids = sys.argv[1:] or sorted(LIVERIES)
    for asset_id in ids:
        record_form(asset_id)                  # every record checked before anything is written
    for asset_id in ids:
        result = refine(asset_id)
        record(asset_id, result)
        print(json.dumps({k: result[k] for k in ('asset_id', 'bytes', 'triangles', 'parts')}, ensure_ascii=False))
