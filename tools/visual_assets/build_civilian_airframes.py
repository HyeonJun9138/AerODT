"""Build AeroDT's civilian hexacopter, lift-and-cruise UAV and three runway models.

Run with --review to validate the GLBs and render preview.webp and thumbnail.jpg
in Edge. All geometry is in metres, +Z forward, +X port and +Y up.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from dataclasses import dataclass, replace
import math
from pathlib import Path

import numpy as np

if __package__:
    from . import build_civilian_drones as drone
    from . import glb_scene
    from . import kp2c_details as details
    from .aircraft_surfaces import Gltf, Mesh, Surface, fan, grid, lifting_surface, span_cut, srgb_to_linear, unit
    from .asset_library import LIBRARY, add_asset, write_json
else:
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    import build_civilian_drones as drone
    import glb_scene
    import kp2c_details as details
    from aircraft_surfaces import Gltf, Mesh, Surface, fan, grid, lifting_surface, span_cut, srgb_to_linear, unit
    from asset_library import LIBRARY, add_asset, write_json

@dataclass(frozen=True)
class Aircraft:
    name: str
    title: str
    clearance: float
    span: float
    paint: tuple
    marking: str


AIRCRAFT = (
    Aircraft("hex_pro", "Six-rotor survey platform", .28, 0, (.77, .40, .12), "H / 06"),
    Aircraft("vtol_pusher", "Lift-and-cruise mapping UAV", .22, 2.2, (.11, .52, .53), "V / 05"),
    Aircraft("kp2_mini", "KP-2 Mini white joined-wing tiltrotor", .17, 2.4, (.16, .37, .63), "K / 02"),
    Aircraft("high_wing", "High-wing electric trainer", .13, 1.8, (.82, .24, .12), "T / 01"),
    Aircraft("powered_glider", "Electric touring glider", .12, 2.8, (.79, .49, .12), "G / 01"),
)
Y = (0, 1, 0)
Z = (0, 0, 1)
# Rotate blade geometry from the quadcopter tool's +Y shaft onto a local +Z shaft.
PROP_TO_Z = np.array(((1, 0, 0), (0, 0, -1), (0, 1, 0)))


def shell(mesh, rows, panels, offset_x=0, exponent=.88):
    """Loft a symmetric moulding. Each panel is an angular strip of the same skin.

    Rows are (z, y, half-width, half-height); panels run over the right half,
    from the crown at zero degrees to the keel at 180 degrees.
    """
    for start, end, material in panels:
        angles = np.radians(np.linspace(start, end, max(3, math.ceil((end - start) / 12)) + 1))
        for side in (-1, 1):
            arc_x = side * np.sin(angles) ** exponent
            arc_y = np.sign(np.cos(angles)) * np.abs(np.cos(angles)) ** exponent
            rings = np.array([np.column_stack((offset_x + w * arc_x, y + h * arc_y,
                                               np.full(angles.size, z))) for z, y, w, h in rows])
            outward = rings - np.array([(offset_x, y, z) for z, y, _, _ in rows])[:, None]
            uv = np.stack(np.meshgrid(np.linspace(0, 1, len(rows)), np.linspace(0, 1, len(angles)),
                                      indexing="ij"), axis=-1)
            mesh.add(material, grid(rings, uv, outward=outward))
    for (z, y, w, h), normal in [(rows[0], (0, 0, -1)), (rows[-1], Z)]:
        angles = np.linspace(0, math.tau, 36, endpoint=False)
        points = np.column_stack((offset_x + w * np.sign(np.sin(angles)) * abs(np.sin(angles))**exponent,
                                  y + h * np.sign(np.cos(angles)) * abs(np.cos(angles))**exponent,
                                  np.full(36, z)))
        mesh.add(panels[0][2], fan(points, normal, np.zeros((36, 2))))


def panel(mesh, rows, material="Porcelain", normal=Y, bands=()):
    """Closed airfoil through (left, up, leading edge Z, chord) stations."""
    sections = [dict(le=(x, y, z), chord=c, t=.115, n=normal, cd=(0, 0, -1))
                for x, y, z, c in rows]
    start = 0
    for end, paint in (*bands, (1, material)):
        part = span_cut(sections, start, end)
        mesh.add(paint, lifting_surface(part, chord_points=13, span_steps=2,
                                        root_cap=start == 0, tip_cap=end == 1))
        start = end


def wing(mesh, rows, tip="Accent"):
    for side in (-1, 1):
        panel(mesh, [(side * x, y, z, c) for x, y, z, c in rows],
              tip, bands=((.77, "Porcelain"), (.795, tip), (.83, "Porcelain")))
        x, y, z, c = rows[-1]
        drone.turned(mesh, "Port light" if side == 1 else "Navigation light",
                     (side * (x - .006), y, z - .4 * c), Y, [-.006, .001, .005], [.007, .009, .003], 12)


def fin(mesh, x, z, foot_y, tip_y, root, tip, sweep, lean=0, paint="Accent"):
    normal = unit((tip_y - foot_y, -lean, 0))
    panel(mesh, [(x, foot_y, z, root), (x + lean * .79, tip_y * .79 + foot_y * .21, z - sweep * .79,
                                        .28 * root + .72 * tip), (x + lean, tip_y, z - sweep, tip)],
          paint, normal=normal, bands=((.72, "Porcelain"), (.82, paint), (.87, "Porcelain")))


def spinner(mesh, pivot, radius, rear=False):
    """Stationary tapered cowling ends at the propeller bearing."""
    x, y, z = pivot
    axis = (0, 0, -1 if rear else 1)
    drone.turned(mesh, "Porcelain", (x, y, z), axis,
                 [-2.3 * radius, -1.5 * radius, -.65 * radius, -.18 * radius],
                 [.60 * radius, radius, .91 * radius, .64 * radius])
    drone.turned(mesh, "Graphite composite", (x, y, z), axis,
                 [-.24 * radius, -.14 * radius, -.025 * radius], [.69 * radius, .70 * radius, .58 * radius])


def propeller(pivot, name, radius, turn, phase, axial=False):
    # A lift blade at +X advances toward -Z for positive rotation about +Y.
    # The shared blade modeller raises the +Z edge at this azimuth for direction +1.
    blade_hand = turn if axial else -turn
    mesh = drone.rotor(replace(drone.PROFILES[-1], prop_radius=radius), blade_hand, phase)
    if axial:
        for material, parts in mesh.by_material.items():
            mesh.by_material[material] = [s.transformed(PROP_TO_Z) for s in parts]
        drone.turned(mesh, "Machined metal", (0, 0, 0), Z, [-.022, -.012, .007, .018, .028],
                     [.014, .023, .023, .015, .002], 20)
    return name, mesh, pivot, "z" if axial else "y", turn


def motor(mesh, pivot):
    x, y, z = pivot
    axis = (x, y, z)
    drone.turned(mesh, "Graphite composite", axis, Y, [-.074, -.062, -.047, -.036],
                 [.024, .036, .037, .032])
    drone.turned(mesh, "Motor winding", axis, Y, [-.04, -.023], [.031, .03], 24)
    for angle in np.arange(8) * math.tau / 8:
        dx, dz = .0305 * math.cos(angle), .0305 * math.sin(angle)
        drone.rod(mesh, "Graphite composite", (x + dx, y - .042, z + dz), (x + dx, y - .020, z + dz), .004, sides=8)
    drone.turned(mesh, "Machined metal", axis, Y, [-.026, -.023, -.011, -.005],
                 [.032, .035, .033, .022])


def skids(mesh, half_track, half_length, clearance):
    for side in (-1, 1):
        x = side * half_track
        y = -clearance + .012
        drone.rod(mesh, "Carbon twill", (x, y, -half_length), (x, y, half_length), .012)
        for fore in (-1, 1):
            tip = (x, y + .028, fore * (half_length + .045))
            drone.rod(mesh, "Graphite composite", (x, y, fore * half_length), tip, .012, .007)
            anchor = (x * .49, -.033, fore * half_length * .60)
            foot = (x, y + .006, fore * half_length * .78)
            drone.rod(mesh, "Carbon twill", anchor, foot, .015, .010)
            drone.enclosure(mesh, "Graphite composite", foot, (.016, .013, .025))


def optics(mesh, pivot):
    x, y, z = pivot
    for side in (-1, 1):
        drone.rod(mesh, "Graphite composite", (x + .046 * side, y + .085, z - .028),
                  (x + .060 * side, y, z), .010, .008)
        drone.turned(mesh, "Machined metal", (x + .060 * side, y, z), (side, 0, 0),
                     [-.008, -.003, .004], [.012, .015, .014])
    camera = Mesh()
    drone.enclosure(camera, "Graphite composite", (0, 0, .003), (.054, .045, .051), .30)
    drone.lens(camera, (0, .001, .045), .034)
    return camera, pivot


def gear(mesh, clearance, track, wheel_z, nose_z, radius):
    for x, z, size in [(track, wheel_z, radius), (-track, wheel_z, radius), (0, nose_z, radius * .78)]:
        y = -clearance + size
        axis = (1, 0, 0)
        tyre = (x, y, z)
        drone.turned(mesh, "Elastomer", tyre, axis, np.array([-.37, -.29, -.16, .16, .29, .37]) * size,
                     np.array([.66, .87, 1, 1, .87, .66]) * size, 24)
        drone.turned(mesh, "Machined metal", tyre, axis, [-size * .39, size * .39], [size * .48] * 2, 20)
        drone.turned(mesh, "Graphite composite", tyre, axis, [-size * .42, size * .42], [size * .23] * 2, 12)
        fork = (x - math.copysign(size * .40, x), y, z)
        drone.rod(mesh, "Machined metal", (x * .35, -.033, z + .045), fork, .009, .006)
        if x:
            drone.rod(mesh, "Porcelain", (x * .34, -.009, z - .056), fork, .010, .006)


def hexacopter(mesh):
    p = drone.PROFILES[-1]
    # The hex uses a broad dual-pack deck, six separate brushless motors and a suspended payload.
    deck = drone.chassis(p)
    for material, surfaces in deck.by_material.items():
        mesh.add(material, surfaces)
    props = []
    for i, degrees in enumerate((30, -30, -90, -150, 150, 90)):
        theta = math.radians(degrees)
        dx, dz = math.sin(theta), math.cos(theta)
        end = np.array((.6 * dx, .003, .6 * dz))
        start = np.array((dx * .110, -.009, dz * .140))
        delta = end - start
        drone.rod(mesh, "Carbon twill", start, end, .023, .017)
        for fraction in (.12, .68, .89):
            drone.rod(mesh, "Accent" if fraction == .89 else "Graphite composite",
                      start + delta * fraction, start + delta * (fraction + .082), .025, .023)
        drone.rod(mesh, "Graphite composite", start + (0, -.021, 0), end + (0, -.016, 0), .006)
        pivot = (end[0], .067, end[2])
        motor(mesh, pivot)
        props.append(propeller(pivot, f"DRONE_ROTOR_{i + 1}", .24, (-1)**(i + 1), .5 + .72 * i))
    skids(mesh, .204, .235, .28)
    return props, optics(mesh, (0, -.145, .115))


def lift_and_cruise(mesh):
    shell(mesh, [(-.709, .023, .023, .024), (-.61, .027, .068, .059), (-.41, .021, .098, .081),
                 (-.14, .015, .124, .108), (.16, .014, .132, .118), (.36, .012, .115, .106),
                 (.50, .022, .077, .082), (.57, .025, .026, .030), (.58, .025, .006, .007)],
          [(0, 63, "Porcelain"), (63, 96, "Accent"), (96, 101, "Panel alloy"), (101, 180, "Graphite composite")])
    drone.enclosure(mesh, "Graphite composite", (0, .119, .105), (.073, .012, .127))
    drone.label(mesh, .1312, .14, .047, .022)
    wing(mesh, [(0, .056, .205, .42), (.52, .066, .178, .35), (.94, .104, .082, .212), (1.10, .124, .014, .12)])
    skids(mesh, .176, .28, .22)
    props = []
    for side in (1, -1):
        x = side * .36
        drone.rod(mesh, "Carbon twill", (x, .083, -.94), (x, .083, .51), .023, .023, 20)
        for z in (-.48, .48):
            drone.enclosure(mesh, "Accent", (x, .10, z), (.035, .032, .052), .26)
        fin(mesh, x, -.78, .082, .32, .19, .09, .075, side * .06)
    panel(mesh, [(-.418, .31, -.858, .13), (.418, .31, -.858, .13)])
    for code, side, fore, turn in (("FL", 1, 1, -1), ("FR", -1, 1, 1), ("RL", 1, -1, 1), ("RR", -1, -1, -1)):
        at = (side * .36, .165, fore * .48)
        motor(mesh, at)
        props.append(propeller(at, "DRONE_ROTOR_" + code, .24, turn, .4 + (side + fore) * .52))
    aft = (0, .032, -.74)
    spinner(mesh, aft, .054, rear=True)
    props.append(propeller(aft, "DRONE_PUSHER", .17, 1, -.65, axial=True))
    return props, optics(mesh, (0, -.104, .25))


def simplified_gear(points, normals, indices):
    """Collapse sub-centimetre fasteners and tyre tread into 7 mm vertex cells."""
    cells, inverse = np.unique(np.rint(points / .007).astype(int), axis=0, return_inverse=True)
    positions = np.zeros((len(cells), 3))
    directions = np.zeros_like(positions)
    np.add.at(positions, inverse, points)
    np.add.at(directions, inverse, normals)
    positions /= np.bincount(inverse)[:, None]
    bottom = points[:, 1].argmin()
    positions[inverse[bottom], 1] = points[bottom, 1]
    # Keep a unit normal on tiny double-sided features whose normals cancel in one cell.
    cancelled = np.linalg.norm(directions, axis=1) < 1e-6
    directions[cancelled] = (0, 1, 0)
    return positions, unit(directions), inverse[indices]


def kp2c_definition():
    # The separate DroneSim miniature can also be built without a VDT package.
    from models.vdt_kp2 import definition
    return definition("kp2c_v21")


def moulded_parts(body, surfaces, parts):
    """Put the built vehicle's Blender parts on the airframe and on the hinged surfaces, about their own pivots.

    Returns the skins by the blueprint's part names: kp2c_details.py finds joints and skin heights on them."""
    shells = {"_KP2A_Body": [], "_KP2A_Wing": [], "_KP2A_FlightSurface": []}
    moving = {name: (mesh, pivot) for name, mesh, pivot, _ in surfaces}
    for mesh, _ in moving.values():
        mesh.by_material.clear()                                   # the blueprint's own panel only gave the pivot
    for name, pieces in parts.items():
        owner, _, label = name.partition("__")
        skin = shells["_KP2A_Body" if label == "hull" else "_KP2A_Wing" if label == "wing" else "_KP2A_FlightSurface"]
        if owner not in moving and owner != "Airframe":
            raise ValueError(f"KP-2C has no part {owner}")
        for finish, surface in pieces:
            if label in ("hull", "wing", "skin"):
                skin.append(surface)
            if owner in moving:
                mesh, pivot = moving[owner]
                mesh.add(finish, surface.transformed(t=-pivot))
            else:
                body.add(finish, surface)
    if set(moving) != {name.partition("__")[0] for name in parts} - {"Airframe"}:
        raise ValueError("KP-2C moving parts changed")
    return shells


