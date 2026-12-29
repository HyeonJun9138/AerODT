"""Check the installed trim in model space, including the OpenVSP root transform."""
import json
from pathlib import Path
import sys

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
from bake_cockpit_footwell import NAME, bake  # noqa: E402
from glb_scene import accessor, world_matrices  # noqa: E402
from split_rotor_nodes import read_glb  # noqa: E402

FLEET = ROOT / "models/visual_assets/aircraft/civilian"
IDS = ["kp2a", "kp2a_skid", "amvlab_evtol", "joby_s4", "projectairsim_airtaxi", "volocity",
       "nasa_lift_cruise", "nasa_multi_tiltrotor", "nasa_qsmr", "nasa_quadrotor_collflap",
       "nasa_quadrotor_rpm", "nasa_side_by_side", "nasa_tiltduct_cross", "nasa_tiltduct_direct",
       "nasa_tiltwing"]


@pytest.mark.parametrize("asset_id", IDS)
def test_one_rigid_footwell_in_the_published_cockpit(asset_id):
    folder = FLEET / asset_id
    meta = json.loads((folder / "asset.json").read_bytes())
    flight = meta.get("flight_visual", meta["model"])
    doc, blob = read_glb(folder / flight["path"])
    profile = meta["cockpit"]
    index, = [i for i, n in enumerate(doc["nodes"]) if n.get("name") == NAME]
    matrix = world_matrices(doc)[index]
    primitive, = doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]
    points = accessor(doc, blob, primitive["attributes"]["POSITION"])
    points = points @ matrix[:3, :3].T + matrix[:3, 3]
    if asset_id.startswith("nasa_"):
        origin = next(s["center"] for s in profile["screens"] if s["id"] == "nav")
        local = points - origin
        assert local[:, 1].max() < -.08 and local[:, 1].min() < -.79
        assert abs(local[:, 2].max() + local[:, 2].min()) < 1e-5
        assert local[:, 0].min() < -.8 < 0 < local[:, 0].max()
    else:
        # the VoloCity's floor is drawn in its own metres, whatever panel stands in it
        fit = {} if asset_id == "volocity" else profile.get("cockpit_module", {}).get("transplant", {})
        local = (points - fit.get("translation", 0)) / fit.get("scale", 1)
        expected_front = 1.032 if asset_id == "volocity" else 2.326 if fit else 2.323
        assert local[:, 0].max() == pytest.approx(expected_front, abs=1e-5)
        assert .49 < local[:, 1].min() < .55
    assert not bake(doc, blob, asset_id, profile)
    assert sum(m.get("name") == NAME for m in doc["materials"]) == 1
