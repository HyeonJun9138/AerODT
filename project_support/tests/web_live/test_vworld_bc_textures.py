"""Block-compressed (BC/S3TC) V-World facades, the relay codec and the
conversion worker processes (2026-09-23)."""
import asyncio
import gzip
import json
import struct

import httpx
import pytest
from fastapi.testclient import TestClient

from communication.external import vworld_texture
from communication.external.vworld import VWorldClient, _tile_record_key
from communication.external.vworld_texture import (BC_OVERVIEW_TEXTURE_PIXELS, KTX2_IDENTIFIER,
                                                  VK_FORMAT_BC1_RGB_UNORM_BLOCK, VK_FORMAT_BC3_UNORM_BLOCK,
                                                  ktx2_bc, modernize_b3dm)
from communication.external.vworld_texture_worker import TextureConversionError, TextureWorkerPool
from data.ingestion.vworld_tiles import VWorldTileRecords
from project_support.tests.web_live.test_vworld import app_with
from project_support.tests.web_live.test_vworld_texture import make_tile


def crn_header(width, height, alpha=False):
    crn = bytearray(74)
    crn[:2] = b"Hx"
    struct.pack_into(">HH", crn, 12, width, height)
    crn[17], crn[18] = 1, (2 if alpha else 0)
    return bytes(crn)


def blocks_for(width, height, alpha=False, seed=7):
    # Any 8/16 bytes are a valid BC1/BC3 block; vary them so reductions mean something.
    size = (width // 4) * (height // 4) * (16 if alpha else 8)
    return bytes((seed * 31 + i * 17 + (i >> 6)) & 255 for i in range(size))


def legacy_tile(atlases, geometry=b"geom"):
    """A b3dm with one textured material per CRN atlas, after `geometry` bytes."""
    views, binary = [{"buffer": 0, "byteOffset": 0, "byteLength": len(geometry)}], bytearray(geometry)
    images, textures, materials = [], [], []
    for index, crn in enumerate(atlases):
        binary.extend(b"\0" * (-len(binary) % 4))
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(crn)})
        binary.extend(crn)
        images.append({"uri": "white", "extras": {"compressedImage3DTiles": {"crunch": {"bufferView": index + 1}}}})
        textures.append({"source": index, "sampler": 0})
        materials.append({"extensions": {"KHR_techniques_webgl": {"values": {"u_diffuse": {"index": index, "texCoord": 0}}}}})
    doc = {"asset": {"version": "2.0"}, "extensionsUsed": ["KHR_techniques_webgl", "CESIUM_RTC"],
           "buffers": [{"byteLength": len(binary)}], "bufferViews": views, "images": images,
           "samplers": [{"magFilter": 9729, "minFilter": 9729}], "textures": textures, "materials": materials,
           "accessors": [{"bufferView": 0, "componentType": 5121, "count": len(geometry), "type": "SCALAR"}]}
    return make_tile(doc, bytes(binary)), doc


def parts(tile):
    header = struct.unpack_from("<7I", tile)
    glb = tile[28 + sum(header[3:]):]
    length = struct.unpack_from("<I", glb, 12)[0]
    return json.loads(glb[20:20 + length]), glb[28 + length:]


def view_bytes(doc, binary, index):
    view = doc["bufferViews"][index]
    return binary[view["byteOffset"]:view["byteOffset"] + view["byteLength"]]


def ktx2_fields(data):
    assert data[:12] == KTX2_IDENTIFIER
    vk, type_size, width, height, depth, layers, faces, levels, scheme = struct.unpack_from("<9I", data, 12)
    offset, length, uncompressed = struct.unpack_from("<3Q", data, 80)
    return dict(vk=vk, width=width, height=height, depth=depth, layers=layers, faces=faces, levels=levels,
                scheme=scheme, offset=offset, length=length, uncompressed=uncompressed)


