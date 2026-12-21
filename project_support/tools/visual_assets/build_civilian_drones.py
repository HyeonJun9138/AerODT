"""Build the three original civilian quadcopter display models in glTF coordinates.

Run with --review to publish the three WebP previews and the home carousel cutout
after checking the files with Khronos glTF Validator and headless Edge. Dimensions
are fractions of motor diagonal. The writer scales vertex positions and node
translations to metres once, retaining local unscaled axes on each moving node.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import math
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont

if __package__:
    from . import glb_scene
    from .aircraft_surfaces import Gltf, Mesh, Surface, encode_image, fan, grid, lathe, unit
    from .asset_library import LIBRARY, ROOT, add_asset, file_record, write_json
else:
    import glb_scene
    from aircraft_surfaces import Gltf, Mesh, Surface, encode_image, fan, grid, lathe, unit
    from asset_library import LIBRARY, ROOT, add_asset, file_record, write_json


@dataclass(frozen=True)
class Profile:
    name: str
    diagonal: float
    lateral: float
    prop_radius: float
    ground: float
    width: float
    shell_color: tuple
    marking: str
    title: str


PROFILES = (
    Profile("compact", .35, .40, .26, .15, .093, (.44, .53, .59), "C / 01", "Compact folding camera quadcopter"),
    Profile("camera", .60, .39, .27, .16, .118, (.74, .72, .67), "C / 02", "Aerial photography quadcopter"),
    Profile("utility", 1.10, .37, .30, .22, .143, (.67, .73, .74), "U / 03", "Utility survey quadcopter"),
)


def mat(color, roughness, metallic=0, **other):
    return dict(color=color, roughness=roughness, metallic=metallic, **other)


def materials(p):
    # The small textile repeat follows the length of a carbon boom.
    y, x = np.indices((64, 64))
    warp = (x // 4 + y // 4) % 4 < 2
    weave = np.where(warp, np.cos(x * np.pi / 2), np.cos(y * np.pi / 2))
    carbon = np.uint8(190 + 12 * weave + 18 * warp)
    fabric = encode_image(Image.fromarray(carbon).convert("RGB"), "png")
    label = Image.new("RGB", (256, 128), (33, 44, 51))
    draw = ImageDraw.Draw(label)
    draw.line((18, 25, 52, 25), fill=(243, 165, 65), width=6)
    draw.text((16, 36), p.marking, font=ImageFont.load_default(size=40), fill=(225, 229, 226))
    draw.text((18, 89), "AERODT  /  SURVEY", font=ImageFont.load_default(size=14), fill=(174, 192, 197))
    return {
        "Shell satin": mat(p.shell_color, .35, .22),
        "Panel alloy": mat(tuple(min(1, v * 1.14) for v in p.shell_color), .36, .25),
        "Graphite composite": mat((.22, .25, .27), .40, .18),
        "Elastomer": mat((.095, .12, .14), .79),
        "Carbon twill": mat((.25, .28, .30), .46, .35, textures={"base": fabric}),
        "Propeller": mat((.24, .27, .30), .41, .24),
        "Blade tip": mat((.83, .79, .67), .43, .30),
        "Machined metal": mat((.59, .65, .65), .29, .78),
        "Motor winding": mat((.60, .31, .125), .49, .67),
        "Safety ochre": mat((.95, .60, .22), .42, .18),
        "Navigation light": mat((.37, .78, .70), .23, .1, emissive=(.12, .51, .42)),
        "Lens bezel": mat((.11, .14, .16), .28, .70),
        "Optical coating": mat((.10, .26, .32), .14, .62),
        "Lens aperture": mat((.035, .085, .11), .16, .48),
        "Coating reflection": mat((.31, .52, .56), .19, .56),
        "Equipment label": mat((1, 1, 1), .52, .12, textures={"base": encode_image(label, "png")}),
    }


def swept(mesh, material, sections, first_axis=(1, 0, 0), exponent=.70, segments=24):
    """Elliptic or softly squared sections, each (centre, half-width, half-height)."""
    centres = np.array([s[0] for s in sections])
    axis = unit(centres[-1] - centres[0])
    first = np.array(first_axis) - axis * np.dot(first_axis, axis)
    first = unit(first)
    second = unit(np.cross(axis, first))
    theta = np.linspace(0, math.tau, segments, endpoint=False)
    c = np.sign(np.cos(theta)) * abs(np.cos(theta)) ** exponent
    s = np.sign(np.sin(theta)) * abs(np.sin(theta)) ** exponent
    rings = np.array([pt + w * c[:, None] * first + h * s[:, None] * second
                      for pt, w, h in sections])
    uv = np.stack(np.meshgrid(np.linspace(0, 1, len(sections)),
                              np.linspace(0, 1, segments + 1), indexing="ij"), axis=-1)
    mesh.add(material, grid(rings, uv, wrap=True, outward=rings - centres[:, None, :]))
    uv_cap = np.stack((c * .5 + .5, s * .5 + .5), axis=-1)
    mesh.add(material, fan(rings[0], -axis, uv_cap), fan(rings[-1], axis, uv_cap))


def enclosure(mesh, material, centre, half, radius=.10):
    """Moulded equipment case with softly squared corners and rounded end shoulders."""
    x, y, z = centre
    w, h, depth = half
    stations = [(-1, .64), (-.98, .82), (-1 + radius, .98), (-1 + radius * 2, 1),
                (1 - radius * 2, 1), (1 - radius, .98), (.98, .82), (1, .64)]
    swept(mesh, material, [((x, y, z + depth * t), w * a, h * a) for t, a in stations], exponent=.42)


def turned(mesh, material, origin, axis, lengths, radii, sides=24):
    axis = unit(axis)
    mesh.add(material, lathe(lengths, radii, origin=origin, axis=axis, segments=sides))
    first = unit(np.cross(axis, [0, 0, 1] if abs(axis[2]) < .9 else [1, 0, 0]))
    second = np.cross(axis, first)
    ring = np.array([math.cos(t) * first + math.sin(t) * second
                     for t in np.linspace(0, math.tau, sides, endpoint=False)])
    uv = np.zeros((sides, 2))
    for i, n in [(0, -axis), (-1, axis)]:
        mesh.add(material, fan(np.array(origin) + axis * lengths[i] + ring * radii[i], n, uv))


def rod(mesh, material, a, b, radius, end_radius=None, sides=14):
    delta = np.asarray(b) - a
    turned(mesh, material, a, unit(delta), [0, np.linalg.norm(delta)], [radius, end_radius or radius], sides)


def capsule_shell(mesh, p, material, y, width, height, length, offset=0):
    shape = [(-1, .50, .51), (-.96, .72, .73), (-.82, .95, .95), (-.48, 1.00, 1.00),
             (.04, .97, 1), (.48, .97, .92), (.74, .92, .82), (.92, .76, .64), (1, .63, .48)]
    swept(mesh, material, [((0, y + .006 * (1 - abs(t)), offset + t * length),
                             p.width * width * w * (1 + .22 * t if p.name == "camera" else 1), height * h) for t, w, h in shape], exponent=.53)


def label(mesh, y, z, width, depth):
    # Wind and UV orient text for a viewer facing the nose.
    coords = [[width, y, z - depth], [-width, y, z - depth],
              [-width, y, z + depth], [width, y, z + depth]]
    mesh.add("Equipment label", Surface(coords, [[0, 1, 0]] * 4,
                                        [[0, 0], [1, 0], [1, 1], [0, 1]], [[0, 1, 2], [0, 2, 3]]))


def lens(mesh, centre, radius):
    forward = (0, 0, 1)
    def ring(material, lengths, radii):
        turned(mesh, material, centre, forward, np.array(lengths) * radius, np.array(radii) * radius, 36)
    ring("Graphite composite", [-.45, -.16, .10], [.90, 1, .98])
    ring("Machined metal", [.095, .13, .20], [1, 1, .96])
    ring("Lens bezel", [.198, .27, .32], [.94, .91, .87])
    ring("Optical coating", [.316, .325, .36], [.76, .74, .56])
    ring("Lens aperture", [.359, .363, .37], [.49, .47, .38])
    # Two small coating glints at the rim remain visible at oblique angles.
    for dx, dy, r in [(-.38, .32, .09), (-.52, .18, .035)]:
        pos = np.array(centre) + radius * np.array([dx, dy, .365])
        turned(mesh, "Coating reflection", pos, forward, [0, .001 * radius], [r * radius] * 2, 12)


def chassis(p):
    mesh = Mesh()
    utility = p.name == "utility"
    length = .193 if utility else (.21 if p.name == "compact" else .20)
    capsule_shell(mesh, p, "Graphite composite", -.016, .98, .043, length)
    capsule_shell(mesh, p, "Elastomer", .004, 1.012, .017, length * 1.015)
    capsule_shell(mesh, p, "Shell satin", .020, 1.02, .037, length * 1.02)
    # A recessed dark faceplate frames the two stereo navigation cameras.
    plate_z = length * (1.01 if p.name == "compact" else 1.015)
    nose_width = p.width * (.65 if p.name == "compact" else .79)
    enclosure(mesh, "Graphite composite", (0, .012, plate_z), (nose_width, .022, .011), .24)
    for sign in (-1, 1):
        loc = (nose_width * .69 * sign, .016, plate_z + .010)
        turned(mesh, "Lens bezel", loc, (0, 0, 1), [0, .003, .005], [.015, .016, .014])
        turned(mesh, "Optical coating", (loc[0], loc[1], loc[2] + .0049), (0, 0, 1),
               [0, .0022], [.0105, .009])
    if p.name == "camera":
        # A broad saddle wraps the nose, with cheek cooling grilles and roof ridges.
        for side in (-1, 1):
            swept(mesh, "Panel alloy", [
                ((side * .083, .016, -.112), .018, .020),
                ((side * .104, .020, -.02), .031, .026),
                ((side * .119, .017, .077), .030, .027),
                ((side * .106, .011, .137), .028, .023),
                ((side * .096, .008, .180), .014, .014)], exponent=.56)
            for j in range(5):
                z = -.030 + j * .015
                x = side * (.134 + .16 * (z+.03))
                rod(mesh, "Graphite composite", (x, .012, z),
                    (x + side * .0015, .029, z + .007), .0032)
            rod(mesh, "Safety ochre", (side*.13, .034, .086),
                (side*.123, .031, .119), .0027)
    if utility:
        # Two separately removable battery modules, each with a latch and grip flutes.
        for sign in (-1, 1):
            x = sign * .069
            enclosure(mesh, "Elastomer", (x, .063, -.019), (.060, .027, .139))
            enclosure(mesh, "Panel alloy", (x, .082, -.019), (.058, .029, .130))
            for z in (-.116, -.097, -.078):
                enclosure(mesh, "Graphite composite", (x, .112, z), (.035, .0018, .0024))
            enclosure(mesh, "Safety ochre", (x, .106, .063), (.019, .0065, .009))
        enclosure(mesh, "Graphite composite", (0, .068, .148), (.067, .012, .026))
        label(mesh, .0802, .148, .040, .018)
    elif p.name == "camera":
        # Stepped longitudinal battery spine; the rear grip clears the saddle.
        enclosure(mesh, "Graphite composite", (0, .056, -.050), (.069, .023, .120))
        enclosure(mesh, "Panel alloy", (0, .075, -.055), (.064, .017, .113))
        label(mesh, .0922, -.030, .037, .0185)
        for z in (-.141, -.128, -.115):
            enclosure(mesh, "Graphite composite", (0, .092, z), (.040, .002, .002))
    else:
        # Battery shoulders taper into the forebody. A seam surrounds the removable pack.
        w = p.width * .72
        enclosure(mesh, "Elastomer", (0, .048, -.040), (w, .021, .122))
        enclosure(mesh, "Panel alloy", (0, .055, -.041), (w * .99, .023, .120))
        label(mesh, .0783, -.025, .037, .0185)
        for side in (-1, 1):
            for j in range(6):
                z = -.143 + .012 * j
                rod(mesh, "Elastomer", (side * p.width * .99, -.005, z),
                    (side * p.width * 1.007, .013, z + .008), .0027)
    return mesh


def gimbal(p, body):
    utility = p.name == "utility"
    w = {"compact": .042, "camera": .057, "utility": .066}[p.name]
    y = {"compact": -.073, "camera": -.084, "utility": -.123}[p.name]
    z = {"compact": .160, "camera": .164, "utility": .091}[p.name]
    mesh = Mesh()
    for side in (-1, 1):
        x = side * (w + .008)
        rod(body, "Graphite composite", (side * w * .79, -.025, z - .044),
            (x, y + .007, z - .012), .0095)
        turned(body, "Machined metal", (x, y, z), (side, 0, 0), [-.009, -.002, .004],
               [.011, .014, .013])
    enclosure(mesh, "Graphite composite", (0, 0, .007), (w, w * .79, w * .80), .23)
    enclosure(mesh, "Lens bezel", (0, .001, w * .65), (w * .91, w * .72, w * .24))
    if utility:
        lens(mesh, (-w * .29, w * .09, w * .86), w * .48)
        lens(mesh, (w * .49, -w * .14, w * .87), w * .27)
    else:
        lens(mesh, (0, 0, w * .84), w * .77)
    return mesh, (0, y, z)


def arm_and_feet(mesh, p, sign, fore, motor):
    x, _, z = motor
    base = np.array([sign * p.width * .73, -.016, fore * .100])
    end = np.array([x, .021, z])
    utility = p.name == "utility"
    if utility:
        rod(mesh, "Carbon twill", base, end, .022, .017, 24)
        for t, a, b in [(.17, .027, .027), (.77, .023, .023), (.91, .023, .028)]:
            rod(mesh, "Shell satin", base + t * (end-base), base + (t+.084) * (end-base), a, b, 20)
        rod(mesh, "Graphite composite", base + (0, -.016, 0), end + (0, -.015, 0), .0085)
        # The two forward and two aft trusses splay to full-length skids.
        foot_x = sign * .184
        rod(mesh, "Carbon twill", (sign * .107, -.039, fore * .102),
            (foot_x, -p.ground + .015, fore * .138), .0105)
        enclosure(mesh, "Graphite composite", (foot_x, -p.ground + .014, fore * .138),
                  (.016, .014, .023))
        if fore == 1:
            a, b = (foot_x, -p.ground + .008, -.192), (foot_x, -p.ground + .008, .205)
            rod(mesh, "Graphite composite", a, b, .008)
            for point in (a, b):
                rod(mesh, "Machined metal", point, (foot_x, point[1]+.012, point[2]*1.07), .008, .005)
    else:
        elbow = base * .62 + end * .38 + np.array([0, .008, -fore * .025])
        along = unit(end - base)
        wide = unit(np.cross((0, 1, 0), along))
        swept(mesh, "Shell satin", [(base, .027, .021), (elbow, .026, .018),
                                    (end * .90 + elbow * .10, .018, .013), (end, .024, .013)],
              first_axis=wide, exponent=.58)
        hinge = base + .10 * (end-base)
        turned(mesh, "Graphite composite", hinge, (0, 1, 0), [-.021, -.014, .019, .023],
               [.024, .027, .027, .023])
        turned(mesh, "Machined metal", hinge, (0, 1, 0), [.023, .025], [.012, .009], 18)
        if p.name == "camera" and fore == 1:
            toe = (x * .94, -p.ground + .008, z * 1.035)
            swept(mesh, "Graphite composite", [(end, .028, .019),
                        (((end + toe) / 2), .021, .014), (toe, .012, .009)],
                  first_axis=(1, 0, 0), exponent=.55)
            enclosure(mesh, "Elastomer", toe, (.016, .008, .023))
        else:
            toe = (sign * p.width * .90, -p.ground + .007, fore * .137)
            swept(mesh, "Graphite composite", [
                ((sign * p.width * .72, -.033, fore * .102), .016, .019),
                ((sign * p.width * .82, -.089, fore * .128), .013, .015),
                (toe, .009, .012)], first_axis=(1, 0, 0), exponent=.61)
            enclosure(mesh, "Elastomer", toe, (.013, .007, .022))
    # Exposed stator copper sits between the machined lower base and the brushless bell.
    turned(mesh, "Graphite composite", end, (0, 1, 0), [-.034, -.030, .001, .010],
           [.021, .029, .034, .032], 24)
    turned(mesh, "Motor winding", end, (0, 1, 0), [.010, .020], [.026, .027], 24)
    for t in np.linspace(0, math.tau, 10, endpoint=False):
        rib = end + [.028 * math.cos(t), 0, .028 * math.sin(t)]
        rod(mesh, "Graphite composite", rib + [0, .008, 0], rib + [0, .022, 0], .004)
    turned(mesh, "Machined metal", end, (0, 1, 0), [.020, .023, .031, .033],
           [.028, .033, .032, .027])
    bezel = end + [0, -.016, fore * .022]
    rod(mesh, "Navigation light" if fore == -1 else "Safety ochre",
        bezel + [-.014, 0, 0], bezel + [.014, 0, 0], .0045)


def rotor(p, direction, clock, blade_count=2):
    """Closed, pitched blade sections with tip sweep and a separate two-tone tip."""
    mesh = Mesh()
    for blade in range(blade_count):
        theta = clock + blade * math.tau / blade_count
        span = np.array([math.cos(theta), 0, math.sin(theta)])
        chord = direction * np.array([-math.sin(theta), 0, math.cos(theta)])
        radius = p.prop_radius
        fractions = [0.055, .15, .25, .41, .62, .82, .90, .96, .989, 1]
        widths =    [ .032, .049, .10, .10, .081, .062, .051, .040, .022, .006]
        rings = []
        for t, width in zip(fractions, widths):
            centre = radius * (t * span + chord * (.10*t*t - .027*t))
            u = np.linspace(0, math.tau, 12, endpoint=False)
            along = np.cos(u) * width * radius
            thickness = np.sin(u) * (.37 - .16*t) * width * radius
            rings.append(centre + along[:, None] * chord + np.outer(
                .36*(1-.72*t)*along + thickness + .006*t*radius, (0, 1, 0)))
        for material, part in [("Propeller", rings[:7]), ("Blade tip", rings[6:])]:
            rings_arr = np.asarray(part)
            uv = np.stack(np.meshgrid(np.linspace(0, 1, len(part)), np.linspace(0, 1, 13), indexing="ij"), axis=-1)
            mesh.add(material, grid(rings_arr, uv, wrap=True,
                                     outward=rings_arr - rings_arr.mean(axis=1, keepdims=True)))
        mesh.add("Blade tip", fan(rings[-1], span, np.zeros((12, 2))))
    turned(mesh, "Graphite composite", (0, 0, 0), (0, 1, 0),
           [-.005, -.003, .005, .011], [.018, .023, .022, .014], 20)
    turned(mesh, "Machined metal", (0, 0, 0), (0, 1, 0), [.011, .013], [.009, .007], 6)
    return mesh


def add_propeller_sweep(gltf, node_index, shaft, turn, index, blade_count):
    """Put the rotor's exposure geometry in its own local plane, under the same shaft."""
    doc = gltf.doc
    primitives = doc["meshes"][doc["nodes"][node_index]["mesh"]]["primitives"]
    # The second UV set is reserved for DroneSim's propeller shader. Ordinary
    # materials do not use it. Each shaft owns an eight-unit slot on X, with a
    # separate band for the five-bladed KP-2 Mini. Y=-2 marks the solid blades.
    slot = 4 + 8 * index + (64 if blade_count == 5 else 0)
    blades = []
    for primitive in primitives:
        material = doc["materials"][primitive["material"]]
        if material["name"] not in {"Propeller", "Blade tip"}:
            continue
        material["alphaMode"] = "BLEND"
        positions = glb_scene.accessor(doc, gltf.blob, primitive["attributes"]["POSITION"])
        blades.append(positions)
        tags = np.tile(np.float32([slot, -2]), (len(positions), 1))
        tag = gltf._accessor(tags, "VEC2", 5126, 34962)
        primitive["attributes"].update(TEXCOORD_0=tag, TEXCOORD_1=tag)

    positions = np.concatenate(blades)
    plane = [(shaft + 1) % 3, (shaft + 2) % 3]
    radial = np.linalg.norm(positions[:, plane], axis=1)
    radius = radial.max()
    blade_tips = positions[radial >= .78 * radius]
    angles = np.arctan2(blade_tips[:, plane[1]], blade_tips[:, plane[0]])
    first_blade = np.angle(np.mean(np.exp(1j * blade_count * angles))) / blade_count

    segments = 64
    azimuth = np.arange(segments) * math.tau / segments
    disc = np.empty((segments + 1, 3), dtype=np.float32)
    disc[:, shaft] = np.median(blade_tips[:, shaft])
    disc[0, plane] = 0
    disc[1:, plane] = radius * np.column_stack((np.cos(azimuth + first_blade), np.sin(azimuth + first_blade)))
    normals = np.zeros_like(disc)
    normals[:, shaft] = 1
    rim = np.arange(segments)
    triangles = np.column_stack((np.zeros(segments), 1 + rim, 1 + (rim + 1) % segments)).astype(np.uint16).ravel()
    tags = np.zeros((segments + 1, 2), dtype=np.float32)
    tags[:, 0] = slot
    tags[1:, 0] += np.cos(azimuth)
    tags[1:, 1] = turn * np.sin(azimuth)
    tag = gltf._accessor(tags, "VEC2", 5126, 34962)
    primitives.append({
        "attributes": {"POSITION": gltf._accessor(disc, "VEC3", 5126, 34962, bounds=True),
                       "NORMAL": gltf._accessor(normals, "VEC3", 5126, 34962),
                       "TEXCOORD_0": tag, "TEXCOORD_1": tag},
        "indices": gltf._accessor(triangles, "SCALAR", 5123, 34963),
        "material": gltf.material("Propeller sweep", mat((.27, .30, .33), .51, alpha=0., double=True)),
        "mode": 4,
    })


