"""Adapt V-World legacy CRN/technique materials to modern glTF in memory.

No geometry, georeferencing or LOD is changed. Texture2DDecoder (MIT, its
Crunch codec public domain) unpacks CRN; Pillow makes a bounded WebP atlas.
Cesium no longer reads compressedImage3DTiles.crunch and otherwise displays
the source's one-pixel white placeholder. Two conversion slots are owned by
the caller, outside the event loop. Nothing is written to disk.

Three codecs are produced. ``webp`` decodes every atlas to pixels and re-encodes
a bounded WebP (any browser). ``bc`` keeps the texture GPU-compressed: a CRN
atlas IS a crunched BC1/BC3 (DXT1/DXT5) texture, so unpacking it yields the
provider's own blocks, which are wrapped as one-level KTX2 images and uploaded
by the browser as S3TC textures without an image decode. Where a tile's
budget requires a smaller atlas, it is reduced by a power of two and encoded
to BC again. Only browsers with S3TC ask for ``bc`` (see
vworld_compressed_textures.js); the KTX2 files are not Basis-supercompressed
and are understood only by that page adapter. ``astc`` encodes the same
Lanczos samples as WebP directly into 4x4 LDR blocks in the worker. The
phone uploads these blocks without decoding or transcoding them.

Both GPU forms then leave as one picture and one mesh a tile (vworld_join). A
saved tile of either form is a source too: of itself while its meshes are still
apart, and of the forms for other devices.
"""
import io
import json
import math
import struct
import threading
from importlib.util import find_spec

MAX_ATLAS_EDGE = 1024
MAX_SOURCE_PIXELS = 4096 * 4096
MAX_ATLASES = 256
MAX_TILE_TEXTURE_PIXELS = 4 * 1024 * 1024
MAX_OVERVIEW_TEXTURE_PIXELS = 256 * 1024
MAX_TILE_SOURCE_PIXELS = 512 * 1024 * 1024
# Block-compressed textures cost 4 bits (BC1) per texel on the GPU instead of
# 32. A leaf keeps the provider's own blocks untouched (no decode, no
# re-encode: a few milliseconds per tile): its native facade resolution costs
# about half the VRAM of the 1024-px RGBA atlases it replaces. A parent with
# finer children is drawn from far away, so its atlases are reduced to 1 Mi
# texels per tile (0.5 MiB), four times the old 256 Ki-texel overview at half
# its VRAM.
BC_TILE_TEXTURE_PIXELS = 16 * 1024 * 1024
BC_OVERVIEW_TEXTURE_PIXELS = 1024 * 1024
CODECS = ("webp", "bc", "astc")  # Append only: the worker uses these indices.
# No native library or CPU probing on the dashboard's event loop.
ASTC_INSTALLED = find_spec('astc_encoder') is not None and find_spec('archspec') is not None

KTX2_IDENTIFIER = b"\xabKTX 20\xbb\r\n\x1a\n"
VK_FORMAT_BC1_RGB_UNORM_BLOCK = 131
VK_FORMAT_BC3_UNORM_BLOCK = 137
VK_FORMAT_ASTC_4X4_UNORM_BLOCK = 157
# Khronos Data Format: colour models and the BC3 alpha channel id.
_DF_MODEL_BC1A, _DF_MODEL_BC3 = 128, 130
_DF_CHANNEL_BC3_ALPHA = 15
_DF_MODEL_ASTC = 162


def atlas_dimensions(data):
    if len(data) < 74 or data[:2] != b"Hx":
        raise ValueError("Invalid CRN header")
    width, height = struct.unpack_from(">HH", data, 12)
    if not width or not height or width * height > MAX_SOURCE_PIXELS or data[17] != 1 or data[18] not in (0, 2):
        raise ValueError("Unsupported or oversized CRN atlas")
    return width, height


def decode_atlas(data, max_edge=MAX_ATLAS_EDGE):
    width, height = atlas_dimensions(data)
    import texture2ddecoder
    blocks = texture2ddecoder.unpack_crunch(data)
    return _webp(blocks, width, height, data[18] == 2, max_edge)


