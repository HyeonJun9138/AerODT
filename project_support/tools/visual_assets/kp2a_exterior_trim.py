"""KP-2A exterior trim (2026-11-25): marks, doors and the small fittings of a certified aircraft.

- Marks: the side marks move aft of the cabin doors onto the clean aft fuselage (no longer cut by the door seam),
  re-projected onto the real skin (ray cast) with smooth normals and sized from the artwork's own opaque bounds.
  The logo images are the protected originals. The two wing-top rows (the user's layout) stay as they are.
- Doors: the exposed titanium hinge knuckles become two painted, streamlined hinge fairings split at the pin
  line (the aft half turns with the door); the handle becomes a flush paddle in body paint inside a hairline
  gap, with a finger pocket and a keyed lock; an EXIT placard sits above it.
- Fittings: anti-collision beacons (top and belly), VHF blade antennas, a GPS antenna, a pitot-static probe,
  static ports, a charging-port door and NO STEP stencils on the inboard wing.

Units are the model's file units (display = x 1.795). +x nose, +y up, +z starboard.
"""
from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from kp2a_detail_geometry import MeshBatch, unit
from kp2a_scale import METRES_PER_UNIT
from split_rotor_nodes import add_accessor, read_accessor

VERSION = "kp2a_exterior_trim_20261125"

# Side marks on the aft fuselage, centred between the door (x .10) and the service panel's aft edge.
# As large as that panel allows (the user asked for large side marks): about 1.6 m displayed.
SIDE_MARKS = {"KP2A_LogoDecal_2_GEN_VARIABLE_restored": {"side": -1, "x": -.43, "y": .94, "width": .90},
              "KP2A_LogoDecal_1_GEN_VARIABLE_restored": {"side": 1, "x": -.43, "y": .94, "width": .92}}
# Wing-top marks on the outer panels (outboard of the booms), reading root to tip on the starboard wing.
TOP_MARKS = {"KP2A_Top_KADA_restored": {"side": 1}, "KP2A_Top_VIBUM_restored": {"side": -1}}
TOP_SPAN = (1.95, 3.15)                 # |z| between the boom fillet and the tip fin


# ---- skin projection -----------------------------------------------------------------------------------------
class Skin:
    """Ray-cast projection onto a triangle soup (world coordinates)."""

    def __init__(self, triangles):
        from kp2a_surface_finish import _scene
        self.scene = _scene(np.asarray(triangles, float))

    def project(self, points, normal, reach=4.0):
        """First skin hit along -normal from far outside (the rays start beyond the whole airframe)."""
        from kp2a_surface_finish import _cast
        points = np.asarray(points, float).reshape(-1, 3)
        n = np.broadcast_to(np.asarray(normal, float), points.shape)
        t, _ = _cast(self.scene, points + n * reach, -n)
        if not np.all(np.isfinite(t)):
            raise ValueError(f"KP-2A trim: {int((~np.isfinite(t)).sum())} points miss the skin")
        return points + n * reach - n * t[:, None]


def _grid_normals(P, outward):
    """Smooth normals of a (rows, cols, 3) grid from central differences, facing `outward`."""
    du = np.gradient(P, axis=1)
    dv = np.gradient(P, axis=0)
    n = np.cross(du, dv)
    n /= np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-12)
    flip = np.einsum("ijk,k->ij", n, np.asarray(outward, float)) < 0
    n[flip] *= -1
    return n


def _grid_faces(rows, cols, P, outward):
    faces = []
    for r in range(rows - 1):
        for c in range(cols - 1):
            a, b, d, e = r * cols + c, r * cols + c + 1, (r + 1) * cols + c, (r + 1) * cols + c + 1
            faces += [(a, b, e), (a, e, d)]
    faces = np.asarray(faces)
    flat = P.reshape(-1, 3)
    tri = flat[faces]
    fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    if np.mean(fn @ np.asarray(outward, float)) < 0:
        faces = faces[:, ::-1]
    return faces