def build(p, library):
    doc = Gltf("AeroDT civilian drone modeller")
    doc.root("DRONE_" + p.name.upper())
    palette = materials(p)
    body = chassis(p)
    camera, camera_pivot = gimbal(p, body)
    props = []
    fore_offset = math.sqrt(.25 - p.lateral ** 2)
    for i, (code, sign, fore) in enumerate([("FL", 1, 1), ("FR", -1, 1), ("RL", 1, -1), ("RR", -1, -1)]):
        pivot = (sign * p.lateral, .060, fore * fore_offset)
        arm_and_feet(body, p, sign, fore, pivot)
        turn = 1 if sign * fore == 1 else -1
        props.append(("DRONE_ROTOR_" + code, rotor(p, turn, [2.03, .44, 1.04, 2.72][i]), pivot, turn))

    def attach(name, mesh, position=(0, 0, 0)):
        for parts in mesh.by_material.values():
            for surface in parts:
                surface.P *= p.diagonal
        return doc.mesh(name, mesh, palette, translation=np.array(position) * p.diagonal)

    attach("Airframe", body)
    attach("DRONE_GIMBAL", camera, camera_pivot)
    for index, (name, mesh, pivot, hand) in enumerate(props):
        node = attach(name, mesh, pivot)
        add_propeller_sweep(doc, node, 1, -hand, index, 2)
    raw = doc.bytes()
    meshes = [(body, np.zeros(3)), (camera, np.array(camera_pivot) * p.diagonal)]
    meshes.extend((mesh, np.array(pivot) * p.diagonal) for _, mesh, pivot, _ in props)
    vertices = np.concatenate([surface.P + translation for mesh, translation in meshes
                               for group in mesh.by_material.values() for surface in group])
    extent = vertices.max(axis=0) - vertices.min(axis=0)
    tool = "project_support/tools/visual_assets/build_civilian_drones.py"
    scales = dict(motor_diagonal_m=p.diagonal, ground_clearance_m=p.diagonal*p.ground,
                  rotor_diameter_m=2*p.prop_radius*p.diagonal)
    metadata = {
        "title": p.title, "source": {"provider": "aerodt", "url": "", "original_file": None, "note": tool},
        "rights": {"label": "AeroDT own work", "credit": "AeroDT", "url": "", "public_export": True,
                   "note": "Original parametric geometry, markings and materials authored for AeroDT."},
        "representation": "mission_visualization", "aliases": [],
        "display": {"forward_axis": "+Z", "up_axis": "+Y", "right_axis": "-X", "origin": "body centre",
                    "reference_extent_m": round(float(max(extent)), 6),
                    "extent": dict(zip(("width_x", "height_y", "length_z"), extent.round(6))),
                    "scale_basis": "Original design dimensions in metres.", **scales},
        "rotors": {"axis": "y", "nodes": [{"name": name, "turn": turn} for name, _, _, turn in props]},
        "moving_parts": {"propellers": [{"node": name, "axis": [0, 1, 0], "turn": turn, "role": "propeller"}
                                        for name, _, _, turn in props],
                         "camera": {"node": "DRONE_GIMBAL", "pitch_axis": [1, 0, 0],
                                    "forward_axis": [0, 0, 1]}},
        "conversion": {"operation": "procedural_build", "tool": tool,
                       "note": "Moulded airframes, brushless motors, swept propellers and suspended optics."},
    }
    add_asset(library, "drone_" + p.name, "aircraft/civilian", raw, metadata)