def kp2(body, hinged=False, *, span=2.4, folder=None, gear=()):
    """Transform the operator's original assembled KP-2A blueprint at uniform scale.

    The built vehicle (`hinged`) takes its moulded shell, gear and saddles from the Blender parts in `folder`.
    `gear` takes the wheels and the steered leg (kp2c_details.running_gear).
    """
    vdt_model = kp2c_definition() if hinged else None
    directory = LIBRARY / "aircraft/civilian/kp2a"
    source = json.loads((directory / "asset.json").read_text(encoding="utf-8"))
    file = directory / source["model"]["path"]
    if hashlib.sha256(file.read_bytes()).hexdigest() != source["model"]["sha256"]:
        raise ValueError("KP-2A source differs from its registered model digest")
    doc, binary = glb_scene.read_glb(file)
    matrices = glb_scene.world_matrices(doc)
    nodes = {node["name"]: i for i, node in enumerate(doc["nodes"])}
    # Positive source X is nose and negative source Z is port (red position light).
    to_mini = np.array(((0, 0, -1), (0, 1, 0), (1, 0, 0)))
    scale = span / source["display"]["extent"]["z"]

    def part_index(suffix):
        return next(index for name, index in nodes.items() if name.endswith(suffix))

    def world_point(suffix):
        return matrices[part_index(suffix)][:3, 3]

    def primitives(index):
        return doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]

    gear_index = part_index("_KP2A_Gear")
    ground_y = min(glb_scene.accessor(doc, binary, p["attributes"]["POSITION"])[:, 1].min()
                   for p in primitives(gear_index))
    front_x = world_point("_PropellerA_CW_L")[0]
    rear_x = world_point("_PropellerB_CCW_L")[0]
    origin = np.array(((front_x + rear_x) / 2, ground_y + .17 / scale, 0))

    def to_body(point):
        return ((point - origin) @ to_mini.T) * scale

    surfaces = []
    shells = {}
    axes = {p["name"]: p["axis"] for p in source["flight_visual"]["rotors"]["control_surfaces"]["nodes"]}

    def copy_part(mesh, suffix, paint, offset=(0, 0, 0), reduce_gear=False):
        index = part_index(suffix)
        matrix = matrices[index]
        for part, primitive in enumerate(primitives(index)):
            material = doc["materials"][primitive["material"]]["name"]
            finish = paint.get(material) if isinstance(paint, dict) else paint
            if finish is None:
                continue
            attrs = primitive["attributes"]
            p = glb_scene.accessor(doc, binary, attrs["POSITION"])
            p = to_body(p @ matrix[:3, :3].T + matrix[:3, 3])
            n = unit(glb_scene.accessor(doc, binary, attrs["NORMAL"]) @ np.linalg.inv(matrix[:3, :3]) @ to_mini.T)
            i = glb_scene.accessor(doc, binary, primitive["indices"]).astype(int).reshape(-1, 3)
            if reduce_gear:
                p, n, i = simplified_gear(p, n, i)
            p = p - offset
            target = mesh
            if hinged and suffix == "_KP2A_FlightSurface":
                name = f"KP2_control_surface_{part}"
                axis = to_mini @ np.asarray(axes[name])
                # The most forward points perpendicular to the swept hinge are
                # on its leading edge. Move the mesh origin there at mid-span.
                forward = np.asarray(Z) - axis * axis[2]
                chordwise = p @ forward
                leading = p[chordwise >= chordwise.max() - 0.015 * np.ptp(chordwise)]
                pivot = leading.mean(axis=0)
                pivot += axis * ((np.min(p @ axis) + np.max(p @ axis)) / 2 - pivot @ axis)
                target = Mesh()
                surfaces.append((name, target, pivot, axis.tolist()))
                p = p - pivot
            target.add(finish, Surface(p, n, np.zeros((len(p), 2)), i))

    # The VDT flies the KP-2C as it was built (kp2c_details.py): carbon booms, bare motors on
    # tilt brackets, wooden propellers, an all-white airframe. The DroneSim miniature keeps
    # the blueprint's faired booms and nacelles.
    built = hinged
    if built:
        copy_part(body, "_KP2A_FlightSurface", "Porcelain")
        shells = moulded_parts(body, [*surfaces, *gear], details.parts(folder))
    else:
        white = "Opaque white fuselage"
        copy_part(body, "_KP2A_Body", {"MI_CarPaint_White": white, "MI_Plastic_Clean": white})
        copy_part(body, "_KP2A_BodyWindow", white)
        copy_part(body, "_KP2A_Wing", {"MI_CarPaint_White": "Porcelain", "MI_CarPaint_Blue": "Accent"})
        copy_part(body, "_KP2A_FlightSurface", "Porcelain")
        copy_part(body, "_KP2A_Gear", {"MI_CarPaint_White": "Porcelain", "MI_Rubber_Rough": "Elastomer",
                                       "MI_Metal_Steel": "Machined metal", "MI_Plastic_Rough": "Graphite composite"},
                  reduce_gear=True)
    for colour, finish in (("Red", "Port light"), ("Green", "Navigation light"),
                           ("White_L", "Panel alloy"), ("White_R", "Panel alloy")):
        copy_part(body, "_PositionLight_" + colour, finish)
    mounts = {}
    props = []
    boom_x = []
    for code, side, clock, turn in (("FL", "L", "CW", -1), ("FR", "R", "CCW", 1),
                                    ("RL", "L", "CCW", 1), ("RR", "R", "CW", -1)):
        front = code.startswith("F")
        prefix = "A" if front else "B"
        suffix = f"_Propeller{prefix}_{clock}_{side}"
        shaft = to_body(world_point(suffix))
        if front:
            mount = Mesh()
            hinge = to_body(world_point(f"_TiltServoMain_{clock}_{side}_Bone"))
            if not built:
                copy_part(body, "_KP2A_Boom1_" + side, "Porcelain")
                copy_part(mount, "_KP2A_TiltRotorCover_" + side, "Porcelain", hinge)
                copy_part(mount, "_Boom3_" + side, "Porcelain", hinge)
            mounts["DRONE_TILT_" + code] = (mount, hinge)
            boom_x.append(hinge[0])
        rot = Mesh()
        copy_part(rot, suffix, {"MI_Plastic_Satin": "Graphite composite", "MI_Plastic_Clean": "Propeller"}, shaft)
        if built:
            details.seat_rotor(rot, front)
            details.wooden_blades(rot, front, turn, vdt_model.diameter * span / (2 * vdt_model.span), vdt_model.blades)
        if built and front:
            details.tilt_fittings(body, mount, rot, hinge, shaft, 1 if side == "L" else -1)
        elif built:
            details.rear_motor(body, rot, shaft)
        props.append(("DRONE_ROTOR_" + code, rot, shaft, "z" if front else "y", turn))
    if built:
        details.booms(body, boom_x)
        details.joints(body, shells)
        details.control_linkages(body, [(mesh, pivot, axis) for _, mesh, pivot, axis in surfaces], shells)
    return props, mounts, source, surfaces, shells


