"""The KF-21 Boramae display model: the tool writes the library file byte for byte; the measured
planform gives the published wing area; the published size with the nose on +X and port on -Z;
the airframe painted from one atlas every one of its surfaces is laid on; triangles facing their
normals; FighterSim drawing it."""
import hashlib
import io
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
import build_mumt_air_models as tool  # noqa: E402
import kf21_airframe as airframe  # noqa: E402

LIBRARY = ROOT / "digital_twin/model_library/visual_assets"
FOLDER = LIBRARY / tool.CATEGORY / "kf21_like"
LENGTH, SPAN, HEIGHT_ON_GEAR, WING_AREA = 16.9, 11.2, 4.7, 46.5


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


def primitives(gltf):
    for mesh in gltf["meshes"]:
        for primitive in mesh["primitives"]:
            yield gltf["materials"][primitive["material"]], primitive


def picture(gltf, binary, texture):
    image = gltf["images"][gltf["textures"][texture]["source"]]
    view = gltf["bufferViews"][image["bufferView"]]
    data = binary[view["byteOffset"]:view["byteOffset"] + view["byteLength"]]
    return image["mimeType"], Image.open(io.BytesIO(data))


@pytest.fixture(scope="module")
def built():
    return tool.build_glb(tool.kf21_like())


def test_the_tool_writes_the_library_file_byte_for_byte(built):
    data, _ = built
    shipped = (FOLDER / "model.glb").read_bytes()
    assert data == shipped, "run build_mumt_air_models.py after changing it (--out, check, then register)"
    meta = json.loads((FOLDER / "asset.json").read_text(encoding="utf-8"))
    digest = hashlib.sha256(shipped).hexdigest()
    assert meta["model"] == {"path": "model.glb", "bytes": len(shipped), "sha256": digest}
    assert meta["validation"]["gltf_validator"] == "passed" and meta["validation"]["gltf_errors"] == 0
    assert meta["validation"]["browser"] == "passed" and meta["validation"]["browser_sha256"] == digest
    assert meta["rights"]["public_export"] is True
    thumbnail = (FOLDER / "thumbnail.jpg").read_bytes()
    assert meta["thumbnail"]["sha256"] == hashlib.sha256(thumbnail).hexdigest()
    web = json.loads((LIBRARY / "web_catalog.json").read_text(encoding="utf-8"))
    assert any(row["asset_id"] == "kf21_like" and row["sha256"] == digest for row in web["assets"])


def test_the_measured_planform_gives_back_the_published_wing_area():
    # The wing's straight leading and trailing edges carried to the centreline, as wing area is counted.
    tip = airframe.WING_TIP_Z
    root_chord = airframe.wing_te(0.0) - airframe.wing_le(0.0)
    tip_chord = airframe.wing_te(tip) - airframe.wing_le(tip)
    assert 2 * (root_chord + tip_chord) / 2 * tip == pytest.approx(WING_AREA, abs=0.4)
    assert math.degrees(math.atan(airframe.TAN_LE)) == pytest.approx(40.3, abs=0.2)
    # The stabilator's trailing edge is the tail.
    assert max(airframe.stab_te(z) for z in np.linspace(1.4, 4.1, 28)) == pytest.approx(LENGTH, abs=0.005)


def test_published_size_with_the_nose_on_plus_x_and_port_on_minus_z(built):
    data, figures = built
    assert figures["extent"]["x"] == pytest.approx(LENGTH, abs=0.005)
    assert figures["extent"]["z"] == pytest.approx(SPAN, abs=0.005)
    # Flying with the gear up: the 4.7 m stands on about a metre of it.
    assert 3.3 < figures["extent"]["y"] < HEIGHT_ON_GEAR - 0.9
    gltf, binary = document(data)
    centres = {}
    for material, primitive in primitives(gltf):
        points = read(gltf, binary, primitive["attributes"]["POSITION"], 3)
        centres.setdefault(material["name"], []).append(points.mean(axis=0))
    # Red on the port wingtip, green on the starboard: the map turns +Z to the south at heading 0.
    assert all(p[2] < -5.0 for p in centres["light_red"])
    assert all(p[2] > 5.0 for p in centres["light_green"])
    # The canopy and the IRST are far forward of the middle.
    assert np.mean([p[0] for p in centres["canopy_glass"]]) > 0.25 * LENGTH
    assert np.mean([p[0] for p in centres["irst_glass"]]) > 0.35 * LENGTH


def test_the_airframe_is_painted_from_one_atlas(built):
    gltf, binary = document(built[0])
    material = next(m for m in gltf["materials"] if m["name"] == "airframe")
    pbr = material["pbrMetallicRoughness"]
    kind, colour = picture(gltf, binary, pbr["baseColorTexture"]["index"])
    assert kind == "image/jpeg" and colour.size == (2048, 2048)
    kind, metal_rough = picture(gltf, binary, pbr["metallicRoughnessTexture"]["index"])
    assert kind == "image/png" and metal_rough.size == (2048, 2048)
    assert pbr["baseColorFactor"] == [1.0, 1.0, 1.0, 1.0]
    pixels = np.asarray(colour.convert("RGB"), float)
    # Greys: no channel far from the others, and enough variation to be paint, not a flat colour.
    assert np.abs(pixels - pixels.mean(axis=2, keepdims=True)).mean() < 8
    assert pixels.std() > 8
    painted = 0
    for used, primitive in primitives(gltf):
        if used["name"] != "airframe":
            continue
        painted += 1
        uv = read(gltf, binary, primitive["attributes"]["TEXCOORD_0"], 2)
        assert uv.min() >= 0 and uv.max() <= 1
    assert painted >= 8


def test_every_triangle_faces_the_way_its_normals_point(built):
    data, figures = built
    assert figures["faces_against_normals"] == 0
    gltf, binary = document(data)
    for material, primitive in primitives(gltf):
        P = read(gltf, binary, primitive["attributes"]["POSITION"], 3).astype(float)
        N = read(gltf, binary, primitive["attributes"]["NORMAL"], 3).astype(float)
        I = read(gltf, binary, primitive["indices"], 1).reshape(-1, 3)
        face = np.cross(P[I[:, 1]] - P[I[:, 0]], P[I[:, 2]] - P[I[:, 0]])
        assert (np.sum(face * N[I].sum(axis=1), axis=1) >= 0).all(), material["name"]


def test_fightersim_draws_this_model():
    layer = (ROOT / "digital_twin/visualization/web/mumt_air_layer.js").read_text(encoding="utf-8")
    assert "${BASE}kf21_like/model.glb" in layer
