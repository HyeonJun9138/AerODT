"""KP-2A, KP2A-SKID and KP-2C exterior parts modelled in Blender (2026-12-29): pinned, seated and continuous."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
FLEET = ROOT / "models/visual_assets/aircraft/civilian"
EXPORT = "AeroDTExport_kari_kp2a_"


def record(name):
    return json.loads((FLEET / name / "asset.json").read_text(encoding="utf-8"))


def pinned(name):
    if name == "kp2a":
        return record(name)["flight_visual"]["airframe_parts"]["parts_sha256"]
    if name == "kp2a_skid":
        return record(name)["flight_visual"]["landing_gear"]["parts_sha256"]
    return record(name)["vdt_visual"]["parts"]["sha256"]


def triangles(path, node, materials=None):
    """World triangles of a node, by its exact name."""
    from glb_scene import accessor, read_glb, world_matrices
    doc, raw = read_glb(path)
    worlds = world_matrices(doc)
    index = next(i for i, n in enumerate(doc["nodes"]) if n.get("name") == node)
    out = []
    for p in doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]:
        if materials and doc["materials"][p["material"]]["name"] not in materials:
            continue
        q = np.asarray(accessor(doc, raw, p["attributes"]["POSITION"]), float)
        q = q @ worlds[index][:3, :3].T + worlds[index][:3, 3]
        out.append(q[np.asarray(accessor(doc, raw, p["indices"]), int).reshape(-1, 3)])
    return np.concatenate(out)


@pytest.mark.parametrize("name", ["kp2a", "kp2a_skid", "drone_kp2_mini"])
def test_the_blender_parts_are_the_ones_the_model_was_built_from(name):
    assert hashlib.sha256((FLEET / name / "source/parts.glb").read_bytes()).hexdigest() == pinned(name)


def test_kp2a_drops_what_the_cowls_hide_and_keeps_the_nodes():
    from glb_scene import read_glb
    doc, _ = read_glb(FLEET / "kp2a/flight_kp2a_refined_model.glb")
    housings = [n for n in doc["nodes"] if any(k in n.get("name", "") for k in ("_Gearbox_", "_Inverter_", "PublicParts_Motor_"))]
    assert len(housings) == 12 and not any("mesh" in n for n in housings)


def test_kp2a_box_wing_keeps_the_recorded_span_and_rounds_its_corners():
    tri = triangles(FLEET / "kp2a/source/parts.glb", EXPORT + "03_KP2A_Parts_KP2A_Wing__skin", {"MI_CarPaint_White", "MI_CarPaint_Blue"})
    assert np.ptp(tri[..., 2]) == pytest.approx(7.351877, abs=2e-5)
    # Ahead of the hinge lines, where the skin is one surface, the outer corners turn by small steps along the leading edge.
    corner = tri[(tri[..., 2].min(axis=1) > 3.44) & (tri[..., 1].min(axis=1) > 2.55)]
    n = np.cross(corner[:, 1] - corner[:, 0], corner[:, 2] - corner[:, 0])
    n = n[np.linalg.norm(n, axis=1) > 1e-9]
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    around = np.sort(np.degrees(np.arctan2(n[:, 2], n[:, 1]))[np.abs(n[:, 0]) < .5])
    outer = around[(around > 0) & (around < 90)]
    assert np.diff(outer).max() < 9                                  # the acquired corner was two facets


def test_skid_fittings_sit_on_the_tubes():
    import kp2a_skid_gear as gear
    path = FLEET / "kp2a_skid/source/parts.glb"
    shoes = triangles(path, "KP2A_SKID_gear__KP2A_SKID_wear_strips_and_saddles").reshape(-1, 3)
    low = shoes[shoes[:, 1] < .004]
    assert shoes[:, 1].min() == pytest.approx(0, abs=.0025)
    assert np.abs(np.abs(low[:, 2]) - gear.SKID_Z).max() < gear.SKID_R
    saddles = triangles(path, "KP2A_SKID_gear__KP2A_SKID_saddles").reshape(-1, 3)
    for x in gear.STRUT_X:
        for side in (1, -1):
            near = saddles[(np.abs(saddles[:, 0] - x - gear.FOOT_DX) < .12) & (saddles[:, 2] * side > 0)]
            assert len(near) and near[:, 1].min() < gear.SKID_R < near[:, 1].max()        # wrapped round the skid tube


def test_kp2c_stands_on_four_tyres_and_its_booms_are_clamped_to_the_wing():
    path = FLEET / "drone_kp2_mini/source/parts.glb"
    tyres = np.concatenate([triangles(path, node + "__tyres") for node in ("DRONE_NOSE_WHEEL", "DRONE_WHEELS")]).reshape(-1, 3)
    for x, z in ((.0293, .546), (-.0293, .546), (.2759, -.1084), (-.2759, -.1084)):
        one = tyres[(np.abs(tyres[:, 0] - x) < .016) & (np.abs(tyres[:, 2] - z) < .05)]
        assert one[:, 1].min() == pytest.approx(-.170, abs=3e-4)
    saddles = triangles(path, "Airframe__saddles").reshape(-1, 3)
    wing = triangles(path, "Airframe__wing").reshape(-1, 3)
    for side in (1, -1):
        mine = saddles[saddles[:, 0] * side > 0]
        assert np.abs(mine[:, 0].mean() - side * .5306) < .002
        under = wing[(np.abs(wing[:, 0] - side * .5306) < .2) & (wing[:, 2] < mine[:, 2].max()) & (wing[:, 2] > mine[:, 2].min())]
        assert mine[:, 1].min() < .3245 and mine[:, 1].max() > under[:, 1].min()        # from below the tube into the wing


def turned(points, pivot, axis, degrees):
    k, a, p = np.asarray(axis, float), np.radians(degrees), points - pivot
    return p * np.cos(a) + np.cross(k, p) * np.sin(a) + np.outer(p @ k, k) * (1 - np.cos(a)) + pivot


def test_kp2c_rolls_on_its_wheels_and_steers_about_its_raked_strut():
    import kp2c_gear_spec as gear
    from glb_scene import read_glb, world_matrices
    visual = record("drone_kp2_mini")["vdt_visual"]
    path = FLEET / "drone_kp2_mini" / visual["path"]
    doc, _ = read_glb(path)
    index = {n["name"]: i for i, n in enumerate(doc["nodes"])}
    worlds = world_matrices(doc)
    parts = {part["name"]: part for part in visual["running_gear"]["nodes"]}
    assert [(n, p.get("parent"), tuple(p["axis"]), p["channel"]) for n, p in parts.items()] == [(n, q, tuple(a), c) for n, q, _, a, c in gear.MOVERS]
    points = {}
    for node, parent, pivot, axis, channel in gear.MOVERS:
        assert worlds[index[node]][:3, 3] == pytest.approx(pivot, abs=1e-6)
        assert index[node] in doc["nodes"][index[parent] if parent else 0]["children"]
        assert len(doc["meshes"][doc["nodes"][index[node]]["mesh"]]["primitives"]) == 1                 # one draw for each part
        points[node] = triangles(path, node).reshape(-1, 3)
        if channel == "wheels":
            assert np.linalg.norm((points[node] - pivot)[:, 1:], axis=1).max() == pytest.approx(gear.RADIUS[node], abs=1e-4)
            assert points[node][:, 1].min() == pytest.approx(gear.GROUND, abs=3e-4)
            top = np.array([pivot]) + [0, gear.RADIUS[node], 0]
            assert (turned(top, pivot, axis, 10) - top)[0, 2] > .005                                        # rolls forward
            # Half a hole's pitch on, the wheel is not the same picture: a turn can be seen.
            rim = lambda q: {tuple(v) for v in np.round(q[np.linalg.norm((q - pivot)[:, 1:], axis=1) < .021], 4)}
            assert len(rim(points[node]) - rim(turned(points[node], pivot, axis, 36))) > 100
    # Twenty degrees to starboard: the front of the tyres goes there, and nothing that turns reaches what stands still.
    pivot, axis = np.array(gear.COLLAR), gear.RAKE
    leg = np.concatenate([points[gear.STEER], points[gear.NOSE_WHEEL]])
    front = leg[leg[:, 2] > leg[:, 2].max() - .004]
    assert (turned(front, pivot, axis, 20) - front)[:, 0].mean() < -.01
    still = triangles(path, "Airframe")
    centres = still.mean(axis=1)
    near = centres[(np.abs(centres[:, 0]) < .08) & (np.abs(centres[:, 2] - .53) < .12) & (centres[:, 1] < .06)]
    low = near[:, 1].min()
    for degrees in (-24, 0, 24):
        moved = turned(leg, pivot, axis, degrees)
        assert moved[:, 1].max() < low + .012 and moved[:, 1].min() > gear.GROUND - .0045              # the raked axis leans the pair
    assert visual["path"] and record("drone_kp2_mini")["moving_parts"]["landing_gear"]["legs"][0]["steer"]["node"] == gear.STEER