def review(p, library):
    identifier = "drone_" + p.name
    folder = library / "aircraft/civilian" / identifier
    output = ROOT / "data/workspace/visual_assets/browser" / identifier
    subprocess.run(["node", str(Path(__file__).with_name("render_aircraft_views.cjs")),
                    "--model", str(folder/"model.glb"), "--out", str(output), "--forward", "Z",
                    "--views", "cutout,thumbnail,front_quarter,top", "--validate", "yes"], check=True)
    report = json.loads((output/"render.json").read_text())
    metadata = json.loads((folder/"asset.json").read_text(encoding="utf-8"))
    if report["errors"] or report["gltf"]["errors"] or report["sha256"] != metadata["model"]["sha256"]:
        raise ValueError(f"Review did not pass for {identifier}")
    cutout = Image.open(output/"cutout.png").convert("RGBA")
    cutout = cutout.crop(cutout.getchannel("A").getbbox())
    cutout.thumbnail((720, 480), Image.Resampling.LANCZOS)
    cutout.save(folder/"preview.webp", quality=94, method=6)
    if p.name == "camera" and library.resolve() == LIBRARY.resolve():
        (ROOT/"user_application/web/shell/branding/domains/drone.webp").write_bytes(
            (folder/"preview.webp").read_bytes())
    (folder/"thumbnail.jpg").write_bytes((output/"thumbnail.jpg").read_bytes())
    metadata["thumbnail"] = file_record(folder/"thumbnail.jpg", "thumbnail.jpg")
    metadata["geometry"]["triangles"] = report["triangles"]
    metadata["validation"].update(
        browser="passed", browser_sha256=report["sha256"],
        browser_scope="Three.js in headless Edge loaded the complete scene, measured its bounds and rendered front and top views.",
        gltf_validator="passed", gltf_validator_version=report["gltf"]["version"],
        gltf_errors=report["gltf"]["errors"], gltf_warnings=report["gltf"]["warnings"])
    metadata["display"]["browser_measured_extent"] = round(max(report["size"]), 6)
    write_json(folder/"asset.json", metadata)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", type=Path, default=LIBRARY)
    parser.add_argument("--review", action="store_true")
    options = parser.parse_args()
    for profile in PROFILES:
        build(profile, options.library)
        if options.review:
            review(profile, options.library)