def high_wing(mesh):
    shell(mesh, [(-.66, .073, .009, .016), (-.55, .062, .031, .034), (-.29, .042, .058, .057),
                 (-.095, .016, .085, .071), (.13, .012, .102, .081), (.32, .023, .090, .082),
                 (.48, .041, .071, .068), (.59, .055, .047, .050)],
          [(0, 65, "Porcelain"), (65, 81, "Accent"), (81, 92, "Porcelain"), (92, 105, "Ink"), (105, 180, "Porcelain")], exponent=.68)
    shell(mesh, [(-.21, .072, .043, .034), (-.12, .086, .073, .052), (.00, .096, .092, .075),
                (.16, .096, .099, .079), (.25, .083, .093, .062), (.34, .067, .076, .031)],
          [(0, 47, "Porcelain"), (47, 53, "Canopy frame"), (53, 124, "Glazing"), (124, 180, "Porcelain")], exponent=.68)
    wing(mesh, [(0, .172, .195, .308), (.63, .180, .180, .285), (.84, .201, .112, .19), (.9, .213, .068, .115)])
    for side in (-1, 1):
        foot = (side * .076, -.034, .075)
        drone.rod(mesh, "Porcelain", foot, (side * .594, .175, .116), .009, .007)
        drone.rod(mesh, "Porcelain", foot, (side * .594, .175, -.036), .008, .006)
        drone.rod(mesh, "Canopy frame", (side * .086, .151, .109), (side * .10, .087, .103), .004)
        panel(mesh, [(0, .053, -.406, .206), (side * .279, .070, -.45, .144), (side * .305, .072, -.51, .081)],
              "Accent", bands=((.82, "Porcelain"),))
    fin(mesh, 0, -.327, .061, .28, .30, .1, .207)
    gear(mesh, .13, .147, -.042, .389, .051)
    at = (0, .06, .632)
    spinner(mesh, at, .062)
    return [propeller(at, "DRONE_PROP_1", .15, 1, .48, axial=True)], None