def _write_textured(doc, binary, P, N, UV, faces, material, node=None, to_local=None, name=None, parent=None):
    """One indexed POSITION/NORMAL/TEXCOORD_0 primitive; replaces `node`'s mesh or makes a new node."""
    P = np.asarray(P, float).reshape(-1, 3)
    N = np.asarray(N, float).reshape(-1, 3)
    if to_local is not None:
        P = (np.c_[P, np.ones(len(P))] @ to_local.T)[:, :3]
        N = N @ np.linalg.inv(to_local[:3, :3])
        N /= np.linalg.norm(N, axis=1, keepdims=True)
    primitive = {"attributes": {
        "POSITION": add_accessor(doc, binary, P.tolist(), kind="VEC3", component=5126, target=34962),
        "NORMAL": add_accessor(doc, binary, N.tolist(), kind="VEC3", component=5126, target=34962),
        "TEXCOORD_0": add_accessor(doc, binary, np.asarray(UV, float).reshape(-1, 2).tolist(), kind="VEC2",
                                   component=5126, target=34962)},
        "indices": add_accessor(doc, binary, [(int(i),) for i in np.asarray(faces).reshape(-1)], kind="SCALAR",
                                component=5125, target=34963),
        "material": material, "mode": 4}
    if node is not None:
        doc["meshes"][doc["nodes"][node]["mesh"]]["primitives"] = [primitive]
        return node
    doc["meshes"].append({"name": name, "primitives": [primitive]})
    doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1})
    index = len(doc["nodes"]) - 1
    if parent is None:
        doc["scenes"][doc.get("scene", 0)]["nodes"].append(index)
    else:
        doc["nodes"][parent].setdefault("children", []).append(index)
    return index


def decal_grid(skin, centre, u_axis, v_axis, normal, width, height, uv_rect, cols=40, rows=8, standoff=.0008):
    """A decal of width x height (u along the text, v up the text) projected onto the skin.

    uv_rect = (u0, v0, u1, v1) in image coordinates (v down), the artwork's box."""
    s = np.linspace(0, 1, cols)
    t = np.linspace(0, 1, rows)
    S, T = np.meshgrid(s, t)
    flat = (np.asarray(centre)[None, None] + (S[..., None] - .5) * width * np.asarray(u_axis)
            + (T[..., None] - .5) * height * np.asarray(v_axis))
    P = skin.project(flat.reshape(-1, 3), normal).reshape(rows, cols, 3)
    N = _grid_normals(P, normal)
    P = P + N * standoff
    u0, v0, u1, v1 = uv_rect
    UV = np.dstack((u0 + S * (u1 - u0), v1 - T * (v1 - v0)))
    return P, N, UV, _grid_faces(rows, cols, P, normal)


# ---- artwork -------------------------------------------------------------------------------------------------
def _material_image(doc, binary, material):
    texture = doc["textures"][doc["materials"][material]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
    view = doc["bufferViews"][doc["images"][texture["source"]]["bufferView"]]
    start = view.get("byteOffset", 0)
    return Image.open(io.BytesIO(bytes(binary[start:start + view["byteLength"]]))).convert("RGBA")


def artwork_box(image, margin=6):
    """(uv rect, aspect width/height) of the opaque artwork."""
    alpha = np.asarray(image)[..., 3]
    ys, xs = np.where(alpha > 20)
    w, h = image.size
    x0, x1 = max(xs.min() - margin, 0), min(xs.max() + 1 + margin, w)
    y0, y1 = max(ys.min() - margin, 0), min(ys.max() + 1 + margin, h)
    return (x0 / w, y0 / h, x1 / w, y1 / h), (x1 - x0) / (y1 - y0)


def stencil_atlas():
    """NO STEP (dark grey) and EXIT (signal red) on a transparent 512 x 256 sheet; returns png, uv rects."""
    image = Image.new("RGBA", (512, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    try:
        font = ImageFont.truetype("arialbd.ttf", 84)
    except OSError:
        font = ImageFont.load_default()
    rects = {}
    for row, (key, text, colour) in enumerate((("no_step", "NO STEP", (38, 42, 46, 255)),
                                               ("exit", "EXIT", (196, 22, 28, 255)))):
        x0, y0, x1, y1 = draw.textbbox((0, 0), text, font=font)
        ox, oy = (512 - (x1 - x0)) // 2 - x0, row * 128 + (128 - (y1 - y0)) // 2 - y0
        draw.text((ox, oy), text, font=font, fill=colour)
        m = 4
        rects[key] = ((ox + x0 - m) / 512, (oy + y0 - m) / 256, (ox + x1 + m) / 512, (oy + y1 + m) / 256)
        rects[key + "_aspect"] = (x1 - x0 + 2 * m) / (y1 - y0 + 2 * m)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue(), rects


def _add_texture(doc, binary, png, name):
    binary.extend(b"\0" * (-len(binary) % 4))
    offset = len(binary)
    binary.extend(png)
    doc["bufferViews"].append({"buffer": 0, "byteOffset": offset, "byteLength": len(png)})
    doc.setdefault("images", []).append({"name": name, "mimeType": "image/png", "bufferView": len(doc["bufferViews"]) - 1})
    doc.setdefault("samplers", []).append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})
    doc.setdefault("textures", []).append({"name": name, "sampler": len(doc["samplers"]) - 1, "source": len(doc["images"]) - 1})
    return len(doc["textures"]) - 1


def trim_materials(doc, binary, mats):
    png, rects = stencil_atlas()
    texture = _add_texture(doc, binary, png, "KP2A_stencils")
    doc["materials"].append({"name": "KP2A_stencils", "alphaMode": "BLEND", "doubleSided": False,
                             "pbrMetallicRoughness": {"baseColorTexture": {"index": texture}, "metallicFactor": 0,
                                                      "roughnessFactor": .45}})
    out = dict(mats, stencils=len(doc["materials"]) - 1, stencil_rects=rects)
    doc["materials"].append({"name": "KP2A_beacon_lens", "emissiveFactor": [.55, .02, .02],
                             "pbrMetallicRoughness": {"baseColorFactor": [.62, .03, .03, 1], "metallicFactor": 0,
                                                      "roughnessFactor": .08}})
    out["beacon"] = len(doc["materials"]) - 1
    return out


# ---- marks ---------------------------------------------------------------------------------------------------
def _node(doc, name):
    found = [i for i, n in enumerate(doc["nodes"]) if n.get("name") == name]
    if len(found) != 1:
        raise ValueError(f"KP-2A mark not found once: {name}")
    return found[0]


def _node_triangles(doc, binary, worlds, index):
    out = []
    for p in doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]:
        q = np.asarray(read_accessor(doc, binary, p["attributes"]["POSITION"]), float)
        q = (np.c_[q, np.ones(len(q))] @ worlds[index].T)[:, :3]
        out.append(q[np.asarray(read_accessor(doc, binary, p["indices"]), int).reshape(-1, 3)])
    return np.concatenate(out)


