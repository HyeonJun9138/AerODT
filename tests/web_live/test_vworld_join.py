"""One picture and one draw a photo tile (vworld_join): the same texels in the same places."""
import asyncio
import gzip
import struct

import httpx
import numpy as np
import pytest

from communication.external import vworld_join, vworld_texture
from communication.external.vworld import VWorldClient, _tile_record_key
from communication.external.vworld_join import MAX_SIDE_BLOCKS, PIECES, join_b3dm, pack, split_b3dm, used_parts
from communication.external.vworld_texture import (VK_FORMAT_BC1_RGB_UNORM_BLOCK as BC1, VK_FORMAT_BC3_UNORM_BLOCK as BC3,
                                                  VK_FORMAT_ASTC_4X4_UNORM_BLOCK as ASTC, modernize_b3dm)
from data.ingestion.vworld_tiles import VWorldTileRecords

SAMPLER = {"magFilter": 9729, "minFilter": 9729, "wrapS": 10497, "wrapT": 10497}
BLANK = 0xAAAAAAAA7C0F8410


def photo(width, height, seed, form=BC1):
    """Blocks that are all different, so a texel can be told by its bytes alone."""
    rows, columns, words = (height + 3) // 4, (width + 3) // 4, 1 if form == BC1 else 2
    blocks = np.arange(rows * columns * words, dtype="<u8").reshape(rows, columns, words)
    return blocks + (seed << 32)


def quads(boxes, width, height, *, floats=False):
    """Two triangles for each box of texels (left, top, right, bottom)."""
    points = np.array([[(x0, y0), (x1, y0), (x1, y1), (x0, y1)] for x0, y0, x1, y1 in boxes], float).reshape(-1, 2) / (width, height)
    triangles = np.concatenate([np.array([[0, 1, 2], [0, 2, 3]]) + 4 * number for number in range(len(boxes))])
    return (points.astype("<f4") if floats else np.rint(points * 65535).astype("<u2")), triangles


def piece(width, height, boxes, seed, *, form=BC1, box=((0, 0, 0), (100, 50, 80)), floats=False, ids=None):
    points, triangles = quads(boxes, width, height, floats=floats)
    low, high = np.array(box, float)
    count = len(points)
    where = np.random.default_rng(seed).integers(0, 65536, (count, 3)).astype("<u2")
    return dict(size=(width, height), blocks=photo(width, height, seed, form), form=form, points=points, triangles=triangles, where=where,
                low=low, span=high - low, ids=np.full(count, seed if ids is None else ids, "<u2"))