def glider(mesh):
    shell(mesh, [(-.725, .072, .008, .009), (-.59, .068, .015, .019), (-.31, .057, .021, .027),
                (-.15, .034, .031, .040), (.01, .012, .044, .062), (.16, .011, .071, .081),
                (.33, .016, .084, .088), (.48, .020, .075, .075), (.60, .030, .052, .054), (.684, .035, .027, .028)],
          [(0, 76, "Porcelain"), (76, 89, "Accent"), (89, 97, "Ink"), (97, 180, "Porcelain")])
    shell(mesh, [(.058, .069, .014, .022), (.13, .079, .055, .044), (.27, .083, .075, .067),
                (.38, .085, .077, .065), (.47, .073, .069, .057), (.55, .061, .048, .038), (.59, .058, .013, .012)],
          [(0, 118, "Glazing"), (118, 130, "Canopy frame"), (130, 180, "Porcelain")])
    wing(mesh, [(0, .035, .178, .214), (.64, .062, .142, .163), (1.13, .102, .083, .105),
               (1.34, .136, .016, .063), (1.40, .181, -.030, .026)])
    fin(mesh, 0, -.446, .068, .257, .258, .095, .158)
    for side in (-1, 1):
        panel(mesh, [(0, .243, -.575, .122), (side * .226, .249, -.596, .095), (side * .28, .252, -.624, .047)])
    gear(mesh, .12, .090, .087, .438, .032)
    at = (0, .035, .697)
    spinner(mesh, at, .041)
    return [propeller(at, "DRONE_PROP_1", .13, 1, .64, axial=True)], None