def _named_triangles(doc, binary, worlds, suffix):
    index = [i for i, n in enumerate(doc["nodes"]) if n.get("name", "").endswith(suffix) and "mesh" in n]
    if len(index) != 1:
        raise ValueError(f"KP-2A part not found once: {suffix}")
    return _node_triangles(doc, binary, worlds, index[0])


def place_marks(doc, binary, worlds, top_marks=False):
    """Re-project the side logo decals aft of the doors (same nodes, same protected images). The outer-wing
    placement of the top marks is kept as an option (top_marks=True); the build keeps the user's top rows."""
    body = Skin(_named_triangles(doc, binary, worlds, "KP2A_Parts_KP2A_Body"))
    wing_tri = _named_triangles(doc, binary, worlds, "KP2A_Parts_KP2A_Wing")
    wing = Skin(wing_tri)
    record = {}
    for name, spec in SIDE_MARKS.items():
        index = _node(doc, name)
        material = doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"][0]["material"]
        rect, aspect = artwork_box(_material_image(doc, binary, material))
        side = spec["side"]
        width = spec["width"]
        height = width / aspect
        u = np.array([side * 1., 0, 0])            # reads toward the nose on the starboard side, aft on port
        P, N, UV, F = decal_grid(body, [spec["x"], spec["y"], 0], u, [0, 1., 0], [0, 0, side * 1.], width, height,
                                 rect, cols=48, rows=8)
        _write_textured(doc, binary, P, N, UV, F, material, node=index, to_local=np.linalg.inv(worlds[index]))
        record[name] = {"centre_file": [spec["x"], spec["y"]], "width_m": round(width * METRES_PER_UNIT, 3),
                        "height_m": round(height * METRES_PER_UNIT, 3), "side": "starboard" if side > 0 else "port"}
    from kp2a_surface_finish import _cast
    for name, spec in (TOP_MARKS.items() if top_marks else ()):
        index = _node(doc, name)
        material = doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"][0]["material"]
        rect, aspect = artwork_box(_material_image(doc, binary, material))
        side = spec["side"]
        # chord of the main wing box (ailerons are separate nodes) along the span
        zs = np.linspace(*TOP_SPAN, 9)
        fronts, backs = [], []
        for z in zs:
            xs = np.arange(-.2, 1.6, .005)
            origins = np.column_stack((xs, np.full_like(xs, 3.5), np.full_like(xs, side * z)))
            t, _ = _cast(wing.scene, origins, np.tile([0, -1., 0], (len(xs), 1)))
            hit = xs[np.isfinite(t) & (3.5 - np.nan_to_num(t, nan=9) < 2.2)]
            fronts.append(hit.max()); backs.append(hit.min())
        chord = np.array(fronts) - np.array(backs)
        height = .46 * chord.min()
        width = min(height * aspect, (TOP_SPAN[1] - TOP_SPAN[0]) * .92)
        height = width / aspect
        centre_z = side * sum(TOP_SPAN) / 2
        centre_x = float(np.mean((np.array(fronts) + np.array(backs)) / 2))
        P, N, UV, F = decal_grid(wing, [centre_x, 2.0, centre_z], [0, 0, 1.], [1., 0, 0], [0, 1., 0], width, height,
                                 rect, cols=48, rows=8, standoff=.0009)
        _write_textured(doc, binary, P, N, UV, F, material, node=index, to_local=np.linalg.inv(worlds[index]))
        record[name] = {"centre_file": [round(centre_x, 3), round(centre_z, 3)], "width_m": round(width * METRES_PER_UNIT, 3),
                        "height_m": round(height * METRES_PER_UNIT, 3), "wing": "starboard" if side > 0 else "port"}
    return record


