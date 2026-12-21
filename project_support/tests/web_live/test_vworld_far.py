"""The far stand-in of a V-World mesh tile: what it keeps of the buildings, and how the relay offers it."""
import gzip
import json
import math
import struct

import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

from communication.external import vworld_far
from communication.external.vworld import FAR_GEOMETRIC_ERROR, VWorldClient, _tile_record_key, relay_documents
from communication.external.vworld_far import FarTileError, WALL_SIDES, far_b3dm, far_buildings
from communication.external.vworld_texture_worker import TextureConversionError, TextureWorkerPool
from data.ingestion.vworld_tiles import VWorldTileRecords
from project_support.tests.web_live.test_vworld import app_with

EAST, NORTH, WEST, SOUTH = 0, WALL_SIDES // 4, WALL_SIDES // 2, 3 * WALL_SIDES // 4
# One texel a face: the roof, then the walls facing east, north, west and south.
PAINT = np.array([[[200, 60, 40], [250, 250, 250], [120, 120, 120], [40, 40, 40], [90, 90, 90]]], dtype=np.uint8)
TEXEL = {"roof": 0, EAST: 1, NORTH: 2, WEST: 3, SOUTH: 4}


def seoul():
    lon, lat, a, e2 = math.radians(126.98), math.radians(37.55), 6378137.0, 6.69437999014e-3
    n = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
    return [n * math.cos(lat) * math.cos(lon), n * math.cos(lat) * math.sin(lon), n * (1 - e2) * math.sin(lat)]


def box(x0, y0, x1, y1, z0, z1, record=0):
    """A building as the provider models one: a roof and four walls facing out, each face with its own paint."""
    faces = {"roof": [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)],
             EAST: [(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)],
             NORTH: [(x1, y1, z0), (x0, y1, z0), (x0, y1, z1), (x1, y1, z1)],
             WEST: [(x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1)],
             SOUTH: [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)]}
    positions, uvs, triangles = [], [], []
    for face, corners in faces.items():
        start = len(positions)
        positions += corners
        uvs += [((TEXEL[face] + 0.5) / PAINT.shape[1], 0.5)] * 4
        triangles += [(start, start + 1, start + 2), (start, start + 2, start + 3)]
    return np.array(positions, float), np.array(uvs, float), np.array(triangles), np.full(len(positions), record, float)


