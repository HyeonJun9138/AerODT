"""Ground-only road barriers. The runtime and these contract tests need no OSM reader or network."""

import hashlib
import json
import math
import struct
import sys
from collections import Counter
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/ground_tiles"))
import road_barriers as barriers  # noqa: E402

ASSETS = ROOT / "models/visual_assets/environment/road_barriers"


def test_selects_only_supported_ground_barriers():
    classify = barriers.barrier_kind
    assert classify({"barrier": "guard_rail"}) == "guard_rail"
    assert classify({"barrier": "railing"}) == "railing"
    assert classify({"barrier": "fence", "fence_type": "railing"}) == "railing"
    assert classify({"barrier": "fence", "fence_type": "chain_link"}) == "mesh"
    assert classify({"barrier": "fence", "material": "steel"}) == "fence"
    for exclusion in [
        {"layer": "2"},
        {"layer": "-1"},
        {"level": "1"},
        {"bridge": "yes"},
        {"covered": "yes"},
        {"indoor": "yes"},
        {"location": "underground"},
        {"tunnel": "yes"},
        {"material": "wood"},
        {"barrier": "wall"},
        {"fence_type": "barbed_wire"},
        {"access": "private"},
    ]:
        assert classify({"barrier": "fence", **exclusion}) is None


def test_road_angles_have_the_correct_east_up_south_axes():
    for yaw, pitch in [(0, 0), (math.pi / 2, 0.11), (math.pi, -0.08), (-1.9, -0.06)]:
        x, y, z, w = barriers.angles(yaw, pitch)
        assert math.hypot(x, y, z, w) == pytest.approx(1)
        axis = (1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w))
        assert axis == pytest.approx(
            (math.cos(yaw) * math.cos(pitch), math.sin(pitch), -math.sin(yaw) * math.cos(pitch))
        )


def test_alignment_and_exclusions_trim_a_mapped_line(monkeypatch):
    """Synthetic local metres. One way crosses a pond and two different bridge footprints."""

    class Local:
        @staticmethod
        def local(x, y):
            return x, y

    roads = [(0, 0, 320, 0, 3, False), (285, -20, 285, 20, 4, True)]
    monkeypatch.setattr(barriers, "pavement", lambda data, sites: (Local(), roads))
    features = [
        ("way", 1, {"barrier": "guard_rail"}, [(0, 5), (315, 5)]),
        ("way", 2, {"barrier": "fence"}, [(190, 1), (260, 1)]),  # on the carriageway
        ("way", 3, {"barrier": "fence"}, [(190, 20), (260, 20)]),  # unrelated fence
        ("way", 4, {"barrier": "fence"}, [(194, 4), (194, 9)]),  # crossing
        ("area", 5, {"natural": "water"}, [[(205, 4), (225, 4), (225, 9), (205, 9), (205, 4)]]),
        ("way", 6, {"bridge": "yes"}, [(252, -5), (252, 10)]),
    ]
    rows = barriers.select(features, {"vp001": (0, 0)})["vp001"]
    assert {way for way, *_ in rows} == {1}
    assert any(170 < p[0] < 190 for _, _, p, *_ in rows)
    assert any(p[0] > 296 for _, _, p, *_ in rows)
    for _, _, p, q, _ in rows:
        assert p[0] > barriers.CLEARANCE
        assert q[0] < 203 or p[0] > 227
        assert q[0] < 249 or p[0] > 255
        assert q[0] <= 276 or p[0] >= 294


