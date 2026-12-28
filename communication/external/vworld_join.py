"""One picture and one draw for a photo tile of the city.

The provider cuts a block of houses into one mesh per facade picture: 2.7
pieces a tile on average, up to 94 over a dense district. The browser makes a
texture, a vertex array and a draw of every piece, in one step when the tile
arrives and again in every frame. More than half of those pictures is atlas that
no triangle uses, and a graphics card stores it all the same.

This runs after the texture conversion, on the GPU-ready form (BC or ASTC,
4x4 blocks in a one-level KTX2). It finds the parts of each picture the
triangles use, copies those blocks into one picture and rewrites the picture
coordinates; the meshes that share it become one draw. Blocks are copied
whole, never decoded or encoded: the texels a visitor sees are the same bytes.

* The page filters these textures linearly between the four nearest texels.
  They have one level (no mipmaps) and repeat at their edges. Every copied part
  carries at least one more block on each side, taken round the edge where it
  lies on one, so a sample never reaches its neighbour in the joined picture.
* Picture coordinates stay 16-bit: at most 1/32 texel off in a picture 4096
  wide. Positions move into one 16-bit box for the tile: 4 mm off over 500 m;
  a box that could move a corner by 2 cm is written as floats instead.
* A facade may repeat its picture: its triangles are moved back onto it by whole
  pictures, and what reaches over an edge is cut round it. In the centre of Seoul
  that is every fifth mesh, mostly for a handful of triangles.
* A mesh stays as it came when it repeats its picture so often that writing it out
  costs more than its draw, when it has no such picture, or a layout not known here.
* Building numbers (_BATCHID) and the table they point into stay, for the
  phone and WebP forms are made from the saved desktop form. What was cut from
  where is written beside each picture, so split_b3dm can lay it out again.

Pure functions of the bytes; a tile this module cannot improve or does not
understand comes back unchanged.
"""
import json
import math
import struct

import numpy as np

from communication.external.vworld_texture import (
    KTX2_IDENTIFIER, VK_FORMAT_ASTC_4X4_UNORM_BLOCK, VK_FORMAT_BC1_RGB_UNORM_BLOCK, VK_FORMAT_BC3_UNORM_BLOCK)

# Every graphics card and phone that runs the map takes a side of 4096.
MAX_SIDE_BLOCKS = 1024
MAX_POSITION_ERROR_M = .02
# Parts of one picture: more would cost more margin and copying than they save.
MAX_PARTS = 48
GRID = 96
# What a draw less may cost in picture: 128 KiB of BC1. Twenty copies of a tile of 21 meshes
# took 2 to 4 ms of main thread in every frame on a fast desktop, joined 0.5 ms.
DRAW_BLOCKS = 16384
BLOCK_BYTES = {VK_FORMAT_BC1_RGB_UNORM_BLOCK: 8, VK_FORMAT_BC3_UNORM_BLOCK: 16, VK_FORMAT_ASTC_4X4_UNORM_BLOCK: 16}
PIECES = "aerodtPieces"
CLAMP_TO_EDGE = 33071
_KEYS = {"asset", "accessors", "buffers", "bufferViews", "extensions", "extensionsRequired", "extensionsUsed", "images",
         "materials", "meshes", "nodes", "samplers", "scene", "scenes", "textures"}
_DTYPES = {5121: np.dtype(np.uint8), 5123: np.dtype("<u2"), 5125: np.dtype("<u4"), 5126: np.dtype("<f4")}
_WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}


# ---------------------------------------------------------------- container
def _open(content):
    header = struct.unpack_from("<7I", content)
    offset = 28 + sum(header[3:])
    if content[:4] != b"b3dm" or header[2] != len(content) or content[offset:offset + 4] != b"glTF":
        raise ValueError("Invalid b3dm")
    length = struct.unpack_from("<I", content, offset + 12)[0]
    start = offset + 20 + length
    doc = json.loads(content[offset + 20:start])
    size, kind = struct.unpack_from("<2I", content, start)
    if kind != 0x004E4942 or start + 8 + size > len(content):
        raise ValueError("Invalid glTF binary")
    return content[:offset], doc, memoryview(content)[start + 8:start + 8 + size]