BUILDERS = {"hex_pro": hexacopter, "vtol_pusher": lift_and_cruise, "kp2_mini": kp2,
            "high_wing": high_wing, "powered_glider": glider}


def build(aircraft, library, *, vdt_rig=False):
    body = Mesh()
    mounts = {}
    surfaces = []
    gear = details.running_gear() if vdt_rig else []
    source = None
    if aircraft.name == "kp2_mini":
        props, mounts, source, surfaces, _ = kp2(body, hinged=vdt_rig, span=aircraft.span, gear=gear,
                                               folder=library / "aircraft/civilian/drone_kp2_mini")
        camera = None
    else:
        props, camera = BUILDERS[aircraft.name](body)
    profile = replace(drone.PROFILES[-1], marking=aircraft.marking)
    palette = drone.materials(profile)
    palette.update({"Porcelain": drone.mat((.92, .94, .94), .35, .12), "Accent": drone.mat(aircraft.paint, .32, .23),
                    "Ink": drone.mat((.13, .19, .23), .38, .23), "Glazing": drone.mat((.13, .26, .33), .15, .56),
                    "Canopy frame": drone.mat((.20, .26, .27), .34, .45),
                    "Port light": drone.mat((.93, .25, .21), .24, .10, emissive=(.42, .04, .02))})
    palette["Opaque white fuselage"] = drone.mat((.94, .95, .95), .38, .08)
    if vdt_rig:
        palette.update(details.finishes(palette["Carbon twill"]["textures"]["base"]))
    doc = Gltf("AeroDT civilian airframe modeller")
    doc.root("DRONE_" + aircraft.name.upper())
    meshes = [("Airframe", body, (0, 0, 0))]
    if camera is not None:
        meshes.append(("DRONE_GIMBAL", *camera))
    meshes.extend((name, mesh, at) for name, (mesh, at) in mounts.items())
    meshes.extend((name, mesh, at) for name, mesh, at, _, _ in props)
    meshes.extend((name, mesh, at) for name, mesh, at, _ in surfaces)
    mount_for_rotor = {name.replace("_TILT_", "_ROTOR_"): name for name in mounts}
    node_indices = {}
    for name, mesh, at in meshes:
        parent = mount_for_rotor.get(name)
        translation = at - mounts[parent][1] if parent else at
        node_indices[name] = doc.mesh(name, mesh, palette, translation=translation,
                                      parent=node_indices[parent] if parent else 0)
    pivots = {name: at for name, _, at, _ in gear}
    parents = {name: parent for name, parent, *_ in details.gear.MOVERS}
    for name, mesh, at, _ in gear:
        parent = parents[name]
        node_indices[name] = details.gear_node(doc, name, mesh, palette, at - pivots[parent] if parent else at,
                                               node_indices[parent] if parent else 0)
    blade_count = 5 if source else 2
    if vdt_rig:
        blade_count = kp2c_definition().blades
    for index, (name, _, _, axis, turn) in enumerate(props):
        drone.add_propeller_sweep(doc, node_indices[name], "xyz".index(axis), turn, index, blade_count)
    if vdt_rig:
        # The blurred disc takes the wooden blades' colour.
        sweep = next(m for m in doc.doc["materials"] if m["name"] == "Propeller sweep")
        wood = palette["Propeller sweep colour"]["color"]
        sweep["pbrMetallicRoughness"]["baseColorFactor"][:3] = [round(float(c), 6) for c in srgb_to_linear(wood)]
        folder = library / "aircraft/civilian/drone_kp2_mini"
        meta_path = folder / "asset.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        raw = doc.bytes()
        path = "vdt_model.glb"
        (folder / path).write_bytes(raw)
        meta["vdt_visual"] = {"path": path, "sha256": hashlib.sha256(raw).hexdigest(),
                              "parts": meta["vdt_visual"]["parts"],
                              "control_surfaces": [{"name": name, "axis": axis} for name, _, _, axis in surfaces]}
        meta["vdt_visual"]["running_gear"], meta["moving_parts"]["landing_gear"] = details.gear_records()
        write_json(meta_path, meta)
        return
    vertices = np.concatenate([s.P + pos for _, mesh, pos in meshes
                               for parts in mesh.by_material.values() for s in parts])
    extent = np.ptp(vertices, axis=0)
    tool = "tools/visual_assets/build_civilian_airframes.py"
    default_axis = props[0][3]
    moving = {"propellers": [{"node": name, "axis": list(Y if axis == "y" else Z),
                               "turn": turn, "role": "propeller"} for name, _, _, axis, turn in props]}
    if camera:
        moving["camera"] = {"node": "DRONE_GIMBAL", "pitch_axis": [1, 0, 0], "forward_axis": list(Z)}
    dimensions = {"wing_span_m": aircraft.span} if aircraft.span else {"motor_diagonal_m": 1.2}
    metadata = {
        "title": aircraft.title, "source": {"provider": "aerodt", "url": "", "original_file": None, "note": tool},
        "rights": {"label": "AeroDT own work", "credit": "AeroDT", "url": "", "public_export": True,
                  "note": "Original parametric geometry, finishes and markings authored for AeroDT."},
        "representation": "mission_visualization", "aliases": [],
        "display": {"up_axis": "+Y", "forward_axis": "+Z", "right_axis": "-X", "origin": "body centre",
                   "reference_extent_m": round(float(max(extent)), 6),
                   "extent": dict(zip(("width_x", "height_y", "length_z"), extent.round(6))),
                   "ground_clearance_m": aircraft.clearance, "scale_basis": "Original design dimensions in metres.",
                   **dimensions},
        "rotors": {"axis": default_axis, "nodes": [{"name": name, "axis": axis, "turn": turn}
                                               for name, _, _, axis, turn in props]},
        "moving_parts": moving, "conversion": {"operation": "procedural_build", "tool": tool,
                                             "note": "Original airframe, articulated propulsion and civil livery."},
    }
    if source:
        metadata["source"] = {"provider": source["source"]["provider"], "url": source["source"]["url"],
                              "original_file": "aircraft/civilian/kp2a/model.glb", "sha256": source["model"]["sha256"],
                              "note": "Derived from the local operator-owned assembled KP-2A blueprint exterior."}
        metadata["rights"] = dict(source["rights"])
        metadata["rights"]["note"] = "Operator-owned KP-2A exterior; opaque miniature finish with original decal textures omitted."
        metadata["conversion"] = {"operation": "derived_visual", "tool": tool,
                                  "note": "Uniform 2.40 m span, original closed wings, fuselage, four propellers and tilt hinge pivots. "
                                          "The windshield and trim use opaque white paint. Landing gear is simplified at 7 mm."}
        metadata["display"]["scale_basis"] = "Uniformly scaled from the registered KP-2A wing span, datum 0.17 m above the tyre contact plane."
        metadata["moving_parts"]["tilt"] = {"nodes": list(mounts), "axis": [-1, 0, 0]}
        # The front rotors are authored pulling. The display counts tilt from lifting (nought) to pulling (ninety)
        # and turns each hinge by tilt*sign + offset (rotor_spin.js): lifting is the authored pose turned back 90.
        metadata["rotors"]["tilt"] = {"axis": "x", "sign": 1, "frame": "parent",
                                      "nodes": [{"name": name, "axis": "x", "sign": 1, "offset_deg": -90}
                                                for name in mounts]}
    identifier = "drone_" + aircraft.name
    if source:                                                    # the built vehicle's pinned Blender parts outlive a rebuild
        kept = json.loads((library / "aircraft/civilian" / identifier / "asset.json").read_text(encoding="utf-8"))["vdt_visual"]["parts"]
    record = add_asset(library, identifier, "aircraft/civilian", doc.bytes(), metadata)
    record["geometry"]["triangles"] = sum(doc.doc["accessors"][p["indices"]]["count"] // 3
                                          for mesh in doc.doc["meshes"] for p in mesh["primitives"])
    write_json(library / "aircraft/civilian" / identifier / "asset.json", record)
    if source:
        record["vdt_visual"] = {"parts": kept}
        write_json(library / "aircraft/civilian" / identifier / "asset.json", record)
        build(aircraft, library, vdt_rig=True)


