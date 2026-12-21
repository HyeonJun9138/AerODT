"""KP-2A exterior trim (2026-11-25): marks, faired hinges, flush handles and aircraft fittings."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
KP2A = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian/kp2a"


@pytest.fixture(scope="module")
def refined():
    from split_rotor_nodes import read_glb
    return read_glb(KP2A / "flight_kp2a_refined_model.glb")


def _world_points(doc, binary, name):
    """Every vertex of the named node in world coordinates (indexed or not)."""
    from build_kp2a_refined_visual import world_matrices
    from split_rotor_nodes import read_accessor
    worlds = world_matrices(doc)
    index = [i for i, n in enumerate(doc["nodes"]) if n.get("name") == name][0]
    points = np.concatenate([np.asarray(read_accessor(doc, binary, p["attributes"]["POSITION"]), float)
                             for p in doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]])
    return (np.c_[points, np.ones(len(points))] @ worlds[index].T)[:, :3]


def test_wing_top_rows_keep_the_user_layout(refined):
    """The two wing-top rows across the centre section (the user's layout) are unchanged."""
    doc, binary = refined
    for name in ("KP2A_Top_KADA_restored", "KP2A_Top_VIBUM_restored"):
        p = _world_points(doc, binary, name)
        assert p[:, 2].min() < -.75 and p[:, 2].max() > .75 and (p[:, 1] > 1.45).all()


def test_hinges_are_painted_fairings_and_the_handle_is_flush(refined):
    doc, binary = refined
    materials = [m.get("name") for m in doc["materials"]]
    nodes = {n.get("name"): n for n in doc["nodes"]}
    for side in ("left", "right"):
        for part in ("hinge_fixed", "hinge_moving"):
            mesh = doc["meshes"][nodes[f"KP2A_{part}_{side}"]["mesh"]]
            assert materials[mesh["primitives"][0]["material"]] == "KP2A_pearl_paint"
        for part, material in (("handle", "KP2A_recess_shadow"), ("handle_lever", "KP2A_pearl_paint"),
                               ("handle_pocket", "KP2A_recess_shadow"), ("door_lock", "KP2A_brushed_steel"),
                               ("exit_placard", "KP2A_stencils")):
            mesh = doc["meshes"][nodes[f"KP2A_{part}_{side}"]["mesh"]]
            assert materials[mesh["primitives"][0]["material"]] == material
        # a small fairing: about 9 cm by 16 cm displayed, standing at most ~3 cm off the curved jamb
        p = _world_points(doc, binary, f"KP2A_hinge_fixed_{side}")
        assert np.ptp(p[:, 0]) < .03 and np.ptp(p[:, 1]) < .26 and np.ptp(p[:, 2]) < .03


def test_fittings_of_a_certified_aircraft(refined):
    doc, binary = refined
    names = {n.get("name") for n in doc["nodes"]}
    for name in ("KP2A_anticollision_beacons", "KP2A_antennas", "KP2A_antenna_and_beacon_bases",
                 "KP2A_pitot_and_static_ports", "KP2A_static_ports_and_charge_door", "KP2A_no_step_port",
                 "KP2A_no_step_starboard"):
        assert name in names
    beacons = _world_points(doc, binary, "KP2A_anticollision_beacons")
    assert beacons[:, 1].max() > 1.70 and beacons[:, 1].min() < .55        # one on top, one under the belly
    meta = json.loads((KP2A / "asset.json").read_text(encoding="utf-8"))
    trim = meta["flight_visual"]["exterior_trim"]
    assert trim["version"].startswith("kp2a_exterior_trim") and len(trim["marks"]) == 2