def tile(pieces, change=None):
    """A saved GPU-form tile, laid out as the provider lays it out: a node, mesh, material and picture a piece."""
    binary, views, accessors, doc = bytearray(), [], [], {}
    def view(data, **more):
        binary.extend(b"\0" * (-len(binary) % 4))
        views.append({"buffer": 0, "byteLength": len(data), "byteOffset": len(binary), **more})
        binary.extend(data)
        return len(views) - 1
    def accessor(values, kind, **more):
        code = {"<u2": 5123, "<f4": 5126}[values.dtype.str]
        accessors.append({"bufferView": view(values.tobytes(), target=34962), "byteOffset": 0, "componentType": code,
                          "count": len(values), "type": kind, "min": np.nanmin(values, 0).ravel().tolist(), "max": np.nanmax(values, 0).ravel().tolist(), **more})
        return len(accessors) - 1
    meshes, images, textures, materials = [], [], [], []
    for number, p in enumerate(pieces):
        matrix = [p["span"][0], 0, 0, 0, 0, p["span"][1], 0, 0, 0, 0, p["span"][2], 0, *p["low"], 1.0]
        packing = {"WEB3D_quantized_attributes": {"decodeMatrix": [float(v) for v in matrix], "decodedMin": p["low"].tolist(), "decodedMax": (p["low"] + p["span"]).tolist()}}
        normal = {} if p["points"].dtype.kind == "f" else {"normalized": True}
        meshes.append({"primitives": [{"attributes": {
            "POSITION": accessor(p["where"], "VEC3", normalized=True, extensions=packing), "TEXCOORD_0": accessor(p["points"], "VEC2", **normal),
            "_BATCHID": accessor(p["ids"], "SCALAR")}, "indices": accessor(p["triangles"].ravel().astype("<u2"), "SCALAR"), "material": number, "mode": 4}]})
        images.append({"bufferView": view(vworld_join._ktx2(p["form"], p["blocks"], *p["size"])), "mimeType": "image/ktx2"})
        textures.append({"sampler": 0, "extensions": {"KHR_texture_basisu": {"source": number}}})
        materials.append({"extensions": {"KHR_materials_unlit": {}}, "pbrMetallicRoughness": {
            "baseColorTexture": {"index": number, "texCoord": 0}, "metallicFactor": 0, "roughnessFactor": 1}})
    count = len(meshes)
    doc.update(asset={"version": "2.0"}, accessors=accessors, bufferViews=views, images=images, materials=materials, meshes=meshes, samplers=[SAMPLER],
               nodes=[*({"mesh": i} for i in range(count)), {"children": list(range(count)), "matrix": [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]}],
               scene=0, scenes=[{"nodes": [count]}], textures=textures, extensions={"CESIUM_RTC": {"center": [1.5, 2.5, 3.5]}},
               extensionsUsed=["CESIUM_RTC", "WEB3D_quantized_attributes", "KHR_texture_basisu", "KHR_materials_unlit"],
               extensionsRequired=["CESIUM_RTC", "WEB3D_quantized_attributes", "KHR_texture_basisu"])
    if change:
        change(doc)
    features, table = b'{"BATCH_LENGTH":9}  ', b'{"TD_ID":["a"]} '
    head = struct.pack("<7I", 0x6D643362, 1, 0, len(features), 0, len(table), 0) + features + table
    return vworld_join._close(head, doc, binary)