# ---- doors ---------------------------------------------------------------------------------------------------
def hinge_fairings(surface, jamb, pins, axis, side, half_width=.024, half_length=.044, height=.0124, gap=.0005):
    """Streamlined painted fairings over each hinge, split at the pin line.

    Door-local coordinates (x = 0 at the forward door edge, the jamb at x > 0). Returns
    (fixed paint, moving paint, fixed parting face, moving parting face) batches."""
    out = [MeshBatch() for _ in range(4)]
    out_n = np.array([0, 0, side * 1.])
    fwd = unit(np.array([1., 0, 0]) - axis * axis[0])
    cols, rows = 9, 15
    for pin in pins:
        ts = np.linspace(-half_length, half_length, rows)
        for half, (lo, hi), skin in ((0, (gap, half_width), jamb), (1, (-half_width, -gap), surface)):
            fs = np.linspace(lo, hi, cols)
            P = np.zeros((rows, cols, 3))
            for r, t in enumerate(ts):
                for c, f in enumerate(fs):
                    q = pin + f * fwd + t * axis
                    base = skin.point(q[0], q[1])
                    # a low blister: gentle flanks across, long tapered ends along the pin (teardrop in plan)
                    h = height * max(0., 1 - (f / half_width) ** 2) ** 1.25 * max(0., 1 - (t / half_length) ** 2) ** .85
                    P[r, c] = base + out_n * (h + .0003)
            N = _grid_normals(P, out_n)
            batch = out[half]
            for r in range(rows - 1):
                for c in range(cols - 1):
                    quad = [P[r, c], P[r, c + 1], P[r + 1, c + 1], P[r + 1, c]]
                    normals = [N[r, c], N[r, c + 1], N[r + 1, c + 1], N[r + 1, c]]
                    if np.cross(quad[1] - quad[0], quad[2] - quad[0]) @ out_n < 0:
                        quad, normals = quad[::-1], normals[::-1]
                    batch.quad(*quad, normals=normals)
            # parting face at the pin line: dark, from the skin up to the fairing's crown
            edge = 0 if half == 0 else cols - 1
            face = out[2 + half]
            for r in range(rows - 1):
                top_a, top_b = P[r, edge], P[r + 1, edge]
                base_a = skin.point(top_a[0], top_a[1]); base_b = skin.point(top_b[0], top_b[1])
                normal = fwd * (-1 if half == 0 else 1)
                quad = [base_a, base_b, top_b, top_a]
                if np.cross(quad[1] - quad[0], quad[2] - quad[0]) @ normal < 0:
                    quad = quad[::-1]
                face.quad(*quad, normals=[normal] * 4)
    return out