def glb(data, kit, shared):
    magic, version, size, length, kind = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, size, kind) == (b"glTF", 2, len(data), b"JSON")
    doc = json.loads(data[20 : 20 + length])
    binary = data[28 + length :]
    assert doc["buffers"] == [{"byteLength": len(binary)}, {"uri": "../" + shared.name, "byteLength": len(kit)}]
    assert doc["extensionsRequired"] == ["EXT_mesh_gpu_instancing"]
    for view in doc["bufferViews"]:
        assert view["byteOffset"] % 4 == 0
        assert view["byteOffset"] + view["byteLength"] <= doc["buffers"][view["buffer"]]["byteLength"]

    def instances(index, fmt):
        accessor = doc["accessors"][index]
        view = doc["bufferViews"][accessor["bufferView"]]
        assert view["buffer"] == 0 and accessor["componentType"] == 5126
        at = view["byteOffset"]
        rows = list(struct.iter_unpack(fmt, binary[at : at + view["byteLength"]]))
        assert len(rows) == accessor["count"]
        return rows

    counts = Counter()
    triangles = 0
    for node in doc["nodes"]:
        name = node["name"]
        (primitive,) = doc["meshes"][node["mesh"]]["primitives"]
        index = doc["accessors"][primitive["indices"]]
        assert index["componentType"] == 5123 and index["count"] % 3 == 0
        start = doc["bufferViews"][index["bufferView"]]["byteOffset"]
        indices = struct.unpack_from(f'<{index["count"]}H', kit, start)
        vertex = doc["accessors"][primitive["attributes"]["POSITION"]]
        assert max(indices) < vertex["count"]
        inst = node["extensions"]["EXT_mesh_gpu_instancing"]["attributes"]
        position = instances(inst["TRANSLATION"], "<3f")
        rotation = instances(inst["ROTATION"], "<4f")
        scale = instances(inst["SCALE"], "<3f")
        assert len(position) == len(rotation) == len(scale) > 0
        for (x, up, south), q, s in zip(position, rotation, scale):
            assert barriers.CLEARANCE < math.hypot(x, south) < barriers.RADIUS + 5
            assert math.isfinite(up) and all(v > 0 for v in s)
            assert math.hypot(*q) == pytest.approx(1, abs=2e-6)
            if name.endswith(":post"):
                assert q[0] == q[2] == 0, "posts stay upright on slopes"
            else:
                assert abs(2 * (q[0] * q[1] + q[2] * q[3])) < 0.125
        counts[name] += len(position)
        triangles += index["count"] // 3 * len(position)
    return counts, triangles, binary


def test_site_tiles_are_complete_anchored_and_share_the_instanced_section_kit():
    doc = json.loads((ASSETS / "index.json").read_bytes())
    provenance = json.loads((ASSETS.parent / "street_lights/pavement_sources.json").read_bytes())
    for field in ["input_sha256", "attribution", "license"]:
        assert doc["source"][field] == provenance[field]
    assert doc["source"]["pavement_sha256"] == provenance["capital"]["sha256"]
    (shared,) = ASSETS.glob("sections_*.bin")
    kit = shared.read_bytes()
    assert shared.name == "sections_" + hashlib.sha256(kit).hexdigest()[:12] + ".bin"
    assert sum(p.stat().st_size for p in ASSETS.rglob("*") if p.is_file()) < 1024 * 1024
    all_rows = Counter()
    for key, record in doc["places"].items():
        folder = ASSETS / key
        payload = (folder / "tileset.json").read_bytes()
        root = json.loads(payload)["root"]
        assert root["refine"] == "REPLACE"
        # Tiles use the ENU transform at the site, including any sites far from the ground camera.
        lon, lat = map(math.radians, record["center"])
        m = root["transform"]
        assert len(m) == 16 and m[15] == 1
        assert m[:3] == pytest.approx([-math.sin(lon), math.cos(lon), 0.0])
        assert m[8:11] == pytest.approx([math.cos(lon) * math.cos(lat), math.sin(lon) * math.cos(lat), math.sin(lat)])
        assert 6.35e6 < math.hypot(*m[12:15]) < 6.38e6
        counts = Counter()
        digest = hashlib.sha256()
        for tile in root["children"]:
            assert 350 < tile["viewerRequestVolume"]["sphere"][3] < 520
            (near,) = tile["children"]
            assert tile["geometricError"] > near["geometricError"] == 0
            versions = []
            for level in (tile, near):
                data = (folder / level["content"]["uri"]).read_bytes()
                digest.update(data)
                versions.append(glb(data, kit, shared))
            coarse, detail = versions
            assert coarse[0] == detail[0] and coarse[2] == detail[2], "both levels preserve all transforms"
            assert coarse[1] < detail[1]
            counts.update({name: n for name, n in detail[0].items() if not name.endswith(":post")})
        assert dict(counts) == record["bays"]
        all_rows.update(counts)
        digest.update(payload)
        assert digest.hexdigest()[:12] == record["version"]
    assert set(all_rows) == {"mesh", "fence", "railing", "guard_rail"}
    assert 1133136522 in doc["places"]["vp005"]["ways"]
    assert 1059574337 in doc["places"]["vp013"]["ways"]