def review_vdt_rig(library):
    """Validate the KP-2C flight model in Edge and render its picture for the VDT screens."""
    import subprocess
    from PIL import Image
    folder = library / "aircraft/civilian/drone_kp2_mini"
    meta = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    visual = meta["vdt_visual"]
    output = drone.ROOT / "data/workspace/visual_assets/browser/drone_kp2_mini_vdt"
    node = shutil.which("node") or str(Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe")
    subprocess.run([node, str(Path(__file__).with_name("render_aircraft_views.cjs")), "--model", str(folder / visual["path"]),
                    "--out", str(output), "--forward", "Z", "--views", "cutout", "--validate", "yes"], check=True)
    report = json.loads((output / "render.json").read_text())
    if report["errors"] or report["gltf"]["errors"] or report["sha256"] != visual["sha256"]:
        raise ValueError("Review did not pass for the KP-2C flight model")
    cutout = Image.open(output / "cutout.png").convert("RGBA")
    cutout = cutout.crop(cutout.getchannel("A").getbbox())
    cutout.thumbnail((720, 480), Image.Resampling.LANCZOS)
    cutout.save(folder / "vdt_preview.webp", quality=94, method=6)
    raw = (folder / "vdt_preview.webp").read_bytes()
    visual["preview"] = {"path": "vdt_preview.webp", "sha256": hashlib.sha256(raw).hexdigest()}
    visual["validation"] = {"gltf_validator_version": report["gltf"]["version"], "gltf_errors": report["gltf"]["errors"],
                            "gltf_warnings": report["gltf"]["warnings"], "triangles": report["triangles"]}
    write_json(folder / "asset.json", meta)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", type=Path, default=LIBRARY)
    parser.add_argument("--review", action="store_true")
    parser.add_argument("--vdt-rig", action="store_true", help="Build the KP-2 miniature's articulated VDT exterior")
    parser.add_argument("--aircraft", choices=tuple(BUILDERS), nargs="+", default=tuple(BUILDERS))
    args = parser.parse_args()
    if args.vdt_rig:
        build(next(a for a in AIRCRAFT if a.name == "kp2_mini"), args.library, vdt_rig=True)
        if args.review:
            review_vdt_rig(args.library)
        raise SystemExit(0)
    selected = [aircraft for aircraft in AIRCRAFT if aircraft.name in args.aircraft]
    for aircraft in selected:
        build(aircraft, args.library)
    if args.review:
        for aircraft in selected:
            drone.review(aircraft, args.library)
