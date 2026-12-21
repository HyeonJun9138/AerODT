"""KP-2A front tilt nacelle (2026-11-24): cowl, boom-tip cradle and fork lugs checked through the whole tilt."""
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
FOLDER = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian/kp2a"


def test_cowl_turns_from_cruise_to_hover_without_touching_the_boom_tip_or_the_fork():
    from kp2a_tilt_nacelle import tilt_sweep
    rows = tilt_sweep(1.0)
    assert len(rows) == 91
    assert all(r["inside_boom_tip"] == 0 and r["inside_lugs"] == 0 for r in rows)
    assert min(r["clearance"] for r in rows) >= .004          # about 5 mm at the true size (10.0 m span)


def test_cowl_drum_turns_inside_itself_and_meets_the_spinner():
    from kp2a_tilt_nacelle import DRUM, SPINNER_R, SPINNER_U, THRUST_V, cowl_grid
    grid = cowl_grid()
    aft = grid.reshape(-1, 3)
    aft = aft[aft[:, 0] <= 0]
    assert np.max(np.linalg.norm(aft[:, :2], axis=1)) <= DRUM + 1e-6
    front = grid[-1]
    assert np.allclose(front[:, 0], SPINNER_U)
    radius = np.linalg.norm(front[:, 1:] - [THRUST_V, 0], axis=1)
    assert np.allclose(radius, SPINNER_R, atol=2e-3)          # round under the spinner's lip


def test_fork_lugs_sit_on_the_boom_and_clear_the_drum():
    from kp2a_tilt_joint import BOOM_AXIS_V, BOOM_SURFACE, CHEEK, lug_inner_w, lug_outline
    from kp2a_tilt_nacelle import NARROW
    assert lug_inner_w(-0.25, BOOM_AXIS_V) == pytest.approx(BOOM_SURFACE)       # seated on the boom at the root
    assert lug_inner_w(0.0, 0.0) == pytest.approx(CHEEK[0])                     # flat bearing face at the axis
    assert CHEEK[0] - NARROW >= .01                                             # drum to lug inner face
    outline = lug_outline()
    assert np.min(np.linalg.norm(outline, axis=1)) >= .059                      # the boss surrounds the bearing


def test_published_model_carries_the_cowl_on_the_hinge_and_records_the_nacelle():
    from split_rotor_nodes import read_glb
    doc, _ = read_glb(FOLDER / "flight_kp2a_refined_model.glb")
    names = {n.get("name"): i for i, n in enumerate(doc["nodes"])}
    materials = [m.get("name") for m in doc["materials"]]
    for side in ("L", "R"):
        hinge = doc["nodes"][names[f"KP2_front_{side}"]]
        assert names[f"KP2A_{side}_tilt_cowl"] in hinge["children"]
        cowl = doc["meshes"][doc["nodes"][names[f"KP2A_{side}_tilt_cowl"]]["mesh"]]["primitives"][0]
        cradle = doc["meshes"][doc["nodes"][names[f"KP2A_{side}_boom_tip_cradle"]]["mesh"]]["primitives"][0]
        assert materials[cowl["material"]] == "MI_CarPaint_Silver" and materials[cradle["material"]] == "MI_CarPaint_White"
    joint = json.loads((FOLDER / "asset.json").read_text(encoding="utf-8"))["flight_visual"]["rotors"]["tilt"]["joint"]
    assert joint["nacelle"]["version"].startswith("kp2a_tilt_nacelle")
    from kp2a_scale import METRES_PER_UNIT
    assert joint["nacelle"]["drum_gap_m"] == pytest.approx(.0105 * METRES_PER_UNIT, abs=1e-3)