@pytest.fixture
def fake_crunch(monkeypatch):
    """CRN unpacking needs the native decoder and a real CRN; the blocks here are synthetic."""
    blocks = {}
    def crn_blocks(data):
        width, height = vworld_texture.atlas_dimensions(data)
        return blocks.setdefault(bytes(data), blocks_for(width, height, data[18] == 2, seed=len(blocks)))
    monkeypatch.setattr(vworld_texture, "crn_blocks", crn_blocks)
    return blocks


def test_bc_leaf_keeps_the_providers_own_blocks_and_geometry(fake_crunch):
    crn = crn_header(256, 128)
    tile, source = legacy_tile([crn])
    result, binary = parts(modernize_b3dm(tile, codec="bc"))
    assert result["images"] == [{"bufferView": 1, "mimeType": "image/ktx2"}]
    assert result["textures"][0]["extensions"] == {"KHR_texture_basisu": {"source": 0}}
    assert "source" not in result["textures"][0]
    assert "KHR_texture_basisu" in result["extensionsRequired"] and "KHR_texture_basisu" in result["extensionsUsed"]
    assert "EXT_texture_webp" not in result["extensionsUsed"] and "KHR_techniques_webgl" not in result["extensionsUsed"]
    assert result["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"] == {"index": 0, "texCoord": 0}
    assert result["accessors"] == source["accessors"] and view_bytes(result, binary, 0) == b"geom"
    assert result["samplers"] == source["samplers"], "no mip levels are claimed that are not there"
    ktx = view_bytes(result, binary, 1)
    fields = ktx2_fields(ktx)
    assert fields == dict(vk=VK_FORMAT_BC1_RGB_UNORM_BLOCK, width=256, height=128, depth=0, layers=0, faces=1, levels=1,
                          scheme=0, offset=fields["offset"], length=256 * 128 // 2, uncompressed=256 * 128 // 2)
    assert fields["offset"] % 8 == 0 and ktx[fields["offset"]:] == fake_crunch[crn], "native blocks, not re-encoded"


def test_bc_alpha_atlas_is_bc3():
    ktx = ktx2_bc(blocks_for(8, 8, alpha=True), 8, 8, alpha=True)
    fields = ktx2_fields(ktx)
    assert fields["vk"] == VK_FORMAT_BC3_UNORM_BLOCK and fields["length"] == 4 * 16 and fields["offset"] % 16 == 0
    with pytest.raises(ValueError):
        ktx2_bc(b"\0" * 8, 6, 4)  # not whole 4x4 blocks
    with pytest.raises(ValueError):
        ktx2_bc(b"\0" * 7, 4, 4)


def test_bc_parents_are_reduced_to_the_overview_budget_by_powers_of_two(fake_crunch):
    atlases = [crn_header(1024, 1024), crn_header(1024, 1024), crn_header(512, 256)]
    tile, _ = legacy_tile(atlases)
    full, full_binary = parts(modernize_b3dm(tile, codec="bc"))
    assert [ktx2_fields(view_bytes(full, full_binary, i + 1))["width"] for i in range(3)] == [1024, 1024, 512]
    overview, binary = parts(modernize_b3dm(tile, codec="bc", overview=True))
    sizes = [(f["width"], f["height"]) for f in (ktx2_fields(view_bytes(overview, binary, i + 1)) for i in range(3))]
    assert sizes == [(512, 512), (512, 512), (256, 128)]
    assert sum(w * h for w, h in sizes) <= BC_OVERVIEW_TEXTURE_PIXELS
    for w, h in sizes:
        assert w % 4 == 0 and h % 4 == 0


def test_bc_reduction_is_a_box_filter_of_the_decoded_blocks(fake_crunch):
    import io
    import numpy as np
    import texture2ddecoder
    from PIL import Image
    # A facade-like smooth source (random blocks would only measure BC1's worst case).
    y, x = np.mgrid[0:32, 0:64]
    image = np.stack((x * 4, y * 8, (x + y) * 2), axis=-1).clip(0, 255).astype(np.uint8)
    encoded = io.BytesIO()
    Image.fromarray(image).save(encoded, "DDS", pixel_format="DXT1")
    crn = crn_header(64, 32)
    fake_crunch[crn] = encoded.getvalue()[-(64 * 32 // 2):]
    blocks, width, height, alpha = vworld_texture.reduced_bc(crn, 2)
    assert (width, height, alpha) == (32, 16, False)
    source = np.frombuffer(texture2ddecoder.decode_bc1(fake_crunch[crn], 64, 32), dtype=np.uint8).reshape(32, 64, 4)[..., 2::-1]
    box = source.astype(np.float32).reshape(16, 2, 32, 2, 3).mean(axis=(1, 3))
    result = np.frombuffer(texture2ddecoder.decode_bc1(blocks, 32, 16), dtype=np.uint8).reshape(16, 32, 4)[..., 2::-1]
    # Encoding the exact box-filtered image with the same encoder is the floor:
    # the reduction path adds nothing beyond BC1's own quantization.
    direct = io.BytesIO()
    Image.fromarray(np.rint(box).astype(np.uint8)).save(direct, "DDS", pixel_format="DXT1")
    floor = np.frombuffer(texture2ddecoder.decode_bc1(direct.getvalue()[-(32 * 16 // 2):], 32, 16), dtype=np.uint8).reshape(16, 32, 4)[..., 2::-1]
    error, floor_error = (np.abs(a.astype(np.float32) - box).mean() for a in (result, floor))
    assert error <= floor_error + .75, (error, floor_error)


def test_an_atlas_that_is_not_whole_blocks_keeps_the_webp_path(fake_crunch):
    tile, _ = legacy_tile([crn_header(64, 64), crn_header(30, 30)])
    seen = []
    def decode(data, *, max_edge):
        seen.append(vworld_texture.atlas_dimensions(data))
        return b"RIFFwebp"
    result, _ = parts(modernize_b3dm(tile, codec="bc", decoder=decode))
    assert seen == [(30, 30)]
    assert [image["mimeType"] for image in result["images"]] == ["image/ktx2", "image/webp"]
    assert result["textures"][1]["extensions"] == {"EXT_texture_webp": {"source": 1}}
    assert {"KHR_texture_basisu", "EXT_texture_webp"} <= set(result["extensionsUsed"])


def test_webp_codec_output_is_unchanged_by_the_bc_option():
    tile, _ = legacy_tile([crn_header(16, 16)])
    decode = lambda data, *, max_edge: b"RIFFwebp"
    assert modernize_b3dm(tile, decoder=decode) == modernize_b3dm(tile, decoder=decode, codec="webp")
    with pytest.raises(ValueError):
        modernize_b3dm(tile, codec="png")


# ------------------------------------------------------------------ relay
def test_bc_tileset_carries_the_codec_to_every_mesh_and_nested_tileset():
    document = {"asset": {"version": "1.0"}, "root": {"refine": "REPLACE", "content": {"uri": "parent.b3dm"},
                "children": [{"content": {"uri": "leaf.b3dm"}}, {"content": {"uri": "$S_from_tileset.json"}},
                             {"content": {"uri": "photo.jpg"}}]}}
    client = VWorldClient(None, "", public_tiles_only=True)
    bc = json.loads(client._relay_document(json.loads(json.dumps(document)), "Seoul/tileset.json", "bc"))
    root = bc["root"]
    assert root["content"]["uri"].endswith("/Seoul/parent.b3dm?v=6&codec=bc&texture=overview")
    assert root["children"][0]["content"]["uri"].endswith("/Seoul/leaf.b3dm?v=6&codec=bc")
    assert root["children"][1]["content"]["uri"].endswith("/Seoul/$S_from_tileset.json?v=8&codec=bc")
    assert root["children"][2]["content"]["uri"].endswith("/Seoul/photo.jpg?v=6"), "codec-free files are not re-encoded"
    assert bc["extras"]["aerodtTextureCodec"] == "bc", "the page learns what it was served"
    webp = json.loads(client._relay_document(json.loads(json.dumps(document)), "Seoul/tileset.json"))
    assert "codec=" not in json.dumps(webp) and "extras" not in webp


def test_codecs_are_cached_and_saved_separately_and_unknown_codecs_are_refused(tmp_path, fake_crunch):
    tile, _ = legacy_tile([crn_header(16, 16)])
    seen = []
    def handle(request):
        seen.append(str(request.url))
        assert not request.url.query, "the codec is a display option, never sent upstream"
        return httpx.Response(200, content=tile)
    records = VWorldTileRecords(tmp_path)
    client = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle), tile_records=records)
    with TestClient(app_with(client)) as web:
        url = "/api/visualization/vworld/3d/a.b3dm"
        assert web.get(url + "?codec=png").status_code == 404 and not seen
        bc = web.get(url + "?codec=bc")
        assert bc.status_code == 200
        assert parts(bc.content)[0]["images"][0]["mimeType"] == "image/ktx2"
        assert web.get(url + "?codec=bc").content == bc.content and len(seen) == 1
        assert records.get(_tile_record_key("a.b3dm", "full", "bc")) is not None
        assert records.get(_tile_record_key("a.b3dm", "full")) is None
        assert _tile_record_key("a.b3dm", "full") == "v5-gzip1:a.b3dm:full", "saved WebP entries keep their keys"
        assert _tile_record_key("a.b3dm", "full", "bc") == "v2-bc-gzip1:a.b3dm:full:bc"
        assert _tile_record_key("t.json", "full", "bc") == "v3-bc-meta-split-gzip1:t.json:full:bc", "no BC document from before the codec marker or the split"
    assert len(seen) == 1


def test_codec_free_files_share_one_entry_whatever_codec_is_asked(tmp_path):
    seen = []
    def handle(request):
        seen.append(request.url.path)
        return httpx.Response(200, content=b"\xff\xd8jpeg")
    client = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle))
    async def run():
        first = await client.tiles3d_payload("a.jpg", codec="bc")
        assert await client.tiles3d_payload("a.jpg") == first and len(seen) == 1
        await client.aclose()
    asyncio.run(run())


class FakePool:
    size = 3
    def __init__(self, fail=None):
        self.calls, self.fail, self.warmed, self.closed = [], fail, 0, False
    def warm(self):
        self.warmed += 1
        return self.size
    def convert(self, content, *, overview=False, codec="webp"):
        self.calls.append((overview, codec))
        if self.fail:
            raise self.fail
        return b"converted-by-worker"
    def close(self):
        self.closed = True


def test_conversion_runs_in_worker_processes_when_a_pool_is_given(fake_crunch):
    tile, _ = legacy_tile([crn_header(16, 16)])
    pool = FakePool()
    client = VWorldClient(None, "", public_tiles_only=True, texture_workers=pool,
                          transport=httpx.MockTransport(lambda _: httpx.Response(200, content=tile)))
    async def run():
        assert client._texture_slots._value == 3 and client._bc_texture_slots._value == 3, "one lane per worker"
        content, _ = await client.tiles3d("a.b3dm", texture="overview", codec="bc")
        assert content == b"converted-by-worker" and pool.calls == [(True, "bc")]
        await asyncio.sleep(0)
        assert pool.warmed == 1, "the first request starts the workers"
        await client.aclose()
        assert pool.closed
    asyncio.run(run())


def test_a_broken_pool_falls_back_to_in_process_conversion_but_a_bad_tile_stays_bad(fake_crunch):
    tile, _ = legacy_tile([crn_header(16, 16)])
    broken = FakePool(fail=EOFError("worker exited"))
    client = VWorldClient(None, "", public_tiles_only=True, texture_workers=broken,
                          transport=httpx.MockTransport(lambda _: httpx.Response(200, content=tile)))
    async def run():
        content, _ = await client.tiles3d("a.b3dm", codec="bc")
        assert content == modernize_b3dm(tile, codec="bc") and len(broken.calls) == 1
        await client.aclose()
    asyncio.run(run())
    refused = FakePool(fail=TextureConversionError("ValueError: Invalid b3dm"))
    client = VWorldClient(None, "", public_tiles_only=True, texture_workers=refused,
                          transport=httpx.MockTransport(lambda _: httpx.Response(200, content=tile)))
    async def failing():
        with pytest.raises(RuntimeError):
            await client.tiles3d("b.b3dm", codec="bc")
        await client.aclose()
    asyncio.run(failing())


# ----------------------------------------------------------- worker processes
def test_worker_process_round_trip_reuse_errors_and_replacement():
    pool = TextureWorkerPool(1)
    try:
        plain = make_tile()  # no CRN images: returned unchanged
        assert pool.convert(plain, codec="bc") == plain
        with pytest.raises(TextureConversionError, match="Invalid b3dm"):
            pool.convert(b"not a tile", codec="webp")
        assert pool.convert(plain) == plain and pool._created == 1, "a conversion error does not cost the worker"
        worker = pool._idle.get_nowait()
        pool._idle.put(worker)
        worker.process.stdin.write(b"BAD!" + bytes(6))  # a worker that exits on a protocol error
        worker.process.stdin.flush()
        worker.process.wait(timeout=30)
        with pytest.raises((OSError, EOFError)):
            pool.convert(plain)
        assert pool._created == 0 and pool.failures == 1
        assert pool.convert(plain) == plain and pool._created == 1, "a dead worker is replaced on demand"
    finally:
        pool.close()


def test_a_worker_relays_documents_exactly_as_the_server_would():
    from communication.external.vworld import SPLIT_MIN_SUBTREE, relay_documents
    leaves = [{"boundingVolume": {"region": [0, 0, .01, .01, 0, 10]}, "geometricError": 0, "content": {"uri": f"B_4_{i}.b3dm"}}
              for i in range(SPLIT_MIN_SUBTREE)]
    raw = json.dumps({"asset": {"version": "0.0"}, "geometricError": 80, "root": {
        "boundingVolume": {"region": [0, 0, 1, 1, 0, 10]}, "geometricError": 80, "refine": "REPLACE", "children": [
            {"boundingVolume": {"region": [0, 0, .1, .1, 0, 10]}, "geometricError": 40, "content": {"uri": "B_0.b3dm"},
             "children": leaves}]}}).encode()
    pool = TextureWorkerPool(1)
    try:
        for codec in ("bc", "webp"):
            assert pool.relay_documents(raw, "Seoul/$S_1_from_tileset.json", codec) == \
                relay_documents(raw, "Seoul/$S_1_from_tileset.json", codec)
        with pytest.raises(TextureConversionError):
            pool.relay_documents(b"{not json", "Seoul/x.json", "bc")
        assert pool.convert(make_tile()) == make_tile() and pool._created == 1, "the same worker still converts tiles"
    finally:
        pool.close()


def test_a_caller_waiting_for_a_busy_pool_is_not_stranded_when_the_busy_worker_dies():
    import threading
    pool = TextureWorkerPool(1)
    try:
        plain = make_tile()
        assert pool.convert(plain) == plain
        worker = pool._idle.get_nowait()  # hold the only worker as if busy
        results = []
        waiting = threading.Thread(target=lambda: results.append(pool.convert(plain)))
        waiting.start()
        waiting.join(1.0)
        assert waiting.is_alive(), "the pool has one worker and it is taken"
        with pool._lock:  # it dies while busy: never handed back
            pool._created -= 1
        worker.close()
        waiting.join(30)
        assert not waiting.is_alive() and results == [plain], "a replacement serves the waiting caller"
    finally:
        pool.close()