def tile(*boxes, painted=True, rtc=None):
    """A b3dm laid out as the provider's: world axes under a node that undoes the engine's turn, RTC centre, batch ids."""
    center = seoul()
    east, north, up = vworld_far._frame(center)
    positions, uvs, triangles, records, offset = [], [], [], [], 0
    for position, uv, triangle, record in boxes:
        positions.append(position[:, :1] * east + position[:, 1:2] * north + position[:, 2:] * up)
        uvs.append(uv)
        triangles.append(triangle + offset)
        records.append(record)
        offset += len(position)
    parts = [np.concatenate(triangles).astype("<u4").tobytes(), np.concatenate(positions).astype("<f4").tobytes(),
             np.concatenate(uvs).astype("<f4").tobytes(), np.concatenate(records).astype("<f4").tobytes(), b"atlas   "]
    views, binary = [], b""
    for part in parts:
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(part)})
        binary += part + b"\0" * (-len(part) % 4)
    doc = {"asset": {"version": "2.0"}, "extensionsUsed": ["CESIUM_RTC"], "extensions": {"CESIUM_RTC": {"center": rtc or center}},
           "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "matrix": vworld_far._Z_UP_TO_Y_UP_COLUMNS}],
           "meshes": [{"primitives": [{"attributes": {"POSITION": 1, "TEXCOORD_0": 2, "_BATCHID": 3}, "indices": 0, "material": 0}]}],
           "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}} if painted else {}],
           "textures": [{"source": 0}], "images": [{"bufferView": 4}],
           "buffers": [{"byteLength": len(binary)}], "bufferViews": views,
           "accessors": [{"bufferView": 0, "componentType": 5125, "count": offset // 4 * 6, "type": "SCALAR"},
                         {"bufferView": 1, "componentType": 5126, "count": offset, "type": "VEC3"},
                         {"bufferView": 2, "componentType": 5126, "count": offset, "type": "VEC2"},
                         {"bufferView": 3, "componentType": 5126, "count": offset, "type": "SCALAR"}]}
    encoded = json.dumps(doc).encode()
    encoded += b" " * (-len(encoded) % 4)
    glb = (struct.pack("<5I", 0x46546C67, 2, 28 + len(encoded) + len(binary), len(encoded), 0x4E4F534A)
           + encoded + struct.pack("<2I", len(binary), 0x004E4942) + binary)
    feature = b'{"BATCH_LENGTH":4}  '
    return struct.pack("<4s6I", b"b3dm", 1, 28 + len(feature) + len(glb), len(feature), 0, 0, 0) + feature + glb


def paint(_):
    return PAINT


def area(corners):
    return 0.5 * abs(float(np.sum(corners[:, 0] * np.roll(corners[:, 1], -1) - np.roll(corners[:, 0], -1) * corners[:, 1])))


def read(content):
    doc, binary = vworld_far._parse_b3dm(content)
    return doc, binary


# ------------------------------------------------------------------ what a stand-in keeps
def test_an_estate_filed_as_one_record_is_a_prism_a_tower_not_one_slab_round_them_all():
    buildings, _ = far_buildings(tile(box(0, 0, 20, 12, 0, 40), box(50, 0, 70, 12, 0, 40)), decoder=paint)
    assert len(buildings) == 2
    for corners, base, top, _, _ in buildings:
        assert len(corners) == 4 and 200 <= area(corners) <= 300, "its own plan, not wider than the roof"
        assert abs(base) < 0.5 and abs(top - 40) < 0.5
    spans = sorted((float(c[:, 0].min()), float(c[:, 0].max())) for c, *_ in buildings)
    assert spans[0][1] < 25 and spans[1][0] > 45, "the gap between them stays open"


def test_a_tower_and_the_hall_it_stands_on_are_two_bodies_each_with_its_own_height():
    buildings, _ = far_buildings(tile(box(0, 0, 40, 40, 0, 10), box(14, 14, 26, 26, 10, 60)), decoder=paint)
    heights = sorted((round(base), round(top), round(area(corners))) for corners, base, top, _, _ in buildings)
    assert len(heights) == 2
    assert heights[0][:2] == (0, 10) and 1400 <= heights[0][2] <= 1700
    assert heights[1][:2] == (10, 60) and 100 <= heights[1][2] <= 200, "the tower starts on the hall's roof"


def test_low_houses_and_long_spans_are_left_to_the_photograph_on_the_ground():
    house, viaduct, block = box(0, 0, 10, 10, 0, 6), box(0, 40, 300, 48, 0, 12, record=1), box(100, 100, 120, 120, 0, 15, record=2)
    buildings, _ = far_buildings(tile(house, viaduct, block), decoder=paint)
    assert len(buildings) == 1 and abs(buildings[0][2] - 15) < 0.5
    assert far_buildings(tile(house), decoder=paint)[0] == []


def test_a_plan_with_a_yard_is_cut_instead_of_filled():
    wing, other = box(0, 0, 40, 12, 0, 30), box(0, 12, 12, 40, 0, 30)
    buildings, _ = far_buildings(tile(wing, other), decoder=paint)
    covered = sum(area(corners) for corners, *_ in buildings)
    assert len(buildings) >= 2
    assert 816 * 0.8 <= covered <= 1208 * 0.85, "nearer the L's own 816 m2 than the 1,208 m2 of its convex outline"


def test_roofs_keep_their_own_colour_and_walls_the_colour_of_the_side_they_face():
    buildings, _ = far_buildings(tile(box(0, 0, 20, 20, 0, 30)), decoder=paint)
    (_, _, _, roof, wall), = buildings
    assert wall.shape == (WALL_SIDES, 3)
    assert np.allclose(roof, PAINT[0, 0], atol=1)
    for side in (EAST, NORTH, WEST, SOUTH):
        assert np.allclose(wall[side], PAINT[0, TEXEL[side]], atol=1), "the lit side stays light and the shaded side dark"
    diagonal = wall[1]
    assert np.allclose(diagonal, PAINT[0, 1:].mean(axis=0), atol=1), "a side no wall faces takes the building's average"
    # No paint at all: a neutral grey, and the shape is still there.
    (_, _, top, roof, wall), = far_buildings(tile(box(0, 0, 20, 20, 0, 30), painted=False), decoder=paint)[0]
    assert abs(top - 30) < 0.5 and np.allclose(roof, 150) and np.allclose(wall, 150)


def test_an_atlas_that_cannot_be_read_costs_the_colour_not_the_shape():
    def broken(_):
        raise ValueError("not an atlas")
    (_, _, top, roof, _), = far_buildings(tile(box(0, 0, 20, 20, 0, 30)), decoder=broken)[0]
    assert abs(top - 30) < 0.5 and np.allclose(roof, 150)


def test_the_stand_in_is_one_untextured_draw_in_the_same_place():
    source = tile(box(10, 20, 30, 50, 0, 45), box(60, 20, 80, 50, 0, 45, record=1))
    far = far_b3dm(source, decoder=paint)
    assert far == far_b3dm(source, decoder=paint), "the same tile always gives the same bytes"
    header = struct.unpack_from("<4s6I", far)
    assert header[0] == b"b3dm" and header[2] == len(far) and len(far) % 8 == 0 and (28 + header[3]) % 8 == 0
    assert json.loads(far[28:28 + header[3]]) == {"BATCH_LENGTH": 0}
    doc, binary = read(far)
    assert doc["extensions"]["CESIUM_RTC"]["center"] == seoul(), "georeferenced exactly as the source"
    assert "images" not in doc and "textures" not in doc
    (primitive,), = [mesh["primitives"] for mesh in doc["meshes"]]
    assert set(primitive["attributes"]) == {"POSITION", "COLOR_0"} and doc["materials"][0]["extensions"] == {"KHR_materials_unlit": {}}
    assert doc["nodes"][0]["matrix"] == vworld_far._Z_UP_TO_Y_UP_COLUMNS
    # Back in the tile's own east, north and up: the two prisms stand where the two buildings did.
    world = vworld_far._accessor(doc, binary, primitive["attributes"]["POSITION"])
    local = world @ np.stack(vworld_far._frame(seoul()), axis=1)
    assert np.allclose(local.min(axis=0), [10, 20, 0], atol=2.5) and np.allclose(local.max(axis=0), [80, 50, 45], atol=2.5)
    assert not ((local[:, 0] > 33) & (local[:, 0] < 57)).any()
    indices = vworld_far._indices(doc, binary, primitive, len(world))
    assert len(indices) == 2 * (4 * 2 + 2), "eight wall triangles and two roof triangles a building"
    colours = vworld_far._accessor(doc, binary, primitive["attributes"]["COLOR_0"])
    assert colours.shape[1] == 4 and np.allclose(colours[:, 3], 1) and colours[:, :3].max() <= 1
    # Outward walls and an upward roof, whatever the engine culls.
    corners = local[indices]
    normal = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    roof = np.abs(normal[:, 2]) > 0.7 * np.linalg.norm(normal, axis=1)
    assert (normal[roof, 2] > 0).all()
    middle = corners[~roof].mean(axis=1)[:, :2] - np.where(corners[~roof].mean(axis=1)[:, :1] < 45, [[20, 35]], [[70, 35]])
    assert ((normal[~roof, :2] * middle).sum(axis=1) > 0).all()


def test_a_tile_with_nothing_tall_is_still_a_model_the_engine_can_load():
    far = far_b3dm(tile(box(0, 0, 10, 10, 0, 5)), decoder=paint)
    doc, binary = read(far)
    primitive = doc["meshes"][0]["primitives"][0]
    assert doc["accessors"][primitive["attributes"]["POSITION"]]["count"] == 3
    assert not vworld_far._accessor(doc, binary, primitive["attributes"]["POSITION"]).any(), "one triangle of no size"


def test_a_vertex_that_is_not_a_number_costs_only_the_triangles_on_it():
    position, uv, triangles, record = box(0, 0, 20, 20, 0, 30)
    position = np.concatenate([position, [[np.nan, 5, 5]]])
    uv = np.concatenate([uv, [[np.nan, np.nan]]])
    uv[0] = [np.nan, 0.5]
    triangles = np.concatenate([triangles, [[0, 1, len(position) - 1], [0, 1, 2]]])
    record = np.concatenate([record, [0]])
    buildings, _ = far_buildings(tile((position, uv, triangles, record)), decoder=paint)
    assert len(buildings) == 1 and abs(buildings[0][2] - 30) < 0.5 and 300 <= area(buildings[0][0]) <= 500


def test_what_is_not_a_provider_tile_is_refused():
    good = tile(box(0, 0, 20, 20, 0, 30))
    for bad in (b"", b"not a tile", good[:200], tile(box(0, 0, 20, 20, 0, 30), rtc=[1.0, 2.0, 3.0])):
        with pytest.raises(FarTileError):
            far_b3dm(bad, decoder=paint)
    with pytest.raises(FarTileError, match="extent"):
        far_b3dm(tile(box(0, 0, 20, 20, 0, 30), box(50000, 0, 50020, 20, 0, 30)), decoder=paint)


# ------------------------------------------------------------------ where the relay puts it
REGION = [2.21, 0.65, 2.2101, 0.6501, 20, 120]


def district():
    leaf = {"boundingVolume": {"region": REGION}, "geometricError": 0, "content": {"uri": "B_1_32_64.b3dm"}}
    mesh = {"boundingVolume": {"region": REGION}, "geometricError": 40, "refine": "REPLACE", "extras": {"source": "kept"},
            "content": {"uri": "B_0_16_32.b3dm"}, "children": [leaf]}
    return {"asset": {"version": "0.0"}, "root": {"boundingVolume": {"region": REGION}, "geometricError": 322, "refine": "ADD",
            "children": [{"boundingVolume": {"region": REGION}, "geometricError": 80, "children": [mesh]}]}}


def test_every_coarsest_mesh_gets_a_stand_in_above_it_and_keeps_everything_it_had():
    client = VWorldClient(None, "", public_tiles_only=True)
    document = json.loads(client._relay_document(district(), "Seoul/Jung-gu/tileset.json", "bc"))
    assert document["extras"] == {"aerodtFarError": FAR_GEOMETRIC_ERROR, "aerodtTextureCodec": "bc"}, "the page learns the ring exists"
    far = document["root"]["children"][0]["children"][0]
    assert far["content"] == {"uri": "/api/visualization/vworld/3d/Seoul/Jung-gu/B_0_16_32.b3dm?v=6&codec=bc&texture=far"}
    assert far["geometricError"] == FAR_GEOMETRIC_ERROR == 60 and far["refine"] == "REPLACE" and far["boundingVolume"] == {"region": REGION}
    assert far["extras"] == {"aerodtFar": True, "aerodtCoverageRegion": REGION}, "simple fallback buildings are not drawn through it"
    (mesh,) = far["children"]
    assert mesh["geometricError"] == 40 and mesh["refine"] == "REPLACE" and mesh["boundingVolume"] == {"region": REGION}
    assert mesh["content"]["uri"].endswith("/B_0_16_32.b3dm?v=6&codec=bc&texture=overview")
    assert mesh["extras"] == {"source": "kept", "aerodtCoverageRegion": REGION}
    assert mesh["children"][0]["content"]["uri"].endswith("/B_1_32_64.b3dm?v=6&codec=bc") and "extras" not in mesh["children"][0] or \
        mesh["children"][0]["extras"] == {"aerodtCoverageRegion": REGION}
    assert json.dumps(document).count("texture=far") == 1, "only the first mesh on the way down"
    # A mesh with a larger error of its own still refines after its stand-in.
    coarse = district()
    coarse["root"]["children"][0]["children"][0]["geometricError"] = 80
    assert json.loads(client._relay_document(coarse, "Seoul/Jung-gu/tileset.json"))["root"]["children"][0]["children"][0]["geometricError"] == 120


def test_bridges_parts_and_other_meshes_get_no_stand_in():
    client = VWorldClient(None, "", public_tiles_only=True)
    assert "texture=far" not in client._relay_document(district(), "Seoul/Jung-gu-bridge/tileset.json").decode(), "a deck is not a building"
    assert "texture=far" not in client._relay_document(district(), "Seoul/Jung-gu/tileset.aerodtpart1.json", far=False).decode()
    landmark = district()
    landmark["root"]["children"][0]["children"][0]["content"]["uri"] = "landmark.b3dm"
    relayed = json.loads(client._relay_document(landmark, "Seoul/Jung-gu/tileset.json"))
    assert "texture=far" not in json.dumps(relayed) and relayed["extras"] == {"aerodtFarError": FAR_GEOMETRIC_ERROR}
    # A split document: the part hangs under a mesh, so only the document itself is looked at.
    from communication.external.vworld import SPLIT_MIN_SUBTREE
    big = district()
    big["root"]["children"][0]["children"][0]["children"] = [
        {"boundingVolume": {"region": REGION}, "geometricError": 0, "content": {"uri": f"B_4_{i}.b3dm"}} for i in range(SPLIT_MIN_SUBTREE)]
    documents = {path: json.loads(gzip.decompress(content)) for path, content in
                 relay_documents(json.dumps(big).encode(), "Seoul/Jung-gu/tileset.json", "bc").items()}
    assert sorted(documents) == ["Seoul/Jung-gu/tileset.aerodtpart1.json", "Seoul/Jung-gu/tileset.json"]
    assert json.dumps(documents["Seoul/Jung-gu/tileset.json"]).count("texture=far") == 1
    assert "texture=far" not in json.dumps(documents["Seoul/Jung-gu/tileset.aerodtpart1.json"])


def test_the_relay_builds_a_stand_in_once_and_serves_it_to_every_codec(tmp_path, monkeypatch):
    source, seen = tile(box(0, 0, 20, 20, 0, 30)), []
    monkeypatch.setattr(vworld_far, "decode_colours", paint)

    def handle(request):
        seen.append(str(request.url))
        assert not request.url.query, "the detail is a display option, never sent upstream"
        return httpx.Response(200, content=source)
    records = VWorldTileRecords(tmp_path)
    client = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle), tile_records=records)
    with TestClient(app_with(client)) as web:
        url = "/api/visualization/vworld/3d/Seoul/B_0_16_32.b3dm"
        first = web.get(url + "?v=6&codec=bc&texture=far")
        assert first.status_code == 200 and first.content[:4] == b"b3dm"
        doc, _ = read(first.content)
        assert doc["asset"]["generator"] == "AeroDT far stand-in" and "images" not in doc
        assert web.get(url + "?v=4&texture=far").content == first.content and len(seen) == 1, "no texture in it: one file for WebP and BC pages"
        assert _tile_record_key("Seoul/B_0_16_32.b3dm", "far", "bc") == _tile_record_key("Seoul/B_0_16_32.b3dm", "far") == "v4-far-gzip1:Seoul/B_0_16_32.b3dm:far"
        assert records.get(_tile_record_key("Seoul/B_0_16_32.b3dm", "far")) is not None
        assert web.get("/api/visualization/vworld/3d/Seoul/tileset.json?texture=far").status_code == 404 and len(seen) == 1
        assert web.get(url + "?texture=nearer").status_code == 404
    # A new server finds it on disk: no download and no second build.
    again = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle), tile_records=records)
    with TestClient(app_with(again)) as web:
        assert web.get(url + "?codec=bc&texture=far").content == first.content and len(seen) == 1


def test_a_tile_that_cannot_be_stood_in_for_is_an_error_not_an_empty_city(tmp_path):
    client = VWorldClient(None, "", public_tiles_only=True,
                          transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"not a tile")))
    with TestClient(app_with(client)) as web:
        assert web.get("/api/visualization/vworld/3d/Seoul/B_0_16_32.b3dm?texture=far").status_code == 503


def test_a_conversion_worker_builds_the_same_stand_in():
    source = tile(box(0, 0, 20, 20, 0, 30), painted=False)
    pool = TextureWorkerPool(1)
    try:
        assert pool.far(source) == far_b3dm(source)
        with pytest.raises(TextureConversionError, match="Invalid b3dm"):
            pool.far(b"not a tile")
        assert pool.far(source) == far_b3dm(source) and pool._created == 1, "a bad tile does not cost the worker"
    finally:
        pool.close()