def _close(head, doc, packed):
    packed.extend(b"\0" * (-len(packed) % 4))
    doc["buffers"] = [{"byteLength": len(packed)}]
    encoded = json.dumps(doc, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    size = 28 + len(encoded) + len(packed)
    return b"".join((head[:8], struct.pack("<I", len(head) + size), head[12:],
                     struct.pack("<5I", 0x46546C67, 2, size, len(encoded), 0x4E4F534A), encoded,
                     struct.pack("<2I", len(packed), 0x004E4942), packed))


def _view(doc, binary, index):
    view = doc["bufferViews"][index]
    start, size = view.get("byteOffset", 0), view["byteLength"]
    if view.get("buffer", 0) != 0 or start < 0 or size < 0 or start + size > len(binary):
        raise ValueError("Invalid buffer view")
    return binary[start:start + size]


def _array(doc, binary, index):
    """An accessor as rows of numbers, tightly packed or interleaved."""
    accessor = doc["accessors"][index]
    if "sparse" in accessor:
        raise ValueError("Unsupported accessor")
    kind, width, count = _DTYPES[accessor["componentType"]], _WIDTH[accessor["type"]], accessor["count"]
    data = _view(doc, binary, accessor["bufferView"])
    start, row = accessor.get("byteOffset", 0), kind.itemsize * width
    stride = doc["bufferViews"][accessor["bufferView"]].get("byteStride") or row
    if start < 0 or count < 1 or stride < row or start + stride * (count - 1) + row > len(data):
        raise ValueError("Invalid accessor")
    if stride == row:
        return np.frombuffer(data, kind, count * width, start).reshape(count, width)
    raw = np.frombuffer(data, np.uint8, stride * (count - 1) + row, start)
    return np.lib.stride_tricks.as_strided(raw, (count, row), (stride, 1)).copy().view(kind)


def _picture(data):
    """(format, blocks[rows, columns, words], width, height) of a one-level KTX2."""
    if bytes(data[:12]) != KTX2_IDENTIFIER:
        raise ValueError("Not a block texture")
    form, unit, width, height, depth, layers, faces, levels, scheme = struct.unpack_from("<9I", data, 12)
    offset, size, _ = struct.unpack_from("<3Q", data, 80)
    unit_bytes = BLOCK_BYTES[form]
    columns, rows = (width + 3) // 4, (height + 3) // 4
    if (unit, depth, layers, faces, levels, scheme) != (1, 0, 0, 1, 1, 0) or size != columns * rows * unit_bytes:
        raise ValueError("Unsupported block texture")
    return form, np.frombuffer(data, "<u8", size // 8, offset).reshape(rows, columns, unit_bytes // 8), width, height


def _ktx2(form, blocks, width=None, height=None):
    from communication.external.vworld_texture import _DF_MODEL_ASTC, _ktx2 as wrap, ktx2_bc
    width, height = width or blocks.shape[1] * 4, height or blocks.shape[0] * 4
    if form == VK_FORMAT_ASTC_4X4_UNORM_BLOCK:
        return wrap(blocks.tobytes(), width, height, 16, [(0, 127, 0)], form, _DF_MODEL_ASTC)
    return ktx2_bc(blocks.tobytes(), width, height, form == VK_FORMAT_BC3_UNORM_BLOCK)


# ------------------------------------------------------- which blocks are used
def _labels(mask):
    """Number the connected cells of a small grid, by runs of whole rows."""
    labels = np.full(mask.shape, -1, np.int32)
    parent = []

    def root(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    edges = np.diff(np.pad(mask.view(np.int8), ((0, 0), (1, 1))), axis=1)
    rows, starts = np.nonzero(edges == 1)
    ends = np.nonzero(edges == -1)[1]
    above, here, last = [], [], -1
    for row, start, end in zip(rows.tolist(), starts.tolist(), ends.tolist()):
        if row != last:
            above, here, last = here if row == last + 1 else [], [], row
        number = None
        for other_start, other_end, other in above:
            if other_start < end and start < other_end:
                other = root(other)
                if number is None:
                    number = other
                elif number != other:
                    parent[max(number, other)] = number = min(number, other)
        if number is None:
            number = len(parent)
            parent.append(number)
        here.append((start, end, number))
        labels[row, start:end] = number
    if parent:
        roots = np.array([root(index) for index in range(len(parent))], np.int32)
        labels[mask] = roots[labels[mask]]
    return labels


def _join_rects(rects):
    """Parts that together need no more room than their common box become one."""
    rects = [list(rect) for rect in rects]
    owner = list(range(len(rects)))
    alive = list(range(len(rects)))
    while len(alive) > 1:
        box = np.array([rects[i] for i in alive])
        area = (box[:, 2] - box[:, 0] + 2) * (box[:, 3] - box[:, 1] + 2)
        both = ((np.maximum(box[:, None, 2], box[None, :, 2]) - np.minimum(box[:, None, 0], box[None, :, 0]) + 2)
                * (np.maximum(box[:, None, 3], box[None, :, 3]) - np.minimum(box[:, None, 1], box[None, :, 1]) + 2))
        extra = both - area[:, None] - area[None, :]
        np.fill_diagonal(extra, np.iinfo(extra.dtype).max)
        best = int(extra.argmin())
        if extra.flat[best] > 0:
            break
        a, b = alive[best // len(alive)], alive[best % len(alive)]
        rects[a] = [min(rects[a][0], rects[b][0]), min(rects[a][1], rects[b][1]),
                    max(rects[a][2], rects[b][2]), max(rects[a][3], rects[b][3])]
        alive.remove(b)
        owner = [a if value == b else value for value in owner]
    order = {value: number for number, value in enumerate(alive)}
    return [rects[i] for i in alive], np.array([order[value] for value in owner])


def used_parts(points, triangles, columns, rows):
    """(rects, part of each vertex): boxes of blocks (x0, y0, x1, y1), ends
    excluded, that hold every texel a sample inside the triangles can read.

    `points` are picture coordinates in texels. A box reaches a whole texel
    past its triangles (linear filtering needs half of one); the margin comes
    on top of that when it is copied.
    """
    a, b, c = (points[triangles[:, corner]] for corner in range(3))
    low = np.floor((np.minimum(np.minimum(a, b), c) - 1) / 4).astype(np.int64)
    high = np.floor((np.maximum(np.maximum(a, b), c) + 1) / 4).astype(np.int64) + 1
    whole = [*low.min(0).tolist(), *high.max(0).tolist()]
    columns, rows = max(columns, whole[2]), max(rows, whole[3])
    single = [whole], np.zeros(len(points), np.int64)
    if len(triangles) < 2 or max(columns, rows) < 16:
        return single
    # Marking boxes on a coarse grid joins everything that lies closer than its
    # margins would, and costs the same for twenty triangles or a hundred thousand.
    cell = max(1, -(-max(columns, rows) // GRID))
    wide, tall = columns // cell + 3, rows // cell + 3
    left, top = np.floor_divide(low, cell).T + 1
    right, bottom = np.floor_divide(high - 1, cell).T + 2
    steps = np.bincount(np.concatenate((top * wide + left, bottom * wide + right)), minlength=tall * wide + wide + 1)
    steps = steps - np.bincount(np.concatenate((top * wide + right, bottom * wide + left)), minlength=tall * wide + wide + 1)
    labels = _labels(steps[:tall * wide].reshape(tall, wide).cumsum(0).cumsum(1) > 0)
    part, compact = np.unique(labels[top, left], return_inverse=True)
    if not 1 < len(part) <= 4 * MAX_PARTS:
        return single
    boxes = np.empty((len(part), 4), np.int64)
    boxes[:, :2] = np.iinfo(np.int64).max
    boxes[:, 2:] = np.iinfo(np.int64).min
    np.minimum.at(boxes[:, 0], compact, low[:, 0])
    np.minimum.at(boxes[:, 1], compact, low[:, 1])
    np.maximum.at(boxes[:, 2], compact, high[:, 0])
    np.maximum.at(boxes[:, 3], compact, high[:, 1])
    rects, owner = _join_rects(boxes.tolist())
    room = sum((x1 - x0 + 2) * (y1 - y0 + 2) for x0, y0, x1, y1 in rects)
    if len(rects) > MAX_PARTS or room > .92 * (whole[2] - whole[0] + 2) * (whole[3] - whole[1] + 2):
        return single
    of_vertex = np.zeros(len(points), np.int64)
    of_vertex[triangles.ravel()] = np.repeat(owner[compact], 3)
    return rects, of_vertex


# ------------------------------------------------------------------ packing
def pack(sizes, limit=MAX_SIDE_BLOCKS):
    """(places, width, height) for rectangles on shelves, or None if they do
    not fit `limit`. A handful of widths are tried and the smallest picture wins."""
    order = sorted(range(len(sizes)), key=lambda i: (-sizes[i][1], -sizes[i][0]))
    widest = max(width for width, _ in sizes)
    side = math.sqrt(sum(width * height for width, height in sizes))
    best = None
    for share in (.5, .7, .85, 1, 1.1, 1.25, 1.5, 2):
        room = min(limit, max(widest, math.ceil(side * share)))
        shelves, places, height, width = [], [None] * len(sizes), 0, 0
        for index in order:
            w, h = sizes[index]
            # The fullest shelf that still takes it leaves the least over.
            shelf = min((shelf for shelf in shelves if shelf[1] + w <= room), key=lambda s: (s[2] - h, room - s[1]), default=None)
            if shelf is None:
                shelf = [height, 0, h]
                shelves.append(shelf)
                height += h
                if height > limit:
                    break
            places[index] = (shelf[1], shelf[0])
            shelf[1] += w
            width = max(width, shelf[1])
        else:
            if best is None or width * height < best[1] * best[2]:
                best = places, width, height
    return best


def _box(low, high, span):
    """The 16-bit box positions are counted in, the way the provider writes it."""
    return {"decodeMatrix": [span[0], 0.0, 0.0, 0.0, 0.0, span[1], 0.0, 0.0, 0.0, 0.0, span[2], 0.0, *low.tolist(), 1.0],
            "decodedMin": low.tolist(), "decodedMax": high.tolist()}


# --------------------------------------------------------------------- join
def _same(value):
    return json.dumps(value, sort_keys=True)


def _pieces(doc, binary):
    """Every mesh of the tile, with its picture where it can share one; None
    when the document is not laid out as the provider lays out photo tiles."""
    if set(doc) - _KEYS or len(doc.get("scenes", [])) != 1:
        return None
    nodes, tops = doc["nodes"], doc["scenes"][0].get("nodes", [])
    if len(tops) != 1 or set(nodes[tops[0]]) - {"children", "matrix"}:
        return None
    children = nodes[tops[0]].get("children", [])
    if (sorted([*children, tops[0]]) != list(range(len(nodes))) or any(set(nodes[i]) != {"mesh"} for i in children)
            or sorted(nodes[i]["mesh"] for i in children) != list(range(len(doc["meshes"])))):
        return None
    pieces = []
    for index in children:
        mesh = doc["meshes"][nodes[index]["mesh"]]
        if set(mesh) != {"primitives"} or len(mesh["primitives"]) != 1:
            return None
        primitive = mesh["primitives"][0]
        material = doc["materials"][primitive["material"]] if "material" in primitive else {}
        texture = material.get("pbrMetallicRoughness", {}).get("baseColorTexture", {}).get("index")
        pieces.append({"primitive": primitive, "material": material, "texture": texture})
    pictures = [piece["texture"] for piece in pieces if piece["texture"] is not None]
    if len(set(pictures)) != len(pictures):
        return None  # two meshes on one picture would each take a copy of it along
    for piece in pieces:
        _read_piece(doc, binary, piece)
    return pieces


def _read_piece(doc, binary, piece):
    """Fill in geometry and blocks of a mesh that may be joined, else nothing."""
    primitive, texture = piece["primitive"], piece["texture"]
    if (texture is None or set(primitive) - {"attributes", "indices", "material", "mode"} or primitive.get("mode", 4) != 4
            or set(primitive["attributes"]) != {"POSITION", "TEXCOORD_0", "_BATCHID"}
            or piece["material"]["pbrMetallicRoughness"]["baseColorTexture"].get("texCoord", 0) != 0):
        return
    source = doc["textures"][texture]
    if set(source) != {"sampler", "extensions"} or set(source["extensions"]) != {"KHR_texture_basisu"}:
        return
    number = source["extensions"]["KHR_texture_basisu"]["source"]
    image = doc["images"][number]
    shared = sum(other.get("extensions", {}).get("KHR_texture_basisu", {}).get("source") == number for other in doc["textures"])
    if image.get("mimeType") != "image/ktx2" or shared != 1 or PIECES in image.get("extras", {}):
        return
    sampler = doc["samplers"][source["sampler"]]
    if sampler.get("minFilter") not in (9728, 9729):
        return  # a sampler that wants smaller levels is not ours
    accessors = doc["accessors"]
    where, on, ids = (accessors[primitive["attributes"][name]] for name in ("POSITION", "TEXCOORD_0", "_BATCHID"))
    packing = where.get("extensions", {}).get("WEB3D_quantized_attributes")
    if (packing is None or where["componentType"] != 5123 or not where.get("normalized") or where["type"] != "VEC3"
            or on["type"] != "VEC2" or on.get("extensions") or (on["componentType"], bool(on.get("normalized"))) not in ((5123, True), (5126, False))
            or ids["type"] != "SCALAR" or ids["componentType"] not in (5121, 5123) or ids.get("normalized") or ids.get("extensions")):
        return
    matrix = packing["decodeMatrix"]
    if any(matrix[i] for i in (1, 2, 3, 4, 6, 7, 8, 9, 11)) or matrix[15] != 1 or not all(map(math.isfinite, matrix)):
        return
    points = _array(doc, binary, primitive["attributes"]["TEXCOORD_0"]).astype(np.float64)
    if on["componentType"] == 5123:
        points /= 65535
    triangles = _array(doc, binary, primitive["indices"])[:, 0].astype(np.int64)
    count = accessors[primitive["attributes"]["POSITION"]]["count"]
    if len(triangles) % 3 or triangles.max() >= count or len(points) != count or ids["count"] != count:
        return
    quantized, ids = (_array(doc, binary, primitive["attributes"][name]) for name in ("POSITION", "_BATCHID"))
    triangles = triangles.reshape(-1, 3)
    lost = ~np.isfinite(points)
    if lost.any():
        points, triangles, corners = _without_gaps(points, triangles, lost)
        quantized, ids = (np.concatenate((values, values[corners])) for values in (quantized, ids))
    form, blocks, width, height = _picture(_view(doc, binary, image["bufferView"]))
    # A float may miss the edge by its last digits; a facade that repeats goes far past it.
    if points.min() < -1e-5 or points.max() > 1 + 1e-5:
        moved = _onto_the_picture(points, triangles) if width % 4 == height % 4 == 0 else None
        if moved is None:
            return  # it repeats inside a block
        points, triangles, corners = moved
        quantized, ids = (np.concatenate((values, values[corners])) for values in (quantized, ids))
    scale, move = np.array([matrix[0], matrix[5], matrix[10]]), np.array(matrix[12:15])
    look = json.loads(json.dumps(piece["material"]))
    look["pbrMetallicRoughness"]["baseColorTexture"].pop("index")
    piece.update(form=form, blocks=blocks, width=width, height=height, points=points.clip(0, None) * (width, height),
                 triangles=triangles, quantized=quantized, scale=scale, move=move, ids=ids[:, 0],
                 group=(form, _same(look), _same(sampler)), look=look, sampler=sampler)


def _onto_the_picture(points, triangles):
    """Triangles that lie on a repeat of the picture, moved back by whole pictures.

    What still reaches over the right or lower edge is cut from beyond it, round
    the edge. Corners shared with triangles that move otherwise are doubled.
    """
    away = np.floor(points[triangles].min(1) + 1e-5)
    if np.abs(away).max() > 30000:
        return None
    moving = away.any(1)
    corners, away = triangles[moving].ravel().astype(np.int64), np.repeat(away[moving], 3, 0).astype(np.int64)
    _, first, number = np.unique((corners << 32) + ((away[:, 0] + 32768) << 16) + away[:, 1] + 32768, return_index=True, return_inverse=True)
    triangles = triangles.copy()
    triangles[moving] = len(points) + number.reshape(-1, 3)
    return np.concatenate((points, points[corners[first]] - away[first])), triangles, corners[first]


def _without_gaps(points, triangles, lost):
    """Some corners in the provider's float coordinates are not numbers (2 to 52 triangles
    in 26 of 796 meshes). A sampler takes that for zero over the whole triangle:
    those triangles get corners of their own that say zero."""
    broken = lost.any(1)[triangles].any(1)
    corners = triangles[broken].ravel()
    own = np.where(lost[corners].reshape(-1, 3, 2).any(1, keepdims=True), 0, points[corners].reshape(-1, 3, 2)).reshape(-1, 2)
    triangles = triangles.copy()
    triangles[broken] = len(points) + np.arange(len(corners)).reshape(-1, 3)
    return np.concatenate((np.where(lost, 0, points), own)), triangles, corners


def _pack(rects):
    sizes = [(x1 - x0 + 2, y1 - y0 + 2) for x0, y0, x1, y1 in rects]
    return pack(sizes) if max(max(size) for size in sizes) <= MAX_SIDE_BLOCKS else None


def _groups(pieces):
    """Lists of pieces for one picture each, with where every part goes."""
    waiting = {}
    for piece in pieces:
        if "blocks" not in piece:
            continue
        rows, columns = piece["blocks"].shape[:2]
        rects, part = used_parts(piece["points"], piece["triangles"], columns, rows)
        alone = _pack(rects)
        if len(rects) > 1:
            # A long low part and a tall narrow one leave more room between them than the box round both.
            low, high = np.min(rects, 0)[:2].tolist(), np.max(rects, 0)[2:].tolist()
            if alone is None or alone[1] * alone[2] >= (high[0] - low[0] + 2) * (high[1] - low[1] + 2):
                rects, part = [[*low, *high]], np.zeros(len(part), np.int64)
                alone = _pack(rects)
        # A picture that repeats many times is larger written out than the draw is worth.
        if alone is not None and alone[1] * alone[2] <= rows * columns + DRAW_BLOCKS:
            piece.update(rects=rects, part=part, room=alone[1] * alone[2])
            waiting.setdefault(piece["group"], []).append(piece)
    done, queue = [], list(waiting.values())
    while queue:
        members = queue.pop(0)
        packed = _pack([rect for piece in members for rect in piece["rects"]])
        if len(members) > 1 and (packed is None or packed[1] * packed[2] > sum(piece["room"] for piece in members) + DRAW_BLOCKS * (len(members) - 1)):
            # They do not fit one picture, or leave more of it empty than a draw is
            # worth: the largest goes by itself.
            largest = max(members, key=lambda piece: piece["room"])
            queue[:0] = [[largest], [piece for piece in members if piece is not largest]]
        else:
            done.append((members, *packed))
    return done


def _blank(blocks):
    """The block that fills the empty part of a provider's picture."""
    step = max(1, max(blocks.shape[:2]) // 32)
    few = blocks[::step, ::step]
    values, first, counts = np.unique(few[:, :, 0], return_index=True, return_counts=True)
    return few.reshape(-1, few.shape[2])[first[counts.argmax()]]


def _around(start, end, size, whole):
    # A picture repeats at its edge, so its margin there is the opposite edge. One
    # that does not end on a whole block cannot: its last block repeats the edge itself.
    line = np.arange(start, end)
    return line % size if whole else line.clip(0, size - 1)


def join_b3dm(content):
    """The tile with its pictures cut to what is used and its meshes joined."""
    head, doc, binary = _open(content)
    pieces = _pieces(doc, binary)
    groups = _groups(pieces) if pieces else []
    groups = [group for group in groups if _worth(*group)]
    if not groups:
        return content
    out, packed = _Writer(doc), bytearray()
    joined = {}
    for members, places, columns, rows in groups:
        primitive = _join(out, packed, members, places, columns, rows)
        for piece in members:
            joined[id(piece)] = primitive if piece is members[0] else None
    for piece in pieces:
        primitive = joined[id(piece)] if id(piece) in joined else out.keep(packed, doc, binary, piece)
        if primitive is not None:
            out.mesh(primitive)
    return _close(head, out.finish(doc), packed)


def _worth(members, places, columns, rows):
    before = sum(piece["blocks"].shape[0] * piece["blocks"].shape[1] for piece in members)
    # One mesh whose picture is nearly all used gains nothing and would only be rounded again.
    return len(members) > 1 or columns * rows <= .9 * before


def _join(out, packed, members, places, columns, rows):
    form = members[0]["form"]
    words = members[0]["blocks"].shape[2]
    picture = np.empty((rows, columns, words), "<u8")
    blanks = [_blank(piece["blocks"]) for piece in members]
    picture[:] = blanks[0]
    points, notes, number = [], [], 0
    for piece, blank in zip(members, blanks):
        tall, wide = piece["blocks"].shape[:2]
        shift, cuts = np.empty((len(piece["rects"]), 2)), []
        for index, (x0, y0, x1, y1) in enumerate(piece["rects"]):
            x, y = places[number]
            number += 1
            w, h = x1 - x0 + 2, y1 - y0 + 2
            if x0 > 0 and y0 > 0 and x1 < wide and y1 < tall:
                picture[y:y + h, x:x + w] = piece["blocks"][y0 - 1:y1 + 1, x0 - 1:x1 + 1]
            else:
                picture[y:y + h, x:x + w] = piece["blocks"][np.ix_(_around(y0 - 1, y1 + 1, tall, piece["height"] % 4 == 0),
                                                                   _around(x0 - 1, x1 + 1, wide, piece["width"] % 4 == 0))]
            shift[index] = (x + 1 - x0) * 4, (y + 1 - y0) * 4
            cuts.append([x, y, w, h, x0 - 1, y0 - 1])
        moved = shift[piece["part"]] if len(cuts) > 1 else shift[0]
        # A corner no triangle uses may lie anywhere: keep it on the picture.
        points.append(np.rint(((piece["points"] + moved) * (65535 / (columns * 4), 65535 / (rows * 4))).clip(0, 65535)).astype("<u2"))
        notes.append({"size": [piece["width"], piece["height"]], "blank": blank.tolist(), "cuts": cuts})
    coordinates = np.concatenate(points)
    counts = [len(piece["points"]) for piece in members]
    total = sum(counts)
    starts = np.cumsum([0, *counts])
    corners = np.concatenate([(piece["triangles"] + start).ravel() for piece, start in zip(members, starts)])
    lowest = np.min([piece["move"] + np.minimum(piece["scale"], 0) for piece in members], 0)
    highest = np.max([piece["move"] + np.maximum(piece["scale"], 0) for piece in members], 0)
    span = np.maximum(highest - lowest, 1e-6)
    if np.linalg.norm(span) / 65535 / 2 < MAX_POSITION_ERROR_M:
        where = np.concatenate([np.rint(piece["quantized"] * (piece["scale"] / span) + (piece["move"] - lowest) / span * 65535).clip(0, 65535).astype("<u2")
                                for piece in members])
        position = {"componentType": 5123, "normalized": True, "extensions": {"WEB3D_quantized_attributes": _box(lowest, highest, span)}}
    else:
        where = np.concatenate([(piece["quantized"] * (piece["scale"] / 65535) + piece["move"]).astype("<f4") for piece in members])
        position = {"componentType": 5126}
    position.update(count=total, type="VEC3", min=where.min(0).tolist(), max=where.max(0).tolist())
    ids = np.concatenate([piece["ids"].astype("<u2") for piece in members])
    image = out.image(packed, _ktx2(form, picture), {
        "mimeType": "image/ktx2", "extras": {PIECES: {"sampler": members[0]["sampler"], "pictures": notes}}})
    # The joined picture has margins of its own; at its outer edge nothing repeats.
    texture = out.texture(image, {**members[0]["sampler"], "wrapS": CLAMP_TO_EDGE, "wrapT": CLAMP_TO_EDGE})
    look = json.loads(json.dumps(members[0]["look"]))
    look["pbrMetallicRoughness"]["baseColorTexture"]["index"] = texture
    return out.primitive(packed, where, position, coordinates, ids, corners, look)


# -------------------------------------------------------------------- split
def split_b3dm(content):
    """A joined tile laid out again as one mesh per provider picture.

    For the forms of other devices, which reduce every picture by its own size:
    each gets its first size back, with the used blocks where they were and the
    provider's empty block elsewhere. The desktop form is all that is saved of a
    place first seen on a desktop, so a phone's needs no new download.
    """
    head, doc, binary = _open(content)
    pieces = _pieces(doc, binary)
    if pieces is None:
        return content
    out, packed = _Writer(doc), bytearray()
    for piece in pieces:
        texture = doc["textures"][piece["texture"]] if piece["texture"] is not None else {}
        number = texture.get("extensions", {}).get("KHR_texture_basisu", {}).get("source")
        notes = doc["images"][number].get("extras", {}).get(PIECES) if number is not None else None
        if notes is None:
            out.mesh(out.keep(packed, doc, binary, piece))
            continue
        for primitive in _split(out, packed, doc, binary, piece, doc["images"][number], notes):
            out.mesh(primitive)
    return _close(head, out.finish(doc), packed)


def _split(out, packed, doc, binary, piece, image, notes):
    form, atlas, wide, tall = _picture(_view(doc, binary, image["bufferView"]))
    names, accessors = piece["primitive"]["attributes"], doc["accessors"]
    texels = _array(doc, binary, names["TEXCOORD_0"]) / 65535 * (wide, tall)
    where, packing = _array(doc, binary, names["POSITION"]), accessors[names["POSITION"]].get("extensions", {}).get("WEB3D_quantized_attributes")
    ids = _array(doc, binary, names["_BATCHID"])[:, 0]
    triangles = _array(doc, binary, piece["primitive"]["indices"])[:, 0].astype(np.int64).reshape(-1, 3)
    cuts = np.array([[picture, *cut] for picture, note in enumerate(notes["pictures"]) for cut in note["cuts"]])
    owner = np.zeros(atlas.shape[:2], np.int64)
    for number, (_, x, y, w, h, _, _) in enumerate(cuts.tolist()):
        owner[y:y + h, x:x + w] = number
    cell = (texels / 4).astype(np.int64).clip(0, (atlas.shape[1] - 1, atlas.shape[0] - 1))
    cut = cuts[owner[cell[:, 1], cell[:, 0]]]
    texels += (cut[:, 5:7] - cut[:, 1:3]) * 4
    look = json.loads(json.dumps(piece["material"]))
    for number, note in enumerate(notes["pictures"]):
        mine = triangles[cut[triangles[:, 0], 0] == number]
        used, corners = np.unique(mine, return_inverse=True)
        width, height = note["size"]
        columns, rows = (width + 3) // 4, (height + 3) // 4
        blocks = np.empty((rows, columns, atlas.shape[2]), "<u8")
        blocks[:] = np.array(note["blank"], "<u8")
        for x, y, w, h, left, top in note["cuts"]:
            blocks[np.ix_(_around(top, top + h, rows, height % 4 == 0), _around(left, left + w, columns, width % 4 == 0))] = atlas[y:y + h, x:x + w]
        points = texels[used] / (width, height)
        if (texels[used].max(0) > np.array((width, height)) + 1 / 16).any():
            points = points.astype("<f4")  # over the edge again
        else:
            points = np.rint(points.clip(0, 1) * 65535).astype("<u2")
        place, spot = where[used], {"type": "VEC3", "componentType": 5123, "normalized": True}
        if packing is None:
            low, high = place.min(0).astype(np.float64), place.max(0).astype(np.float64)
            span = np.maximum(high - low, 1e-6)
            place = np.rint((place - low) / span * 65535).clip(0, 65535).astype("<u2")
        spot.update(min=place.min(0).tolist(), max=place.max(0).tolist(),
                    extensions={"WEB3D_quantized_attributes": packing or _box(low, high, span)})
        texture = out.texture(out.image(packed, _ktx2(form, blocks, width, height), {"mimeType": "image/ktx2"}), notes["sampler"])
        material = json.loads(json.dumps(look))
        material["pbrMetallicRoughness"]["baseColorTexture"]["index"] = texture
        yield out.primitive(packed, place, spot, points, ids[used], corners.ravel(), material)


class _Writer:
    """The new document. Meshes keep the order the old one drew them in."""

    def __init__(self, doc):
        self.top = {key: value for key, value in doc["nodes"][doc["scenes"][0]["nodes"][0]].items() if key != "children"}
        self.accessors, self.views, self.images, self.textures = [], [], [], []
        self.samplers, self.materials, self.meshes, self.formats = [], [], [], set()

    def data(self, packed, data, target=None):
        packed.extend(b"\0" * (-len(packed) % 4))
        view = {"buffer": 0, "byteLength": len(data), "byteOffset": len(packed)}
        if target:
            view["target"] = target
        packed.extend(data)
        self.views.append(view)
        return len(self.views) - 1

    def accessor(self, packed, values, accessor, target):
        self.accessors.append({"bufferView": self.data(packed, values.tobytes(), target), "byteOffset": 0, **accessor})
        return len(self.accessors) - 1

    def image(self, packed, data, image):
        self.images.append({**image, "bufferView": self.data(packed, data)})
        return len(self.images) - 1

    def texture(self, image, sampler, extension="KHR_texture_basisu"):
        if sampler not in self.samplers:
            self.samplers.append(sampler)
        self.formats.add(extension)
        source = {"extensions": {extension: {"source": image}}} if extension else {"source": image}
        self.textures.append({"sampler": self.samplers.index(sampler), **source})
        return len(self.textures) - 1

    def material(self, material):
        self.materials.append(material)
        return len(self.materials) - 1

    def mesh(self, primitive):
        self.meshes.append({"primitives": [primitive]})

    def primitive(self, packed, where, position, points, ids, corners, material):
        count = len(where)
        # 65535 ends a strip in WebGL 2, so the short form never holds it.
        kind = np.dtype("<u2") if count <= 65535 else np.dtype("<u4")
        shorts, scalar = {"componentType": 5123, "count": count}, {"type": "SCALAR"}
        pair = {**shorts, "normalized": True} if points.dtype.kind == "u" else {"componentType": 5126, "count": count}
        return {
            "attributes": {
                "POSITION": self.accessor(packed, where, {**position, "count": count}, 34962),
                "TEXCOORD_0": self.accessor(packed, points, {**pair, "type": "VEC2", "min": points.min(0).tolist(),
                                                            "max": points.max(0).tolist()}, 34962),
                "_BATCHID": self.accessor(packed, ids.astype("<u2"), {**shorts, **scalar, "min": [int(ids.min())], "max": [int(ids.max())]}, 34962)},
            "indices": self.accessor(packed, corners.astype(kind), {
                "componentType": 5123 if kind.itemsize == 2 else 5125, "count": len(corners), "min": [int(corners.min())],
                "max": [int(corners.max())], **scalar}, 34963),
            "material": self.material(material), "mode": 4}

    def keep(self, packed, doc, binary, piece):
        """A mesh that is not joined: the same bytes under new numbers."""
        def copy(index, target):
            accessor = doc["accessors"][index]
            view = doc["bufferViews"][accessor["bufferView"]]
            number = self.data(packed, _view(doc, binary, accessor["bufferView"]), target)
            if "byteStride" in view:
                self.views[number]["byteStride"] = view["byteStride"]
            self.accessors.append({**accessor, "bufferView": number})
            return len(self.accessors) - 1
        primitive = {**piece["primitive"], "attributes": {name: copy(index, 34962) for name, index in piece["primitive"]["attributes"].items()}}
        if "indices" in primitive:
            primitive["indices"] = copy(primitive["indices"], 34963)
        if "material" in primitive:
            material = json.loads(json.dumps(piece["material"]))
            if piece["texture"] is not None:
                source = doc["textures"][piece["texture"]]
                if set(source) - {"sampler", "source", "extensions", "name"} or len(source.get("extensions", {})) > 1:
                    raise ValueError("Unsupported texture")
                extension = next(iter(source.get("extensions", {})), None)
                image = dict(doc["images"][source["extensions"][extension]["source"] if extension else source["source"]])
                image = self.image(packed, _view(doc, binary, image.pop("bufferView")), image)
                material["pbrMetallicRoughness"]["baseColorTexture"]["index"] = self.texture(image, doc["samplers"][source["sampler"]], extension)
            primitive["material"] = self.material(material)
        return primitive

    def finish(self, doc):
        count = len(self.meshes)
        photos = {"KHR_texture_basisu", "EXT_texture_webp"}
        names = {key: [name for name in doc.get(key, []) if name not in photos or name in self.formats]
                 for key in ("extensionsUsed", "extensionsRequired")}
        return {"asset": doc["asset"], "accessors": self.accessors, "bufferViews": self.views, "images": self.images,
                "materials": self.materials, "meshes": self.meshes,
                "nodes": [*({"mesh": index} for index in range(count)), {"children": list(range(count)), **self.top}],
                "samplers": self.samplers, "scene": 0, "scenes": [{"nodes": [count]}], "textures": self.textures,
                "extensions": doc.get("extensions", {}), **names}