def _atlas_image(blocks, width, height, alpha, max_edge):
    import texture2ddecoder
    from PIL import Image
    block_bytes = 16 if alpha else 8
    if len(blocks) != ((width + 3) // 4) * ((height + 3) // 4) * block_bytes:
        raise ValueError("Invalid CRN block size")
    decode = texture2ddecoder.decode_bc3 if alpha else texture2ddecoder.decode_bc1
    pixels = decode(blocks, width, height)
    image = Image.frombytes("RGBA", (width, height), pixels, "raw", "BGRA")
    if not alpha:
        image = image.convert("RGB")
    image.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    return image


def _webp(blocks, width, height, alpha, max_edge):
    return _encode_webp(_atlas_image(blocks, width, height, alpha, max_edge))


def _encode_webp(image):
    output = io.BytesIO()
    image.save(output, "WEBP", quality=90, method=0)
    return output.getvalue()


def _saved_blocks(data):
    """Only the one-level BC1/BC3 container emitted by ktx2_bc below."""
    if len(data) < 104 or not data.startswith(KTX2_IDENTIFIER):
        raise ValueError("Missing saved BC atlas")
    kind, unit, width, height, depth, layers, faces, levels, scheme = struct.unpack_from('<9I', data, 12)
    if (kind not in (VK_FORMAT_BC1_RGB_UNORM_BLOCK, VK_FORMAT_BC3_UNORM_BLOCK)
            or (unit, depth, layers, faces, levels, scheme) != (1, 0, 0, 1, 1, 0)
            or not width or not height or width % 4 or height % 4 or width * height > MAX_SOURCE_PIXELS):
        raise ValueError("Unsupported saved BC atlas")
    offset, size, raw = struct.unpack_from('<3Q', data, 80)
    alpha = kind == VK_FORMAT_BC3_UNORM_BLOCK
    if offset < 104 or offset + size != len(data) or raw != size or size != width * height // (1 if alpha else 2):
        raise ValueError("Invalid saved BC level")
    return (data[offset:], alpha), width, height


def _saved_as_astc(glb, length, doc, saved):
    """Whether a saved tile holds the phone's own blocks."""
    starts = (28 + length + doc["bufferViews"][image["bufferView"]].get("byteOffset", 0) for _, image in saved)
    return any(glb[start:start + 12] == KTX2_IDENTIFIER
               and glb[start + 12:start + 16] == struct.pack("<I", VK_FORMAT_ASTC_4X4_UNORM_BLOCK) for start in starts)


# ------------------------------------------------------------ BC (S3TC) codec
def crn_blocks(data):
    """The provider's own level-0 BC1/BC3 blocks of a CRN atlas."""
    width, height = atlas_dimensions(data)
    import texture2ddecoder
    blocks = texture2ddecoder.unpack_crunch(data)
    if len(blocks) != ((width + 3) // 4) * ((height + 3) // 4) * (8 if data[18] == 0 else 16):
        raise ValueError("Invalid CRN block size")
    return blocks


def ktx2_bc(blocks, width, height, alpha=False):
    """A one-level, uncompressed-container KTX2 holding BC1 or BC3 blocks.

    Spec layout (identifier, header, index, level index, Basic DFD, data); the
    level data is aligned to the block size. No supercompression, no KVD.
    """
    block_bytes = 16 if alpha else 8
    if width % 4 or height % 4 or len(blocks) != (width // 4) * (height // 4) * block_bytes:
        raise ValueError("BC data does not match the texture size")
    samples = ([(0, 63, _DF_CHANNEL_BC3_ALPHA), (64, 63, 0)] if alpha else [(0, 63, 0)])
    return _ktx2(blocks, width, height, block_bytes, samples,
                 VK_FORMAT_BC3_UNORM_BLOCK if alpha else VK_FORMAT_BC1_RGB_UNORM_BLOCK,
                 _DF_MODEL_BC3 if alpha else _DF_MODEL_BC1A)


def _ktx2(blocks, width, height, block_bytes, samples, vk_format, model):
    """One level of 4x4 blocks, BT.709 primaries, linear UNORM storage."""
    block_size = 24 + 16 * len(samples)
    dfd = struct.pack("<I", 4 + block_size) + struct.pack("<IHH", 0, 2, block_size)
    dfd += struct.pack("<4B", model, 1, 1, 0)
    dfd += struct.pack("<4B", 3, 3, 0, 0) + struct.pack("<8B", block_bytes, 0, 0, 0, 0, 0, 0, 0)
    for offset, length, channel in samples:
        dfd += struct.pack("<HBB4BII", offset, length, channel, 0, 0, 0, 0, 0, 0xFFFFFFFF)
    header_length = 12 + 36 + 32 + 24
    dfd_offset = header_length
    data_offset = dfd_offset + len(dfd)
    data_offset += -data_offset % block_bytes
    head = (KTX2_IDENTIFIER
            + struct.pack("<9I", vk_format, 1, width, height, 0, 0, 1, 1, 0)
            + struct.pack("<4I2Q", dfd_offset, len(dfd), 0, 0, 0, 0)
            + struct.pack("<3Q", data_offset, len(blocks), len(blocks)))
    padding = b"\0" * (data_offset - header_length - len(dfd))
    return head + dfd + padding + bytes(blocks)


# Each conversion process has one job in progress. The in-process fallback
# may run on several threads and the native compressor is not reentrant.
_astc = threading.local()


def _astc_ktx2(image):
    import astc_encoder as ac
    width, height = image.size
    rgba = image if image.mode == "RGBA" else image.convert("RGBA")
    try:
        if not hasattr(_astc, 'context'):
            config = ac.ASTCConfig(ac.ASTCProfile.LDR, 4, 4, quality=ac.ASTCQualityPreset.FASTEST)
            _astc.swizzle = ac.ASTCSwizzle.from_str("RGBA")
            _astc.context = ac.ASTCContext(config, threads=1)
        source = ac.ASTCImage(ac.ASTCType.U8, width, height, data=rgba.tobytes())
        blocks = _astc.context.compress(source, _astc.swizzle)
    except ac.ASTCError as error:
        raise RuntimeError('ASTC compression failed') from error
    if len(blocks) != ((width + 3) // 4) * ((height + 3) // 4) * 16:
        raise ValueError("Invalid ASTC block count")
    return _ktx2(blocks, width, height, 16, [(0, 127, 0)], VK_FORMAT_ASTC_4X4_UNORM_BLOCK, _DF_MODEL_ASTC)


def reduced_bc(data, factor):
    """(blocks, width, height, alpha) of a CRN atlas box-reduced by a power of
    two and encoded to BC again (Pillow's BCn encoder)."""
    import texture2ddecoder
    from PIL import Image
    width, height = atlas_dimensions(data)
    alpha = data[18] == 2
    decode = texture2ddecoder.decode_bc3 if alpha else texture2ddecoder.decode_bc1
    # BGRX reads the decoder's BGRA straight into RGB: no RGBA copy to convert.
    image = Image.frombytes("RGBA" if alpha else "RGB", (width, height), decode(crn_blocks(data), width, height),
                            "raw", "BGRA" if alpha else "BGRX").reduce(factor)
    output = io.BytesIO()
    image.save(output, "DDS", pixel_format="DXT5" if alpha else "DXT1")
    encoded = output.getvalue()
    size = (image.width // 4) * (image.height // 4) * (16 if alpha else 8)
    if encoded[:4] != b"DDS " or len(encoded) < 128 + size:
        raise ValueError("BC encoder produced an unexpected container")
    return encoded[len(encoded) - size:], image.width, image.height, alpha


def _bc_factors(atlases, budget):
    """Power-of-two reduction per atlas so the tile fits `budget` texels.
    Every reduced edge stays a multiple of four (S3TC's block size)."""
    pixels = sum(w * h for _, _, w, h in atlases)
    wanted = 1
    while pixels / (wanted * wanted) > budget:
        wanted *= 2
    factors = []
    for _, _, width, height in atlases:
        factor = 1
        while (factor < wanted and width % (factor * 8) == 0 and height % (factor * 8) == 0):
            factor *= 2
        factors.append(factor)
    return factors


def _atlas_to_ktx2(crn, factor):
    width, height = atlas_dimensions(crn)
    alpha = crn[18] == 2
    if factor == 1:
        return ktx2_bc(crn_blocks(crn), width, height, alpha)
    blocks, width, height, alpha = reduced_bc(crn, factor)
    return ktx2_bc(blocks, width, height, alpha)


# ------------------------------------------------------------------- b3dm
def _joined(content):
    """One picture and one mesh where the tile allows it (vworld_join)."""
    try:
        from communication.external.vworld_join import join_b3dm
        return join_b3dm(content)
    except Exception:
        return content  # A layout nobody foresaw is shown as the provider cut it.


def _apart(content):
    """A saved tile as it was before its meshes were joined."""
    if b'"aerodtPieces"' not in content:
        return content
    from communication.external.vworld_join import split_b3dm
    return split_b3dm(content)


def modernize_b3dm(content, *, decoder=decode_atlas, overview=False, codec="webp"):
    if codec not in CODECS:
        raise ValueError("Unknown texture codec")
    if codec == "webp":
        return _modern_b3dm(_apart(content), decoder, overview, codec)
    if codec == "astc":
        content = _apart(content)
    return _joined(_modern_b3dm(content, decoder, overview, codec))


def _modern_b3dm(content, decoder, overview, codec):
    if len(content) < 28 or content[:4] != b"b3dm":
        raise ValueError("Invalid b3dm")
    header = list(struct.unpack_from("<7I", content))
    offset = 28 + sum(header[3:])
    if header[1] != 1 or header[2] != len(content) or offset + 28 > len(content):
        raise ValueError("Invalid b3dm lengths")
    glb = content[offset:]
    if glb[:4] != b"glTF" or struct.unpack_from("<I", glb, 4)[0] != 2:
        raise ValueError("Unsupported glTF version")
    length, kind = struct.unpack_from("<II", glb, 12)
    if kind != 0x4E4F534A or 28 + length > len(glb):
        raise ValueError("Invalid glTF JSON")
    doc = json.loads(glb[20:20 + length])
    images = doc.get("images", [])
    legacy = [(i, image.get("extras", {}).get("compressedImage3DTiles", {}).get("crunch")) for i, image in enumerate(images)]
    legacy = [(i, info) for i, info in legacy if info]
    # A non-S3TC device can reuse the stored facade blocks. The same
    # WebP texture budget, renderer, geometry and material bindings apply.
    saved = not legacy and codec in ('webp', 'astc')
    if saved:
        legacy = [(i, image) for i, image in enumerate(images) if image.get('mimeType') == 'image/ktx2']
        if codec == 'astc' and _saved_as_astc(glb, length, doc, legacy):
            return content  # Its pictures are what this phone needs already.
    if not legacy:
        return content
    if len(legacy) > MAX_ATLASES:
        raise ValueError("Too many CRN atlases")
    binary_length, binary_kind = struct.unpack_from("<II", glb, 20 + length)
    if binary_kind != 0x004E4942 or 28 + length + binary_length > len(glb):
        raise ValueError("Invalid glTF binary")
    binary = glb[28 + length:28 + length + binary_length]
    views = doc.get("bufferViews", [])
    replacements = {}
    atlases = []
    for index, info in legacy:
        view_index = info["bufferView"]
        view = views[view_index]
        start, size = view.get("byteOffset", 0), view["byteLength"]
        if start < 0 or size < 0 or start + size > len(binary):
            raise ValueError("Invalid CRN buffer view")
        crn = binary[start:start + size]
        if saved:
            crn, width, height = _saved_blocks(crn)
        else:
            width, height = atlas_dimensions(crn)
        atlases.append((view_index, crn, width, height))
        images[index] = {"bufferView": view_index, "mimeType": "image/webp"}
    pixels = sum(w * h for _, _, w, h in atlases)
    if pixels > MAX_TILE_SOURCE_PIXELS:
        raise ValueError("Tile exceeds source texture budget")
    compressed = set()
    if codec == "bc":
        budget = BC_OVERVIEW_TEXTURE_PIXELS if overview else BC_TILE_TEXTURE_PIXELS
        for (index, _), (view_index, crn, width, height), factor in zip(legacy, atlases, _bc_factors(atlases, budget)):
            # S3TC needs whole 4x4 blocks; an odd-sized atlas keeps the WebP path.
            if width % 4 == 0 and height % 4 == 0:
                replacements[view_index] = _atlas_to_ktx2(crn, factor)
                images[index] = {"bufferView": view_index, "mimeType": "image/ktx2"}
                compressed.add(index)
    budget = MAX_OVERVIEW_TEXTURE_PIXELS if overview else MAX_TILE_TEXTURE_PIXELS
    remaining = [(i, v, c, w, h) for (i, _), (v, c, w, h) in zip(legacy, atlases) if i not in compressed]
    scale = min(1.0, math.sqrt(budget / max(1, sum(w * h for _, _, _, w, h in remaining))))
    # A coarse parent may hold over 100 atlases. Budget the WHOLE tile, not
    # merely each image: otherwise one parent alone consumes 500 MB of VRAM.
    # Native near-field child tiles have fewer atlases and retain more detail.
    for index, view_index, crn, width, height in remaining:
        edge = max(16, min(256 if overview else MAX_ATLAS_EDGE, int(max(width, height) * scale)))
        if codec == "astc":
            blocks, alpha = crn if saved else (crn_blocks(crn), crn[18] == 2)
            image = _atlas_image(blocks, width, height, alpha, edge)
            try:
                replacements[view_index] = _astc_ktx2(image)
            except (ImportError, OSError, RuntimeError, ValueError):
                # A failed native encoder must not leave a hole in the city.
                # Keep this atlas' WebP binding, including in a mixed tile.
                replacements[view_index] = _encode_webp(image)
            else:
                images[index]["mimeType"] = "image/ktx2"
                compressed.add(index)
        else:
            replacements[view_index] = (_webp(crn[0], width, height, crn[1], edge)
                                        if saved else decoder(crn, max_edge=edge))
    # Compact all buffer views, preserving their indices and geometry bytes.
    packed = bytearray()
    for index, view in enumerate(views):
        start, size = view.get("byteOffset", 0), view["byteLength"]
        if view.get("buffer", 0) != 0 or start < 0 or start + size > len(binary):
            raise ValueError("Invalid buffer view")
        packed.extend(b"\0" * (-len(packed) % 4))
        data = replacements.get(index, binary[start:start + size])
        view.update(buffer=0, byteOffset=len(packed), byteLength=len(data))
        packed.extend(data)
    packed.extend(b"\0" * (-len(packed) % 4))
    doc["buffers"] = [{"byteLength": len(packed)}]
    for texture in doc.get("textures", []):
        source = texture.get("source")
        if saved:
            basis = texture.get('extensions', {}).pop('KHR_texture_basisu', None)
            if basis is not None:
                source = basis['source']
        if any(source == i for i, _ in legacy):
            extension = "KHR_texture_basisu" if source in compressed else "EXT_texture_webp"
            texture.setdefault("extensions", {})[extension] = {"source": source}
            texture.pop("source", None)
    for material in doc.get("materials", []):
        extension = material.get("extensions", {}).pop("KHR_techniques_webgl", None)
        diffuse = (extension or {}).get("values", {}).get("u_diffuse")
        if isinstance(diffuse, dict) and "index" in diffuse:
            material["pbrMetallicRoughness"] = {"baseColorTexture": diffuse, "metallicFactor": 0, "roughnessFactor": 1}
            # Aerial facade photography has baked lighting, not PBR maps.
            material.setdefault("extensions", {})["KHR_materials_unlit"] = {}
    doc.get("extensions", {}).pop("KHR_techniques_webgl", None)
    image_extensions = (["KHR_texture_basisu"] if compressed else []) + (["EXT_texture_webp"] if len(compressed) < len(legacy) else [])
    for key in ("extensionsUsed", "extensionsRequired"):
        values = [v for v in doc.get(key, []) if v != "KHR_techniques_webgl"
                  and not (saved and not compressed and v == 'KHR_texture_basisu')]
        doc[key] = list(dict.fromkeys(values + image_extensions + (["KHR_materials_unlit"] if key == "extensionsUsed" else [])))
    encoded = json.dumps(doc, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    glb_length = 28 + len(encoded) + len(packed)
    glb = (struct.pack("<5I", 0x46546C67, 2, glb_length, len(encoded), 0x4E4F534A) + encoded
           + struct.pack("<2I", len(packed), 0x004E4942) + packed)
    header[2] = offset + len(glb)
    return struct.pack("<7I", *header) + content[28:offset] + glb
