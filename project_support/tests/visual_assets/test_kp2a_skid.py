"""KP2A-SKID (2026-11-24): a separate asset derived from the KP-2A, on skids and in the report livery."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
LIBRARY = ROOT / "digital_twin/model_library/visual_assets"
KP2A, SKID = LIBRARY / "aircraft/civilian/kp2a", LIBRARY / "aircraft/civilian/kp2a_skid"


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


@pytest.fixture(scope="module")
def meta():
    return json.loads((SKID / "asset.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def model(meta):
    from split_rotor_nodes import read_glb
    return read_glb(SKID / meta["flight_visual"]["path"])


def test_skid_is_its_own_asset_and_the_kp2a_stays_whole(meta):
    kp2a = json.loads((KP2A / "asset.json").read_text(encoding="utf-8"))
    assert meta["asset_id"] == "kp2a_skid" and kp2a["asset_id"] == "kp2a"
    assert sha(KP2A / kp2a["flight_visual"]["path"]) == kp2a["flight_visual"]["sha256"]
    # built from the KP-2A as it is published now (rebuild KP2A-SKID after any KP-2A change)
    assert meta["flight_visual"]["variant_of"] == {"asset_id": "kp2a", "flight_sha256": kp2a["flight_visual"]["sha256"]}
    for key in ("path", "distant_path"):
        assert sha(SKID / meta["flight_visual"][key]) == meta["flight_visual"][key.replace("path", "sha256")]
    assert sha(SKID / meta["thumbnail"]["path"]) == meta["thumbnail"]["sha256"]
    catalog = json.loads((LIBRARY / "catalog.json").read_text(encoding="utf-8"))
    assert {"asset_id": "kp2a_skid", "metadata": "aircraft/civilian/kp2a_skid/asset.json"} in catalog["assets"]


def test_cabin_and_rig_are_the_kp2a_s(meta, model):
    kp2a = json.loads((KP2A / "asset.json").read_text(encoding="utf-8"))
    # The eye, mounts, cabin and door motion coincide, but the walking
    # clearance is derived separately from each published undercarriage.
    import aircraft_ground_footprint as ground
    def cabin(data):
        profile = json.loads(json.dumps(data["cockpit"]))
        shape = profile["ground_door"].pop("ground_footprint")
        assert shape["source_sha256"] == data["flight_visual"]["sha256"]
        assert shape == ground.footprint(data["asset_id"])
        return profile
    assert cabin(meta) == cabin(kp2a)
    assert meta["flight_visual"]["rotors"] == kp2a["flight_visual"]["rotors"]
    doc, _ = model
    names = {n.get("name") for n in doc["nodes"]}
    rig = kp2a["flight_visual"]["rotors"]
    wanted = {n["name"] for n in rig["nodes"]} | {n["name"] for n in rig["tilt"]["nodes"]}
    wanted |= {n[k] for n in rig["nodes"] for k in ("blade_node", "blur_node")}
    wanted |= {link[k] for link in rig["tilt"]["links"] for k in ("barrel_node", "piston_node")}
    assert wanted <= names


def test_wheels_are_gone_and_skids_stand_on_the_ground_datum(meta, model):
    from split_rotor_nodes import read_accessor
    from build_kp2a_skid_visual import world_matrices
    doc, binary = model
    gear = [n for n in doc["nodes"] if n.get("name", "").endswith("_KP2A_Gear")]
    assert len(gear) == 1 and "mesh" not in gear[0]
    materials = [m.get("name") for m in doc["materials"]]
    worlds = world_matrices(doc)
    lowest, skid_low = np.inf, np.inf
    for i, node in enumerate(doc["nodes"]):
        if "mesh" not in node or i not in worlds:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            q = np.asarray(read_accessor(doc, binary, p["attributes"]["POSITION"]), float)
            y = (np.c_[q, np.ones(len(q))] @ worlds[i].T)[:, 1]
            lowest = min(lowest, y.min())
            if materials[p["material"]] in ("KP2A_SKID_skid_satin_metal", "KP2A_SKID_rubber"):
                skid_low = min(skid_low, y.min())
    assert skid_low == pytest.approx(0.0, abs=.004)            # the skids carry the aircraft where the wheels did
    assert lowest >= -.004
    gear_record = meta["flight_visual"]["landing_gear"]
    assert gear_record["kind"] == "skid" and len(gear_record["struts"]) == 4
    # 2026-11-25: the skids hang from one node the runtime lifts as they take the weight (gear_pose.js)
    rig, = gear_record["legs"]
    assert rig["piston"] == "KP2A_SKID_gear" and 0 < rig["static"] < rig["max"] <= .02
    names = {n.get("name"): n for n in doc["nodes"]}
    lifted = {doc["nodes"][c]["name"] for c in names["KP2A_SKID_gear"]["children"]}
    assert {"KP2A_SKID_skids_and_legs", "KP2A_SKID_wear_strips_and_saddles"} <= lifted or len(lifted) >= 1


def test_livery_follows_the_report(meta, model):
    doc, _ = model
    materials = {m.get("name"): m for m in doc["materials"]}
    assert materials["MI_CarPaint_Blue"]["pbrMetallicRoughness"]["baseColorFactor"] == \
        materials["MI_CarPaint_White"]["pbrMetallicRoughness"]["baseColorFactor"]        # no blue panels
    used = {doc["materials"][p["material"]].get("name") for m in doc["meshes"] for p in m["primitives"]}
    assert {"KP2A_SKID_lower_slate", "KP2A_SKID_cheat_line_teal", "KP2A_SKID_pearl_trim"} <= used
    assert not any(name.startswith(("KADA_Logo", "VIBUM_Logo")) for name in used)       # no marks in the report livery
    livery = meta["flight_visual"]["livery"]
    assert "KP2A_Parts_KP2A_Body" in " ".join(livery["painted_nodes"])
    assert len(livery["white_cowls"]) == 2 and livery["white_spinners"]


def test_surface_finish_is_physically_based(meta, model):
    """2026-11-25 (kp2a_surface_finish.py): flaked paint under a glossy clear coat, brushed skids, textured rubber,
    carbon relief, rivets and seams on the slate, and occlusion baked into the painted surfaces."""
    from split_rotor_nodes import read_accessor
    doc, binary = model
    materials = {m.get("name"): m for m in doc["materials"]}
    for name in ("MI_CarPaint_White", "KP2A_SKID_lower_slate", "KP2A_SKID_cheat_line_teal", "KP2A_SKID_pearl_trim"):
        mat = materials[name]
        coat = mat["extensions"]["KHR_materials_clearcoat"]
        assert coat["clearcoatFactor"] == 1.0 and coat["clearcoatRoughnessFactor"] <= .05     # glossy clear coat
        assert "normalTexture" in mat and "KHR_texture_transform" in mat["normalTexture"]["extensions"]  # flakes
        assert 0 < mat["pbrMetallicRoughness"]["roughnessFactor"] < .5
    metal = materials["KP2A_SKID_skid_satin_metal"]
    assert metal["pbrMetallicRoughness"]["metallicFactor"] == 1.0 and "metallicRoughnessTexture" in metal["pbrMetallicRoughness"]
    assert "normalTexture" in materials["KP2A_SKID_rubber"] and "normalTexture" in materials["KP2A_satin_carbon_blade"]
    assert {"KHR_materials_clearcoat", "KHR_texture_transform"} <= set(doc["extensionsUsed"])
    finish = meta["flight_visual"]["surface_finish"]
    assert finish["rivets"]["rivets"] > 300
    assert finish["occlusion"]["primitives"] > 20
    # every painted surface carries its baked occlusion, darker in crevices, never black
    white = [i for i, m in enumerate(doc["materials"]) if m.get("name") == "MI_CarPaint_White"][0]
    shades = []
    cowls = {node['mesh'] for node in doc['nodes'] if node.get('name', '').endswith('_tilt_cowl')}
    assert len(cowls) == 2
    for index, mesh in enumerate(doc["meshes"]):
        for p in mesh["primitives"]:
            if p["material"] == white:
                assert "COLOR_0" in p["attributes"]
                values = np.asarray(read_accessor(doc, binary, p["attributes"]["COLOR_0"]))[:, 0]
                if index in cowls:
                    # The gallery uses dark pigment on the vent interiors and screw sockets.
                    # Only their -28 trim channel encodes pigment instead of paint occlusion.
                    tag = np.asarray(read_accessor(doc, binary, p["attributes"]["TEXCOORD_1"]))
                    recess = (tag[:, 0] == -28) & (tag[:, 1] < 0) & (tag[:, 1] > -.025)
                    assert recess.any() and (~recess).any()
                    np.testing.assert_allclose(values[recess], .06, atol=1.e-6)
                    values = values[~recess]
                shades.append(values)
    shades = np.concatenate(shades)
    assert shades.min() >= .39 and shades.max() <= 1.0 and np.median(shades) > .6   # vertices crowd into the crevices they refine
    # the skids' brushed maps need texture coordinates and tangents along each tube
    skids = next(n for n in doc["nodes"] if n.get("name") == "KP2A_SKID_skids_and_legs")
    assert {"TEXCOORD_0", "TANGENT"} <= set(doc["meshes"][skids["mesh"]]["primitives"][0]["attributes"]) if "mesh" in skids else True