def flush_handle(surface, side, mats, flush_patch, skin_ribbon, rounded_outline):
    """Flush paddle handle in body paint inside a hairline gap, a finger pocket under it, a keyed lock forward,
    and an EXIT placard above. Returns {part: (batch, material)}; batches are door-local."""
    n = np.array([0, 0, side * 1.])
    parts = {}
    gap = skin_ribbon(surface, rounded_outline((-.546, -.432, .322, .351), .0135), .0008, .0007, closed=True)
    parts["gap"] = (gap, mats["shadow"])
    # the paddle fills the upper part of the opening; below it the dark finger pocket shows
    paddle = flush_patch(surface, (-.5455, -.4325, .3290, .3505), .0105, .0004)
    parts["paddle"] = (paddle, mats["paint"])
    pocket = flush_patch(surface, (-.5405, -.4375, .3228, .3298), .0034, .0003)
    lock = MeshBatch()
    centre = surface.point(-.414, .3365)
    lock.cylinder(centre - n * .0002, centre + n * .0006, .0042, segments=28)
    lock.torus(centre + n * .0006, n, .0042, .0005, segments=28, rings=6)
    slot_a, slot_b = centre + n * .00065 + [0, -.0024, 0], centre + n * .00065 + [0, .0024, 0]
    w = np.array([.00045, 0, 0])
    quad = [slot_a - w, slot_a + w, slot_b + w, slot_b - w]
    if np.cross(quad[1] - quad[0], quad[2] - quad[0]) @ n < 0:
        quad = quad[::-1]
    pocket.quad(*quad, normals=[n] * 4)
    parts["pocket"] = (pocket, mats["shadow"])
    parts["lock"] = (lock, mats["steel"])
    return parts


def exit_placard(surface, side, rects):
    """EXIT above the handle: points, normals, uvs, faces in door-local coordinates."""
    aspect = rects["exit_aspect"]
    height = .0150
    width = height * aspect
    cx, cy = -.489, .371
    s, t = np.linspace(0, 1, 6), np.linspace(0, 1, 3)
    S, T = np.meshgrid(s, t)
    sign = 1 if side > 0 else -1
    P = np.zeros(S.shape + (3,))
    for r in range(S.shape[0]):
        for c in range(S.shape[1]):
            P[r, c] = surface.point(cx + sign * (S[r, c] - .5) * width, cy + (T[r, c] - .5) * height, .0009)
    out = np.array([0, 0, side * 1.])
    N = _grid_normals(P, out)
    u0, v0, u1, v1 = rects["exit"]
    UV = np.dstack((u0 + S * (u1 - u0), v1 - T * (v1 - v0)))
    return P, N, UV, _grid_faces(*S.shape, P, out)


# ---- fittings ------------------------------------------------------------------------------------------------
def _oriented(batch, source, base, normal):
    """Append `source` (built along +y at the origin) to `batch`, standing on `base` along `normal`."""
    y = unit(normal)
    x = unit(np.cross([0, 0, 1.], y)) if abs(y[2]) < .9 else unit(np.cross(y, [1., 0, 0]))
    z = np.cross(x, y)
    R = np.column_stack((x, y, z))
    pts = np.asarray(source.points) @ R.T + base
    nrm = np.asarray(source.normals) @ R.T
    offset = len(batch.points)
    batch.points.extend(pts); batch.normals.extend(nrm)
    batch.indices.extend(i + offset for i in source.indices)


def _blade(chord, height, sweep, thickness):
    """A swept blade antenna along +y with its root chord along x (rounded leading edge by facets)."""
    b = MeshBatch()
    root = [(-chord / 2, 0), (chord / 2, 0)]
    tip = [(chord / 2 - sweep - chord * .55, height), (chord / 2 - sweep, height)]
    outline = [root[0], root[1], tip[1], tip[0]]
    for sz in (-1, 1):
        pts = [np.array([x, y, sz * thickness / 2]) for x, y in outline]
        quad = pts if sz > 0 else pts[::-1]
        b.quad(*quad)
    for (x0, y0), (x1, y1) in zip(outline, outline[1:] + outline[:1]):
        a, c = np.array([x0, y0, -thickness / 2]), np.array([x1, y1, -thickness / 2])
        b.quad(a, c, c + [0, 0, thickness], a + [0, 0, thickness])
    return b


