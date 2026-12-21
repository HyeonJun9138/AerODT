"""The Starlink V2 Mini display model: built here, the published size, and drawn for Starlinks."""
import hashlib
import json
import struct
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
import build_starlink_v2_mini as tool  # noqa: E402

LIBRARY = ROOT / "digital_twin/model_library/visual_assets"
ASSET = LIBRARY / "spacecraft/satellites/starlink_v2_mini"


def document(data):
    length = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    return gltf, data[20 + length + 8:]


def read(gltf, binary, index, width):
    accessor = gltf["accessors"][index]
    view = gltf["bufferViews"][accessor["bufferView"]]
    kind = {5126: np.float32, 5123: np.uint16, 5125: np.uint32}[accessor["componentType"]]
    values = np.frombuffer(binary, kind, accessor["count"] * width, view["byteOffset"])
    return values.reshape(-1, width) if width > 1 else values


def node_matrix(node):
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    rotation = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                         [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                         [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    return rotation, np.array(node.get("translation", [0, 0, 0]))


def placed_points(gltf, binary):
    """Every vertex where the scene puts it, with the material it is drawn in."""
    for node in gltf["nodes"]:
        if "mesh" not in node:
            continue
        rotation, translation = node_matrix(node)
        for primitive in gltf["meshes"][node["mesh"]]["primitives"]:
            points = read(gltf, binary, primitive["attributes"]["POSITION"], 3) @ rotation.T + translation
            normals = read(gltf, binary, primitive["attributes"]["NORMAL"], 3) @ rotation.T
            yield gltf["materials"][primitive["material"]]["name"], points, normals


def test_the_tool_writes_the_library_file_byte_for_byte():
    data, figures = tool.build()
    shipped = (ASSET / "model.glb").read_bytes()
    assert data == shipped, "run build_starlink_v2_mini.py after changing it, and record the new file in asset.json"
    meta = json.loads((ASSET / "asset.json").read_text(encoding="utf-8"))
    assert meta["model"] == {"path": "model.glb", "bytes": len(shipped), "sha256": hashlib.sha256(shipped).hexdigest()}
    assert meta["validation"]["browser_sha256"] == meta["model"]["sha256"]
    thumbnail = (ASSET / "thumbnail.jpg").read_bytes()
    assert meta["thumbnail"]["sha256"] == hashlib.sha256(thumbnail).hexdigest()
    assert figures["span_m"] == 30.0


def test_it_has_the_published_size_in_metres_and_the_library_axes():
    gltf, binary = document((ASSET / "model.glb").read_bytes())
    everything = np.concatenate([points for _material, points, _normals in placed_points(gltf, binary)])
    size = everything.max(0) - everything.min(0)
    assert abs(size[2] - tool.SPAN) < .05, "the two wings span about 30 m across the track (+Z)"
    chassis = np.concatenate([p for m, p, _ in placed_points(gltf, binary) if m == "mirror_film"])
    assert abs((chassis.max(0) - chassis.min(0))[0] - tool.BUS_LENGTH) < .01, "the 4.1 m chassis lies along the track (+X)"
    area = 2 * tool.WING_LENGTH * tool.WING_WIDTH + tool.BUS_LENGTH * tool.BUS_WIDTH
    assert abs(area - tool.TOTAL_AREA_M2) / tool.TOTAL_AREA_M2 < .02, "116 m2 of surface, as published"
    names = {node["name"] for node in gltf["nodes"]}
    assert {"chassis", "solar_wing_starboard", "solar_wing_port"} <= names, "each wing can be turned on its own node"
    meta = json.loads((ASSET / "asset.json").read_text(encoding="utf-8"))
    assert abs(meta["display"]["browser_measured_extent"] - size.max()) < .01


def test_the_antennas_look_at_the_earth_and_both_wings_at_the_same_sun():
    gltf, binary = document((ASSET / "model.glb").read_bytes())
    faces = [normals for material, _points, normals in placed_points(gltf, binary) if material == "phased_array"]
    assert faces and all(np.allclose(n, (0, -1, 0), atol=1e-6) for n in faces), "user antennas face down (-Y)"
    cells = [normals[0] for material, _points, normals in placed_points(gltf, binary) if material == "solar_cells"]
    assert len(cells) == 2 and np.allclose(cells[0], cells[1], atol=1e-6), "the port wing is not upside down"
    assert cells[0][1] > .8, "the cells face the sky side in the stored pose"
    # Cesium bounds a model by carrying each mesh's min and max corners through its node; a
    # node turned half round swaps them and drops that wing from the bounding sphere.
    wings = [node for node in gltf["nodes"] if node["name"].startswith("solar_wing_")]
    assert len(wings) == 2 and wings[0]["rotation"] == wings[1]["rotation"], "one Sun-tracking turn for both"
    assert abs(wings[0]["rotation"][3]) > .9, "a small turn, never a half turn"


def test_it_is_published_and_drawn_for_every_starlink():
    from digital_twin.model_library.visual_catalog import read_visual_catalog
    from digital_twin.model_library.visual_matching import SatelliteModelMatcher

    catalog = read_visual_catalog(LIBRARY)
    entry = next(asset for asset in catalog["assets"] if asset["asset_id"] == "starlink_v2_mini")
    assert entry["kind"] == "satellite" and entry["uri"].endswith("/starlink_v2_mini/model.glb")
    assert abs(entry["size_m"] - 30) < .01, "drawn as built: the file is already in metres"
    web = json.loads((LIBRARY / "web_catalog.json").read_text(encoding="utf-8"))
    assert "starlink_v2_mini" in {asset["asset_id"] for asset in web["assets"]}
    assert "starlink_v2_mini" not in web["excluded"]
    matcher = SatelliteModelMatcher(available={asset["asset_id"] for asset in catalog["assets"]})
    for name in ("STARLINK-1008", "STARLINK-32519", "STARLINK-11429 [DTC]"):
        match = matcher.resolve(name, regime="LEO")
        assert (match.asset_id, match.quality) == ("starlink_v2_mini", "representative"), name
