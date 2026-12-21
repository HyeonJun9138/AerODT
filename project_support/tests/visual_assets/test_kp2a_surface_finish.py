"""KP-2A exterior finish (2026-11-25): the KP2A-SKID paint system on the KP-2A's own colours."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
KP2A = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian/kp2a"

# The colours the user chose to keep (linear base colour factors before the finish).
KEPT_COLOURS = {"MI_CarPaint_White": (.84, .86, .88), "MI_CarPaint_Blue": (.018, .057, .156),
                "MI_CarPaint_Silver": (.46, .50, .53)}


@pytest.fixture(scope="module")
def meta():
    return json.loads((KP2A / "asset.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def model(meta):
    from split_rotor_nodes import read_glb
    return read_glb(KP2A / meta["flight_visual"]["path"])


def test_paint_is_flaked_under_a_glossy_clear_coat_in_the_kept_colours(model):
    doc, _ = model
    materials = {m.get("name"): m for m in doc["materials"]}
    for name, colour in KEPT_COLOURS.items():
        mat = materials[name]
        assert np.allclose(mat["pbrMetallicRoughness"]["baseColorFactor"][:3], colour, atol=.006), name
        coat = mat["extensions"]["KHR_materials_clearcoat"]
        assert coat["clearcoatFactor"] == 1.0 and coat["clearcoatRoughnessFactor"] <= .05
        assert "KHR_texture_transform" in mat["normalTexture"]["extensions"]
        assert 0 < mat["pbrMetallicRoughness"]["roughnessFactor"] < .5
    assert "normalTexture" in materials["KP2A_satin_carbon_blade"]
    assert {"KHR_materials_clearcoat", "KHR_texture_transform"} <= set(doc["extensionsUsed"])


def test_occlusion_is_baked_into_the_paint(meta, model):
    from split_rotor_nodes import read_accessor
    doc, binary = model
    finish = meta["flight_visual"]["surface_finish"]
    assert finish["version"].startswith("kp2a_surface_finish") and "rivets" not in finish
    assert finish["occlusion"]["primitives"] > 10
    white = [i for i, m in enumerate(doc["materials"]) if m.get("name") == "MI_CarPaint_White"][0]
    shades = []
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            if p["material"] == white:
                assert "COLOR_0" in p["attributes"]
                shades.append(np.asarray(read_accessor(doc, binary, p["attributes"]["COLOR_0"]))[:, 0])
    shades = np.concatenate(shades)
    assert shades.min() >= .39 and shades.max() <= 1.0 and np.median(shades) > .6