def add_fittings(doc, binary, worlds, mats):
    body_tri = _named_triangles(doc, binary, worlds, "KP2A_Parts_KP2A_Body")
    wing_tri = _named_triangles(doc, binary, worlds, "KP2A_Parts_KP2A_Wing")
    body, wing = Skin(body_tri), Skin(np.concatenate((wing_tri, body_tri)))
    up, down = np.array([0, 1., 0]), np.array([0, -1., 0])
    record = {}
    # anti-collision beacons: red strobe domes on a low base, top aft and on the belly
    lens, base = MeshBatch(), MeshBatch()
    dome = MeshBatch(); dome.rounded_spinner(0, .016, .021, segments=32, rings=6)
    plinth = MeshBatch(); plinth.cylinder([0, -.002, 0], [0, .0035, 0], .026, segments=32)
    beacons = []
    for x, normal in ((-1.05, up), (-.35, down)):
        p = body.project([[x, 1.2, 0]], normal)[0]
        _oriented(base, plinth, p, normal)
        _oriented(lens, dome, p + normal * .0035, normal)
        beacons.append([round(float(v), 3) for v in p])
    lens.write(doc, binary, "KP2A_anticollision_beacons", mats["beacon"])
    record["beacons"] = beacons
    # VHF blade antennas (top aft, belly aft) and a GPS antenna on the spine
    paint = MeshBatch()
    blade = _blade(.085, .075, .030, .007)
    for x, normal in ((-.62, up), (-.95, down)):
        p = body.project([[x, 1.2, 0]], normal)[0]
        _oriented(paint, blade, p - normal * .001, normal)
        _oriented(base, _footprint(.10, .020), p, normal)
    gps = MeshBatch(); gps.rounded_spinner(0, .010, .034, segments=32, rings=5)
    p = body.project([[-.22, 1.2, 0]], up)[0]
    _oriented(paint, gps, p, up)
    paint.write(doc, binary, "KP2A_antennas", mats["paint"])
    base.write(doc, binary, "KP2A_antenna_and_beacon_bases", mats["graphite"])
    # pitot-static probe on the starboard nose: faired mast, tube pointing forward
    steel = MeshBatch()
    root = body.project([[1.93, .93, 0]], [0, 0, 1.])[0]
    elbow = root + [0, 0, .045]
    steel.cone(root - [0, 0, .004], elbow, .0075, .0042, segments=20)
    steel.cylinder(elbow - [.010, 0, 0], elbow + [.085, 0, 0], .0038, segments=20)
    steel.cone(elbow + [.085, 0, 0], elbow + [.095, 0, 0], .0038, .0016, segments=20)
    record["pitot_root"] = [round(float(v), 3) for v in root]
    # static ports: flush steel rings with a dark centre, both sides aft
    dark = MeshBatch()
    for side in (-1, 1):
        n = np.array([0, 0, side * 1.])
        for y in (1.18, 1.215):
            p = body.project([[-1.30, y, side * .3]], n)[0]
            steel.cylinder(p - n * .0002, p + n * .0004, .0062, segments=24)
            dark.cylinder(p + n * .0004, p + n * .00055, .0022, segments=16)
    steel.write(doc, binary, "KP2A_pitot_and_static_ports", mats["steel"])
    # charging-port door on the port aft fuselage: hairline seam, finger notch
    from build_kp2a_refined_visual import Surface, rounded_outline, skin_ribbon
    port = Surface(body_tri, -1)
    seam = skin_ribbon(port, rounded_outline((-1.14, -1.00, 1.035, 1.125), .012), .0011, .0007, closed=True)
    notch = rounded_outline((-1.135, -1.118, 1.068, 1.092), .006)
    ring = [port.point(x, y, .0008) for x, y in notch]
    centre = port.point(-1.1265, 1.08, .0008)
    for a, b in zip(ring, ring[1:] + ring[:1]):
        seam.tri(centre, b, a)
    for batch in (seam,):
        dark.points.extend(batch.points); dark.normals.extend(batch.normals)
        offset = len(dark.points) - len(batch.points)
        dark.indices.extend(i + offset for i in batch.indices)
    dark.write(doc, binary, "KP2A_static_ports_and_charge_door", mats["shadow"])
    record["charge_door_file"] = [-1.14, -1.00, 1.035, 1.125]
    # NO STEP on the inboard wing tops, beside the fuselage
    rects = mats["stencil_rects"]
    for side in (-1, 1):
        height = .030
        width = height * rects["no_step_aspect"]
        P, N, UV, F = decal_grid(wing, [.70, 2.0, side * 1.02], [0, 0, 1.], [1., 0, 0], up, width, height,
                                 rects["no_step"], cols=8, rows=3, standoff=.0008)
        _write_textured(doc, binary, P, N, UV, F, mats["stencils"], name=f"KP2A_no_step_{'starboard' if side > 0 else 'port'}")
    return record


def _footprint(length, width):
    """A thin gasket plate under a blade antenna (rounded ends by an 8-sided outline)."""
    b = MeshBatch()
    b.cylinder([0, -.0015, 0], [0, .0012, 0], 1.0, segments=16)
    pts = np.asarray(b.points)
    pts[:, 0] *= length / 2
    pts[:, 2] *= width / 2
    b.points = list(pts)
    return b