def meshes(content):
    """What a renderer sees of each mesh: corners in texels, places, numbers and the picture."""
    head, doc, binary = vworld_join._open(content)
    seen = []
    for node in doc["nodes"][doc["scenes"][0]["nodes"][0]]["children"]:
        primitive = doc["meshes"][doc["nodes"][node]["mesh"]]["primitives"][0]
        names, accessors = primitive["attributes"], doc["accessors"]
        texture = doc["textures"][doc["materials"][primitive["material"]]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
        image = doc["images"][texture["extensions"]["KHR_texture_basisu"]["source"]]
        form, blocks, width, height = vworld_join._picture(vworld_join._view(doc, binary, image["bufferView"]))
        points = vworld_join._array(doc, binary, names["TEXCOORD_0"]).astype(float)
        if accessors[names["TEXCOORD_0"]]["componentType"] == 5123:
            points /= 65535
        places = vworld_join._array(doc, binary, names["POSITION"]).astype(float)
        packing = accessors[names["POSITION"]].get("extensions", {}).get("WEB3D_quantized_attributes")
        if packing:
            matrix = packing["decodeMatrix"]
            places = places / 65535 * (matrix[0], matrix[5], matrix[10]) + matrix[12:15]
        seen.append(dict(form=form, blocks=blocks, size=(width, height), points=points * (width, height), places=places, image=image,
                         ids=vworld_join._array(doc, binary, names["_BATCHID"])[:, 0], sampler=doc["samplers"][texture["sampler"]],
                         corners=vworld_join._array(doc, binary, primitive["indices"])[:, 0].astype(int), index=accessors[primitive["indices"]]["componentType"]))
    return seen


def read(blocks, size, x, y, repeat):
    """The block a texel is in and its place there, as the sampler finds it."""
    if repeat:
        x, y = x % size[0], y % size[1]
    assert (x >= 0).all() and (y >= 0).all() and (x < blocks.shape[1] * 4).all() and (y < blocks.shape[0] * 4).all()
    return np.concatenate((blocks[y // 4, x // 4], np.stack((x % 4, y % 4), -1).astype("<u8")), -1)


def same_texels(before, after, first):
    """Points all over every triangle read the same four texels before and after."""
    corners = after["corners"][first:first + len(before["corners"])]
    old, new = before["points"][before["corners"]].reshape(-1, 3, 2), after["points"][corners].reshape(-1, 3, 2)
    shift = np.rint((new - old) / 4) * 4
    assert (shift == shift[:, :1]).all(), "a triangle stays in one piece"
    assert np.abs(new - old - shift).max() <= 1 / 32
    mix = np.random.default_rng(3).dirichlet((1, 1, 1), (len(old), 40))
    mix[:, :3] = np.eye(3)
    at, there = (np.floor(np.einsum("tpk,tkc->tpc", mix, points) - .5).astype(int) for points in (old, new - shift))
    move = shift[:, :1].astype(int)
    for dx, dy in ((0, 0), (1, 0), (0, 1), (1, 1)):
        for base in (at, there):
            x, y = base[..., 0] + dx, base[..., 1] + dy
            assert (read(before["blocks"], before["size"], x, y, True)
                    == read(after["blocks"], after["size"], x + move[..., 0], y + move[..., 1], False)).all()
    assert np.linalg.norm(before["places"][before["corners"]] - after["places"][corners], axis=1).max() < .02
    assert (before["ids"][before["corners"]] == after["ids"][corners]).all()
    return first + len(before["corners"])


def test_the_pictures_and_meshes_of_a_tile_become_one_and_every_sample_reads_the_same_texels():
    pieces = [piece(256, 256, [(9, 9, 60, 40), (150, 170, 200, 250)], 1), piece(128, 64, [(0, 0, 128, 64)], 2, box=((-40, 3, 9), (60, 40, 30))),
              piece(512, 256, [(300.5, 100.25, 400.75, 180)], 3)]
    before = tile(pieces)
    after = join_b3dm(before)
    old, (new,) = meshes(before), meshes(after)
    end = 0
    for mesh in old:
        end = same_texels(mesh, new, end)
    assert end == len(new["corners"]), "every triangle, once, in the order it was drawn"
    assert new["size"][0] * new["size"][1] < .45 * sum(mesh["size"][0] * mesh["size"][1] for mesh in old), "the empty atlas stays behind"
    assert new["sampler"] == {**SAMPLER, "wrapS": 33071, "wrapT": 33071} and new["index"] == 5123
    head, doc, _ = vworld_join._open(after)
    assert head[12:] == vworld_join._open(before)[0][12:], "the table the numbers point into"
    assert struct.unpack_from("<I", after, 8)[0] == len(after) and doc["extensions"] == {"CESIUM_RTC": {"center": [1.5, 2.5, 3.5]}}
    assert doc["nodes"][-1]["matrix"][6] == -1, "the turn from the provider's axes to the map's"
    assert join_b3dm(after) is after, "once is enough"


def test_a_facade_that_ends_on_the_edge_reads_the_opposite_edge_as_a_repeating_picture_does():
    before = tile([piece(64, 64, [(0, 0, 20, 64)], 4), piece(64, 32, [(44, 0, 64, 32)], 5)])
    old, (new,) = meshes(before), meshes(join_b3dm(before))
    assert same_texels(old[1], new, same_texels(old[0], new, 0)) == len(new["corners"])


@pytest.mark.parametrize("form", [BC3, ASTC])
def test_every_gpu_form_is_joined_the_same_way_and_forms_are_not_mixed(form):
    before = tile([piece(128, 128, [(8, 8, 60, 60)], 1), piece(128, 128, [(60, 8, 100, 60)], 2, form=form), piece(64, 128, [(8, 8, 60, 100)], 3, form=form)])
    old, (first, second) = meshes(before), meshes(join_b3dm(before))
    assert (first["form"], second["form"]) == (BC1, form)
    assert same_texels(old[0], first, 0) == 6 and same_texels(old[2], second, same_texels(old[1], second, 0)) == 12


def test_a_facade_that_repeats_its_picture_is_written_out_and_reads_the_same_texels():
    walls = [(4, 4, 40, 40), (-70, 10, 90, 60), (130, -200, 190, -150), (640, 6400, 700, 6440), (0, 0, 64, 64)]
    repeats = piece(64, 64, walls, 7, floats=True)
    # A fan over one corner of the first wall: its triangles lie on two repeats of the picture.
    repeats["triangles"] = np.concatenate((repeats["triangles"], [[0, 1, 5], [0, 4, 5]]))
    before = tile([piece(128, 128, [(8, 8, 60, 60)], 1), repeats, piece(128, 128, [(60, 8, 100, 60)], 2)])
    old, (new,) = meshes(before), meshes(join_b3dm(before))
    end = 0
    for mesh in old:
        end = same_texels(mesh, new, end)
    assert end == len(new["corners"]) and new["sampler"]["wrapS"] == 33071
    apart = meshes(split_b3dm(join_b3dm(before)))
    assert [mesh["size"] for mesh in apart] == [(128, 128), (64, 64), (128, 128)] and all(mesh["sampler"] == SAMPLER for mesh in apart)
    for a, b in zip(old, apart):
        corners, others = a["points"][a["corners"]].reshape(-1, 3, 2), b["points"][b["corners"]].reshape(-1, 3, 2)
        moved = (corners - others) / a["size"]
        assert np.abs(moved - np.rint(moved[:, :1])).max() < .001, "whole pictures away, which a repeating picture does not show"


def test_a_mesh_that_repeats_too_often_or_has_another_layout_stays_as_it_came():
    often, odd = piece(64, 64, [(4, 4, 40, 40)], 7, floats=True), piece(62, 64, [(4, 4, 90, 40)], 8, floats=True, form=ASTC)
    often["points"] *= 70
    before = tile([piece(128, 128, [(8, 8, 60, 60)], 1), often, odd, piece(128, 128, [(60, 8, 100, 60)], 2)])
    old, new = meshes(before), meshes(join_b3dm(before))
    assert len(new) == 3 and PIECES in new[0]["image"]["extras"]
    for kept, first in zip(new[1:], old[1:3]):
        for name in ("points", "places", "ids", "corners", "blocks"):
            assert (kept[name] == first[name]).all()
        assert kept["sampler"] == SAMPLER, "it still repeats"

    def second_uv(doc):
        doc["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_1"] = 1
    def morphs(doc):
        doc["animations"] = []
    def moved(doc):
        doc["nodes"][0]["translation"] = [1, 2, 3]
    def small_levels(doc):
        doc["samplers"] = [{**SAMPLER, "minFilter": 9987}]
    def one_picture(doc):
        doc["materials"][1]["pbrMetallicRoughness"]["baseColorTexture"]["index"] = 0
    two = [piece(128, 128, [(8, 8, 60, 60)], 1), piece(128, 128, [(60, 8, 100, 60)], 2)]
    for change in (morphs, moved, small_levels, one_picture):
        content = tile(two, change)
        assert join_b3dm(content) is content, change.__name__
    assert len(meshes(join_b3dm(tile(two, second_uv)))) == 2
    whole = tile([piece(64, 64, [(0, 0, 64, 64)], 3)])
    assert join_b3dm(whole) is whole, "nothing to gain, nothing rounded"


def test_a_corner_that_is_not_a_number_reads_the_first_texel_and_the_rest_of_the_mesh_is_joined():
    broken = piece(256, 256, [(20, 20, 60, 60), (100, 100, 150, 140)], 6, floats=True)
    broken["points"][5] = np.nan  # a corner of the second box, used by one of its triangles
    broken["ids"][:] = np.arange(8)
    before = tile([broken, piece(128, 128, [(8, 8, 60, 60)], 2)])
    old, (new,) = meshes(before), meshes(join_b3dm(before))
    triangles = old[0]["corners"].reshape(-1, 3)
    lost = (triangles == 5).any(1)
    assert lost.sum() == 1
    old[0]["points"] = np.concatenate((np.nan_to_num(old[0]["points"]), np.zeros((3, 2))))
    old[0]["places"], old[0]["ids"] = (np.concatenate((old[0][name], old[0][name][triangles[lost].ravel()])) for name in ("places", "ids"))
    triangles[lost] = [8, 9, 10]
    old[0]["corners"] = triangles.ravel()
    assert same_texels(old[1], new, same_texels(old[0], new, 0)) == len(new["corners"])


def test_long_indices_and_plain_positions_only_where_they_are_needed():
    many = [(x, y, x + 6, y + 6) for x in range(4, 500, 8) for y in range(4, 500, 8)] * 3
    before = tile([piece(512, 512, many, 1), piece(512, 512, many, 2)])
    old, (new,) = meshes(before), meshes(join_b3dm(before))
    assert len(new["places"]) == 2 * 4 * len(many) > 65535 and new["index"] == 5125
    assert same_texels(old[1], new, same_texels(old[0], new, 0)) == len(new["corners"])
    # Two boxes 3 km apart: a corner could move by more than 2 cm in one 16-bit box.
    far = tile([piece(128, 128, [(8, 8, 60, 60)], 1), piece(128, 128, [(60, 8, 100, 60)], 2, box=((3000, 0, 0), (3100, 50, 80)))])
    _, doc, _ = vworld_join._open(join_b3dm(far))
    assert doc["accessors"][doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]["componentType"] == 5126
    old, (new,) = meshes(far), meshes(join_b3dm(far))
    assert np.abs(old[1]["places"] - new["places"][4:]).max() < .001


def test_parts_hold_every_texel_their_triangles_can_read_and_leave_the_rest():
    points, triangles = quads([(20, 20, 60, 60), (900, 20, 1000, 90), (22, 22, 30, 30)], 1024, 1024)
    rects, part = used_parts(points / 65535 * 1024, triangles, 256, 256)
    assert sorted(map(tuple, rects)) == [(4, 4, 16, 16), (224, 4, 251, 23)]
    assert part[:4].tolist() == part[8:].tolist() != part[4:8].tolist()
    places, width, height = pack([(5, 9), (40, 3), (12, 12), (1, 1)] * 20)
    taken = np.zeros((height, width), int)
    for (x, y), (w, h) in zip(places, [(5, 9), (40, 3), (12, 12), (1, 1)] * 20):
        taken[y:y + h, x:x + w] += 1
    assert taken.max() == 1 and taken.sum() == 20 * (45 + 120 + 144 + 1)
    assert pack([(MAX_SIDE_BLOCKS, MAX_SIDE_BLOCKS), (1, 1)]) is None


def test_pictures_that_do_not_fit_one_sheet_take_two():
    before = tile([piece(4096, 2048, [(4, 4, 4080, 2040)], 1), piece(4096, 2048, [(4, 4, 4080, 2040)], 2), piece(4096, 2048, [(4, 4, 2000, 2000)], 3)])
    new = meshes(join_b3dm(before))
    assert 1 < len(new) <= 3 and all(max(mesh["size"]) <= 4096 for mesh in new)
    assert sum(len(mesh["corners"]) for mesh in new) == 18


def test_a_joined_tile_can_be_laid_out_again_for_the_forms_of_other_devices():
    pieces = [piece(256, 256, [(9, 9, 60, 40), (150, 170, 200, 250)], 1), piece(128, 64, [(0, 0, 128, 64)], 2), piece(64, 64, [(8, 8, 30, 30)], 3)]
    pieces[0]["blocks"][40:, :20] = BLANK
    before = tile(pieces)
    again = split_b3dm(join_b3dm(before))
    old, new = meshes(before), meshes(again)
    assert [mesh["size"] for mesh in new] == [(256, 256), (128, 64), (64, 64)] and all(mesh["sampler"] == SAMPLER for mesh in new)
    for a, b in zip(old, new):
        assert np.abs(a["points"][a["corners"]] - b["points"][b["corners"]]).max() < 1 / 16
        rows, columns = (np.floor(a["points"] - .01).astype(int).clip(0) // 4).T[::-1]
        assert (a["blocks"][rows, columns] == b["blocks"][rows, columns]).all()
        assert (a["ids"][a["corners"]] == b["ids"][b["corners"]]).all()
    assert vworld_join._open(again)[0][12:] == vworld_join._open(before)[0][12:]
    assert split_b3dm(before) == split_b3dm(split_b3dm(before))


def astc_or_skip():
    if not vworld_texture.ASTC_INSTALLED:
        pytest.skip("no ASTC encoder here")


def smooth(content_pieces):
    """The same pieces with a real picture in their blocks, to compare colours."""
    import io
    from PIL import Image
    for number, p in enumerate(content_pieces):
        width, height = p["size"]
        y, x = np.mgrid[0:height, 0:width]
        image = np.stack((x * 255 / width, y * 255 / height, np.full_like(x, 60 * number, float)), -1).astype(np.uint8)
        data = io.BytesIO()
        Image.fromarray(image).save(data, "DDS", pixel_format="DXT1")
        p["blocks"] = np.frombuffer(data.getvalue()[-(width * height // 2):], "<u8").reshape(height // 4, width // 4, 1)
    return content_pieces


def test_phone_and_webp_forms_are_the_same_from_a_joined_tile_as_from_one_still_apart():
    astc_or_skip()
    import io
    import texture2ddecoder
    from PIL import Image
    apart = tile(smooth([piece(2048, 1024, [(100, 100, 900, 700)], 0), piece(512, 512, [(40, 40, 400, 300), (420, 400, 500, 500)], 1)]))
    joined = join_b3dm(apart)
    colours = []
    for source in (apart, joined):
        (mesh,) = meshes(modernize_b3dm(source, codec="astc"))
        assert mesh["form"] == ASTC and len(mesh["corners"]) == 18
        width, height = mesh["size"]
        image = np.frombuffer(texture2ddecoder.decode_astc(mesh["blocks"].tobytes(), width, height, 4, 4), np.uint8).reshape(height, width, 4).astype(int)
        centres = mesh["points"][mesh["corners"]].reshape(-1, 3, 2).mean(1).astype(int)
        colours.append((np.ptp(mesh["points"][mesh["corners"]].reshape(-1, 3, 2), 1), image[centres[:, 1], centres[:, 0]]))
    assert np.abs(colours[0][0] - colours[1][0]).max() < .1, "the same sharpness: a picture is reduced by its first size"
    assert np.abs(colours[0][1] - colours[1][1]).max() <= 6
    pictures = []
    for source in (apart, joined):
        head, doc, binary = vworld_join._open(modernize_b3dm(source, codec="webp"))
        assert [set(mesh["primitives"][0]["attributes"]) for mesh in doc["meshes"]] == [{"POSITION", "TEXCOORD_0", "_BATCHID"}] * 2
        assert head[28:] == vworld_join._open(apart)[0][28:], "building numbers and their table"
        pictures.append([np.asarray(Image.open(io.BytesIO(bytes(vworld_join._view(doc, binary, image["bufferView"])))).convert("RGB")).astype(int) for image in doc["images"]])
    assert [image.shape for image in pictures[0]] == [image.shape for image in pictures[1]] == [(512, 1024, 3), (512, 512, 3)]
    assert np.abs(pictures[0][0][60:340, 60:440] - pictures[1][0][60:340, 60:440]).max() <= 8


def test_a_tile_the_join_cannot_read_is_served_the_way_it_was(monkeypatch):
    content = tile([piece(128, 128, [(8, 8, 60, 60)], 1), piece(128, 128, [(60, 8, 100, 60)], 2)])
    def broken(_):
        raise ZeroDivisionError
    monkeypatch.setattr(vworld_join, "join_b3dm", broken)
    assert modernize_b3dm(content, codec="bc") == content


# ------------------------------------------------------------------ relay
def test_saved_tiles_and_documents_from_before_become_todays_without_the_provider(tmp_path):
    astc_or_skip()
    records = VWorldTileRecords(tmp_path)
    mesh, root = "Seoul/B_1_2_3.b3dm", "Seoul/tileset.json"
    apart = tile([piece(128, 128, [(8, 8, 60, 60)], 1), piece(128, 128, [(60, 8, 100, 60)], 2)])
    phone = tile([piece(128, 128, [(8, 8, 60, 60)], 1, form=ASTC), piece(128, 128, [(60, 8, 100, 60)], 2, form=ASTC)])
    document = VWorldClient._relay_document({"asset": {"version": "1.0"}, "root": {"children": [
        {"content": {"uri": "B_1_2_3.b3dm"}}, {"content": {"uri": "next.json"}}, {"content": {"uri": "roof.jpg"}}]}}, root, "bc")
    old = document.replace(b"?v=8", b"?v=6")
    assert old != document and b"B_1_2_3.b3dm?v=6&codec=bc" in old
    records.put(_tile_record_key(root, "full", "bc", apart=True), gzip.compress(old), 5000)
    records.put(_tile_record_key(mesh, "full", "bc", apart=True), gzip.compress(apart))
    records.put(_tile_record_key(mesh, "full", "astc", apart=True), gzip.compress(phone))
    assert _tile_record_key(mesh, "full", "bc", apart=True) == f"v2-bc-gzip1:{mesh}:full:bc", "the names those files were given"
    assert _tile_record_key(root, "full", "astc", apart=True) == f"v1-astc4-meta-far-split-gzip1:{root}:full:astc"

    def provider(request):
        raise AssertionError("everything is on the disk")

    async def visit():
        client = VWorldClient(None, "", public_tiles_only=True, tile_records=records, transport=httpx.MockTransport(provider))
        try:
            assert (await client.tiles3d(root, codec="bc"))[0] == document
            assert b"B_1_2_3.b3dm?v=9&codec=astc" in (await client.tiles3d(root, codec="astc"))[0]
            return (await client.tiles3d(mesh, codec="bc"))[0], (await client.tiles3d(mesh, codec="astc"))[0]
        finally:
            await client.aclose()
    desktop, handheld = asyncio.run(visit())
    assert desktop == join_b3dm(apart) and handheld == join_b3dm(phone), "blocks are copied, not encoded again"
    assert gzip.decompress(records.get(_tile_record_key(mesh, "full", "bc"))[0]) == desktop
    assert gzip.decompress(records.get(_tile_record_key(mesh, "full", "bc", apart=True))[0]) == apart, "the source is left alone"
    kept, remaining = records.get(_tile_record_key(root, "full", "bc"))
    assert gzip.decompress(kept) == document and 0 < remaining <= 5000, "saved for the next start, no longer than the first copy"


def test_a_phone_form_is_made_from_the_joined_desktop_form_when_that_is_all_there_is(tmp_path):
    astc_or_skip()
    records = VWorldTileRecords(tmp_path)
    joined = join_b3dm(tile(smooth([piece(128, 128, [(8, 8, 60, 60)], 1), piece(128, 128, [(60, 8, 100, 60)], 2)])))
    records.put(_tile_record_key("a.b3dm", "full", "bc"), gzip.compress(joined))

    def provider(request):
        raise AssertionError("the desktop form is on the disk")

    async def visit():
        client = VWorldClient(None, "", public_tiles_only=True, tile_records=records, transport=httpx.MockTransport(provider))
        try:
            return [(await client.tiles3d("a.b3dm", codec=codec))[0] for codec in ("astc", "webp")]
        finally:
            await client.aclose()
    phone, webp = asyncio.run(visit())
    (mesh,) = meshes(phone)
    assert mesh["form"] == ASTC and len(mesh["corners"]) == 12
    assert [image["mimeType"] for image in vworld_join._open(webp)[1]["images"]] == ["image/webp"] * 2
