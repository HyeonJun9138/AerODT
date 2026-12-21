"""Where the map draws a jet's flame and a propeller's blur is measured from the model itself and recorded in
asset.json (project_support/tools/visual_assets/propulsion_record.py): no number typed into the map's code
can drift from a model, and a rebuild of a model keeps its record."""
import json
import struct
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
import propulsion_record as tool  # noqa: E402

MILITARY = ROOT / "digital_twin/model_library/visual_assets/aircraft/military"


def glb(nodes, meshes, accessors):
    """A GLB with only a JSON chunk's worth of structure: enough for the measuring code."""
    body = json.dumps({"asset": {"version": "2.0"}, "nodes": nodes, "meshes": meshes, "accessors": accessors}).encode()
    body += b" " * (-len(body) % 4)
    return struct.pack("<III", 0x46546C67, 2, 20 + len(body)) + struct.pack("<II", len(body), 0x4E4F534A) + body


def box(lo, hi):
    return {"min": lo, "max": hi}


def meshes_for(count):
    return [{"primitives": [{"attributes": {"POSITION": i}}]} for i in range(count)]


@pytest.mark.parametrize("asset_id", sorted(tool.ASSETS))
def test_each_assets_record_is_what_its_model_measures(asset_id):
    folder = MILITARY / asset_id
    meta = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    want = tool.for_asset(asset_id, (folder / "model.glb").read_bytes())
    assert want is not None
    assert meta["propulsion_effects"] == want, "run propulsion_record.py apply (or rebuild the model)"


def test_the_assets_that_have_nothing_to_draw_have_no_record():
    for asset_id in ("lowus_like", "rq4_global_hawk"):
        meta = json.loads((MILITARY / asset_id / "asset.json").read_text(encoding="utf-8"))
        assert "propulsion_effects" not in meta
        assert tool.for_asset(asset_id, (MILITARY / asset_id / "model.glb").read_bytes()) is None


def test_a_nozzle_is_measured_at_its_aft_end_centre_and_lip():
    raw = glb([{"name": "nozzle_right", "mesh": 0}, {"name": "nozzle_left", "mesh": 1}, {"name": "fuselage", "mesh": 2}],
              meshes_for(3),
              [box([-6.85, -1.32, 0.137], [-5.5, -0.354, 1.103]), box([-6.85, -1.32, -1.103], [-5.5, -0.354, -0.137]),
               box([-8, -1, -1], [8, 1, 1])])
    record = tool.propulsion_effects(raw, flames_kind="afterburner")
    flames = record["flames"]
    assert [f["node"] for f in flames] == ["nozzle_left", "nozzle_right"]
    right = flames[1]
    assert right["exit"] == [-6.85, -0.837, 0.62]
    assert right["direction"] == [-1.0, 0.0, 0.0] and right["kind"] == "afterburner"
    assert right["radius_m"] == pytest.approx(0.9 * 0.483, abs=1e-3), "90% of the outer radius is the exit lip"
    assert "discs" not in record


def test_a_propeller_is_measured_where_its_blades_are_with_the_shaft_its_node_names():
    raw = glb([{"name": "propeller", "mesh": 0, "translation": [-0.73, 0.017, 0.0],
                "extras": {"aerodt_moving_part": {"axis": [-1.0, 0.0, 0.0]}}}],
              meshes_for(1), [box([-0.012, -0.162, -0.068], [0.008, 0.162, 0.068])])
    disc = tool.propulsion_effects(raw, discs_of=("propeller",))["discs"][0]
    assert disc == {"node": "propeller", "center": [-0.732, 0.017, 0.0], "axis": [-1.0, 0.0, 0.0], "radius_m": 0.162}


def test_a_turned_or_scaled_node_is_refused_and_so_is_a_node_without_a_mesh():
    for extra in ({"rotation": [0.0, 0.7071, 0.0, 0.7071]}, {"scale": [2, 2, 2]}):
        raw = glb([{"name": "nozzle_left", "mesh": 0, **extra}], meshes_for(1), [box([-1, -1, -1], [1, 1, 1])])
        with pytest.raises(ValueError, match="turned or scaled"):
            tool.propulsion_effects(raw, flames_kind="afterburner")
    raw = glb([{"name": "nozzle_left"}], meshes_for(1), [box([-1, -1, -1], [1, 1, 1])])
    with pytest.raises(ValueError, match="no mesh"):
        tool.propulsion_effects(raw, flames_kind="afterburner")


def test_a_model_with_no_nozzle_and_no_propeller_gets_no_record():
    raw = glb([{"name": "fuselage", "mesh": 0}], meshes_for(1), [box([-1, -1, -1], [1, 1, 1])])
    assert tool.propulsion_effects(raw, flames_kind="afterburner") is None
    assert tool.propulsion_effects(raw) is None


def test_the_build_tools_write_the_record_so_a_rebuild_keeps_it():
    air = (ROOT / "project_support/tools/visual_assets/build_mumt_air_models.py").read_text(encoding="utf-8")
    uav = (ROOT / "project_support/tools/visual_assets/build_mumt_uav_models.py").read_text(encoding="utf-8")
    for source in (air, uav):
        assert "from propulsion_record import for_asset" in source
        assert "meta['propulsion_effects'] = effects" in source
        assert "effects = for_asset(asset_id, raw)" in source
