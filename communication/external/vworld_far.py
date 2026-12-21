"""A far stand-in for a V-World mesh tile: every building body as a plain prism.

The provider's coarsest mesh tile still carries every wall of every building in
it and a dozen facade atlases: tens of thousands of triangles and ten to twenty
draws. Seen from five kilometres a building is a few pixels wide, a storey is
under a pixel, and none of that can be told from a prism of the right outline,
height and colour. This turns one such tile into that, in one draw with no
texture, small enough to arrive at once.

What counts as a building is read off the roofs, not off the provider's
records: a record is often a whole estate, and one prism round an estate is a
slab where a dozen towers stand. The roofs are laid on a grid of a couple of
metres; cells that touch, belong to one record and are near in height are one
body (so a tower and the hall it stands on are two, and so are two towers on
one hall). Each body becomes the convex outline of its cells, cut in two where
that would fill a courtyard, raised from the ground under it to its roof, with
the average colour of its own roof on top. Each wall takes the average colour
of its record's walls that face the same way: the photographs have the sun in
them, and a city whose lit and shaded sides are one grey reads as fog.

It is a stand-in to look at from afar, not a model: plans are eased, nothing
lower than a house of three floors is kept (the photograph on the ground shows
its roof), and bridges are left out. The source tile, its positions and its
georeferencing are untouched; the relay serves this as one more representation
of the same tile (`texture=far`).

Pure and CPU-bound: call it from a conversion worker, never the event loop.
"""
import json
import struct

import numpy as np

from communication.external.vworld_texture import atlas_dimensions, crn_blocks

# Nothing lower or smaller than this is kept. From where a stand-in is drawn a
# house of two floors is two pixels high, and the ground photograph has its roof.
MINIMUM_HEIGHT_M = 8.0
MINIMUM_AREA_M2 = 36.0
# The roofs are read on a grid of this many metres (wider tiles get larger cells,
# never more than GRID_EDGE of them along a side).
CELL_M = 2.0
GRID_EDGE = 1600
# Neighbouring cells further apart in height than this are different bodies.
HEIGHT_STEP_M = 6.0
# A body's roof is where this share of its cells are at or below: a lift house or
# a mast on the roof does not make the whole building taller.
ROOF_SHARE = 0.85
# A plan whose convex outline holds this many times its own area is cut in two
# across its length, at most this many times over: an L or a U becomes two or
# three prisms instead of one that fills the yard.
HOLLOW_SHARE = 1.2
MAX_CUTS = 3
# A plan this long and this many times longer than it is wide is not a building (a
# viaduct, a wall, a pier): filled in and raised, it would be a slab across the view.
SPAN_LENGTH_M = 260.0
SPAN_ASPECT = 6.0
# An outline is eased to this tolerance and never has more than this many corners;
# a plan too round for that becomes its bounding rectangle.
OUTLINE_TOLERANCE_M = 1.5
OUTLINE_MAX_CORNERS = 8
# A triangle whose normal is this near to straight up is roof.
ROOF_NORMAL = 0.7
# Walls are told apart by which of this many compass sectors they face.
WALL_SIDES = 8
MAX_PRIMITIVES = 512
MAX_VERTICES = 4_000_000
MAX_SAMPLES = 2_000_000
MAX_RECORDS = 1 << 20
MAX_EXTENT_M = 20_000.0

_COMPONENTS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_WIDTHS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
# Where a triangle's colour is read: its middle and a point towards each corner.
_COLOUR_POINTS = np.array([[1 / 3, 1 / 3, 1 / 3], [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6]])
_GREY = 150.0


class FarTileError(ValueError):
    """The tile cannot be turned into a far stand-in (malformed or unsupported)."""


def _parse_b3dm(content):
    if len(content) < 28 or content[:4] != b"b3dm":
        raise FarTileError("Invalid b3dm")
    header = struct.unpack_from("<7I", content)
    offset = 28 + sum(header[3:])
    if header[1] != 1 or header[2] != len(content) or offset + 28 > len(content):
        raise FarTileError("Invalid b3dm lengths")
    glb = content[offset:]
    if glb[:4] != b"glTF" or struct.unpack_from("<I", glb, 4)[0] != 2:
        raise FarTileError("Unsupported glTF version")
    length, kind = struct.unpack_from("<II", glb, 12)
    if kind != 0x4E4F534A or 28 + length > len(glb):
        raise FarTileError("Invalid glTF JSON")
    doc = json.loads(glb[20:20 + length])
    binary_length, binary_kind = struct.unpack_from("<II", glb, 20 + length)
    if binary_kind != 0x004E4942 or 28 + length + binary_length > len(glb):
        raise FarTileError("Invalid glTF binary")
    return doc, memoryview(glb)[28 + length:28 + length + binary_length]


def _accessor(doc, binary, index):
    """An accessor's values as float64 rows, decoded if the provider quantized them."""
    try:
        accessor = doc["accessors"][index]
        view = doc["bufferViews"][accessor["bufferView"]]
        dtype, width = _COMPONENTS[accessor["componentType"]], _WIDTHS[accessor["type"]]
        count = int(accessor["count"])
    except (KeyError, IndexError, TypeError) as error:
        raise FarTileError("Invalid accessor") from error
    start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    stride = view.get("byteStride") or np.dtype(dtype).itemsize * width
    size = np.dtype(dtype).itemsize * width
    if count < 0 or count > MAX_VERTICES or start < 0 or stride < size or start + stride * max(count - 1, 0) + size > len(binary):
        raise FarTileError("Accessor outside its buffer")
    if stride == size:
        values = np.frombuffer(binary, dtype=dtype, count=count * width, offset=start).reshape(count, width)
    else:
        raw = np.frombuffer(binary, dtype=np.uint8, count=stride * (count - 1) + size, offset=start)
        rows = np.lib.stride_tricks.as_strided(raw, shape=(count, size), strides=(stride, 1))
        values = np.ascontiguousarray(rows).view(dtype).reshape(count, width)
    values = values.astype(np.float64)
    if accessor.get("normalized") and np.issubdtype(dtype, np.integer):
        values = values / float(np.iinfo(dtype).max)
    quantized = (accessor.get("extensions") or {}).get("WEB3D_quantized_attributes")
    if quantized:
        # A column-major (width+1) square matrix. The provider marks these accessors
        # normalized and writes a matrix for the normalized value (its scale is the
        # tile's extent in metres, not that over 65535), which is how the engine reads it.
        matrix = np.asarray(quantized.get("decodeMatrix"), dtype=np.float64)
        if matrix.size != (width + 1) ** 2:
            raise FarTileError("Invalid decode matrix")
        matrix = matrix.reshape(width + 1, width + 1).T
        values = values @ matrix[:width, :width].T + matrix[:width, width]
    return values


def _indices(doc, binary, primitive, count):
    if "indices" not in primitive:
        return np.arange(count - count % 3, dtype=np.int64).reshape(-1, 3)
    accessor = doc["accessors"][primitive["indices"]]
    view = doc["bufferViews"][accessor["bufferView"]]
    dtype = _COMPONENTS.get(accessor["componentType"])
    start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    total = int(accessor["count"])
    if dtype not in (np.uint8, np.uint16, np.uint32) or start < 0 or start + total * np.dtype(dtype).itemsize > len(binary):
        raise FarTileError("Invalid indices")
    values = np.frombuffer(binary, dtype=dtype, count=total - total % 3, offset=start).astype(np.int64)
    if values.size and values.max() >= count:
        raise FarTileError("Index outside its vertices")
    return values.reshape(-1, 3)


def _texture_image(doc, material):
    """Index of the image a material is painted with, or None."""
    material = material or {}
    technique = ((material.get("extensions") or {}).get("KHR_techniques_webgl") or {}).get("values", {}).get("u_diffuse")
    texture = technique if isinstance(technique, dict) else (material.get("pbrMetallicRoughness") or {}).get("baseColorTexture")
    try:
        entry = doc["textures"][texture["index"]]
    except (KeyError, IndexError, TypeError):
        return None
    for extension in ("KHR_texture_basisu", "EXT_texture_webp"):
        source = (entry.get("extensions") or {}).get(extension, {}).get("source")
        if source is not None:
            return source
    return entry.get("source")


def decode_colours(data):
    """A provider CRN atlas as a (rows, columns, 3) array of sRGB bytes.

    At its own size: on the coarsest tiles a facade is a strip a few texels high
    among filler, and a smaller copy would average the filler into every colour.
    """
    import texture2ddecoder
    width, height = atlas_dimensions(data)
    decode = texture2ddecoder.decode_bc3 if data[18] == 2 else texture2ddecoder.decode_bc1
    pixels = np.frombuffer(decode(crn_blocks(data), width, height), dtype=np.uint8).reshape(height, width, 4)
    return pixels[:, :, 2::-1]  # the decoder writes blue first


def _image_bytes(doc, binary, index):
    image = doc["images"][index]
    view_index = ((image.get("extras") or {}).get("compressedImage3DTiles") or {}).get("crunch", {}).get("bufferView", image.get("bufferView"))
    view = doc["bufferViews"][view_index]
    start, size = view.get("byteOffset", 0), view["byteLength"]
    if start < 0 or size < 0 or start + size > len(binary):
        raise FarTileError("Invalid image buffer view")
    return bytes(binary[start:start + size])


def _triangle_colours(atlas, uv, triangles):
    """The mean sRGB colour an atlas holds under each triangle."""
    points = np.einsum("sk,tkc->tsc", _COLOUR_POINTS, uv[triangles])
    points = np.nan_to_num(points, nan=0.0, posinf=0.0, neginf=0.0) % 1.0
    column = np.minimum((points[..., 0] * atlas.shape[1]).astype(np.int64), atlas.shape[1] - 1)
    row = np.minimum((points[..., 1] * atlas.shape[0]).astype(np.int64), atlas.shape[0] - 1)
    return atlas[row, column, :3].astype(np.float64).mean(axis=1)


# A b3dm's glTF is Y-up: the engine turns glTF (x, y, z) onto world (x, -z, y) and adds the
# RTC centre. The provider's meshes are stored in the world's own axes under a node that
# turns them the other way first, so the two cancel; the stand-in is written the same way.
_Y_UP_TO_Z_UP = np.array([[1.0, 0.0, 0.0, 0.0], [0.0, 0.0, -1.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]])
_Z_UP_TO_Y_UP_COLUMNS = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0]


def _frame(center):
    """East, north and up at the tile, in the world's axes (offsets from the RTC centre)."""
    centre = np.asarray(center, dtype=np.float64)
    if centre.shape != (3,) or not np.all(np.isfinite(centre)) or np.linalg.norm(centre) < 1e6:
        raise FarTileError("A far tile needs its RTC centre")
    up = centre / np.linalg.norm(centre)
    east = np.cross([0.0, 0.0, 1.0], up)
    east /= np.linalg.norm(east)
    north = np.cross(up, east)
    return east, north, up


def _node_matrix(node):
    if "matrix" in node:
        matrix = np.asarray(node["matrix"], dtype=np.float64)
        if matrix.size != 16:
            raise FarTileError("Invalid node matrix")
        return matrix.reshape(4, 4).T
    matrix = np.eye(4)
    if "scale" in node:
        matrix = np.diag([*node["scale"], 1.0])
    if "rotation" in node:
        x, y, z, w = node["rotation"]
        turn = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0],
                         [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0],
                         [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0], [0, 0, 0, 1]])
        matrix = turn @ matrix
    if "translation" in node:
        move = np.eye(4)
        move[:3, 3] = node["translation"]
        matrix = move @ matrix
    return matrix


def _mesh_placements(doc):
    """[(mesh index, 4x4 taking the mesh's own coordinates to world offsets)] for the default scene."""
    nodes = doc.get("nodes") or []
    scenes = doc.get("scenes") or [{}]
    roots = (scenes[doc.get("scene", 0)] if doc.get("scene", 0) < len(scenes) else scenes[0]).get("nodes")
    if roots is None:
        roots = range(len(nodes))
    placements, stack, seen = [], [(index, _Y_UP_TO_Z_UP) for index in roots], 0
    while stack:
        index, parent = stack.pop()
        seen += 1
        if seen > 4096 or not isinstance(index, int) or not 0 <= index < len(nodes):
            raise FarTileError("Invalid node tree")
        node = nodes[index]
        matrix = parent @ _node_matrix(node)
        if "mesh" in node:
            placements.append((node["mesh"], matrix))
        stack.extend((child, matrix) for child in node.get("children") or [])
    return placements


def _read(content, decoder):
    """A tile as plain arrays in its own east/north/up metres.

    vertices (N, 3) with their record ids, roof triangles (R, 3, 3) with their
    record ids and colours, and every wall triangle's record, side, colour and area.
    """
    doc, binary = _parse_b3dm(content)
    center = (doc.get("extensions") or {}).get("CESIUM_RTC", {}).get("center")
    frame = _frame(center)
    axes = np.stack(frame, axis=1)
    meshes = doc.get("meshes") or []
    primitives = [(primitive, matrix) for mesh, matrix in _mesh_placements(doc) if isinstance(mesh, int) and 0 <= mesh < len(meshes)
                  for primitive in meshes[mesh].get("primitives", [])
                  if primitive.get("mode", 4) == 4 and "POSITION" in primitive.get("attributes", {})]
    if not primitives or len(primitives) > MAX_PRIMITIVES:
        raise FarTileError("No triangles to stand in for" if not primitives else "Too many primitives")
    vertices, records, roofs, roof_records, roof_colours = [], [], [], [], []
    wall_records, wall_sides, wall_colours, wall_areas = [], [], [], []
    atlases, total = {}, 0
    for primitive, matrix in primitives:
        attributes = primitive["attributes"]
        position = (_accessor(doc, binary, attributes["POSITION"]) @ matrix[:3, :3].T + matrix[:3, 3]) @ axes
        total += len(position)
        if total > MAX_VERTICES:
            raise FarTileError("Tile exceeds the vertex budget")
        record = (_accessor(doc, binary, attributes["_BATCHID"])[:, 0] if "_BATCHID" in attributes else np.zeros(len(position)))
        if len(record) != len(position):
            raise FarTileError("Batch ids do not match the vertices")
        # The provider's tiles hold the odd vertex that is not a number: it is left out,
        # with every triangle on it, instead of costing the tile its stand-in.
        finite = np.isfinite(position).all(axis=1) & np.isfinite(record)
        record = np.where(finite, record, 0).astype(np.int64)
        if record.size and (record.min() < 0 or record.max() >= MAX_RECORDS):
            raise FarTileError("Batch id out of range")
        vertices.append(position[finite])
        records.append(record[finite])
        triangles = _indices(doc, binary, primitive, len(position))
        triangles = triangles[finite[triangles].all(axis=1)]
        if not len(triangles):
            continue
        corners = position[triangles]
        normal = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
        length = np.linalg.norm(normal, axis=1)
        roof = np.abs(normal[:, 2]) > ROOF_NORMAL * np.maximum(length, 1e-12)
        colour = np.full((len(triangles), 3), _GREY)
        image = _texture_image(doc, (doc.get("materials") or [None])[primitive["material"]] if "material" in primitive else None)
        if image is not None and "TEXCOORD_0" in attributes:
            if image not in atlases:
                try:
                    atlases[image] = np.asarray(decoder(_image_bytes(doc, binary, image)))
                except Exception:  # an unreadable atlas costs its buildings their colour, not their shape
                    atlases[image] = None
            atlas = atlases[image]
            if atlas is not None and atlas.ndim == 3 and atlas.shape[0] and atlas.shape[1] and atlas.shape[2] >= 3:
                colour = _triangle_colours(atlas, _accessor(doc, binary, attributes["TEXCOORD_0"]), triangles)
        owner = record[triangles[:, 0]]
        roofs.append(corners[roof])
        roof_records.append(owner[roof])
        roof_colours.append(colour[roof])
        wall_records.append(owner[~roof])
        wall_sides.append(_side(normal[~roof, 0], normal[~roof, 1]))
        wall_colours.append(colour[~roof])
        wall_areas.append(length[~roof] / 2.0)
    join = lambda parts, shape: np.concatenate(parts) if parts else np.zeros(shape)
    return {"frame": frame, "center": center,
            "vertices": join(vertices, (0, 3)), "records": join(records, (0,)).astype(np.int64),
            "roofs": join(roofs, (0, 3, 3)), "roof_records": join(roof_records, (0,)).astype(np.int64), "roof_colours": join(roof_colours, (0, 3)),
            "wall_records": join(wall_records, (0,)).astype(np.int64), "wall_sides": join(wall_sides, (0,)).astype(np.int64),
            "wall_colours": join(wall_colours, (0, 3)), "wall_areas": join(wall_areas, (0,))}


def _side(east, north):
    """Which compass sector a direction faces: 0 is east, counting towards north."""
    return np.floor(np.arctan2(north, east) / (2 * np.pi / WALL_SIDES) + 0.5).astype(np.int64) % WALL_SIDES


def _roof_cells(roofs, origin, cell, columns, rows):
    """(cell, height, triangle) for points covering every roof triangle at least once a cell.

    None if that is more points than the budget: the caller tries a coarser grid.
    """
    a, b, c = roofs[:, 0], roofs[:, 1], roofs[:, 2]
    longest = np.sqrt(np.maximum.reduce([((b - a)[:, :2] ** 2).sum(axis=1), ((c - b)[:, :2] ** 2).sum(axis=1), ((a - c)[:, :2] ** 2).sum(axis=1)]))
    steps = np.maximum(np.ceil(longest / (cell * 0.7)), 1)
    if float(((steps + 1) * (steps + 2) / 2).sum()) > MAX_SAMPLES:
        return None
    steps = steps.astype(np.int64)
    cells, heights, owners = [], [], []
    for n in np.unique(steps):
        chosen = np.flatnonzero(steps == n)
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1), indexing="ij")
        inside = i + j <= n
        weight = np.stack([i[inside], j[inside], n - i[inside] - j[inside]], axis=1) / float(n)
        points = (a[chosen][:, None, :] * weight[None, :, 0:1] + b[chosen][:, None, :] * weight[None, :, 1:2]
                  + c[chosen][:, None, :] * weight[None, :, 2:3])
        column = np.clip(np.floor((points[..., 0] - origin[0]) / cell), 0, columns - 1).astype(np.int64)
        row = np.clip(np.floor((points[..., 1] - origin[1]) / cell), 0, rows - 1).astype(np.int64)
        cells.append((row * columns + column).ravel())
        heights.append(points[..., 2].ravel())
        owners.append(np.repeat(chosen, weight.shape[0]))
    return np.concatenate(cells), np.concatenate(heights), np.concatenate(owners)


def _label(occupied, right, down):
    """Connected bodies of a grid: every occupied cell gets the lowest flat index in its body.

    `right` and `down` say which neighbouring pairs are joined. Labels spread one
    step to each neighbour, then every cell takes the label of the cell its own
    label names until none moves; a body is settled in a handful of rounds.
    """
    rows, columns = occupied.shape
    sentinel = rows * columns
    label = np.where(occupied, np.arange(sentinel, dtype=np.int64).reshape(rows, columns), sentinel)
    flat = label.reshape(-1)
    cells = np.flatnonzero(occupied)
    for _ in range(256):
        before = label.copy()
        pair = np.minimum(before[:, :-1], before[:, 1:])
        np.minimum(label[:, :-1], pair, out=label[:, :-1], where=right)
        np.minimum(label[:, 1:], pair, out=label[:, 1:], where=right)
        pair = np.minimum(before[:-1], before[1:])
        np.minimum(label[:-1], pair, out=label[:-1], where=down)
        np.minimum(label[1:], pair, out=label[1:], where=down)
        while True:
            jumped = flat[flat[cells]]
            if np.array_equal(jumped, flat[cells]):
                break
            flat[cells] = jumped
        if np.array_equal(label, before):
            break
    return label


def _outline(hull, cell):
    """The corners (counter-clockwise, seen from above) of a body's eased convex outline."""
    # Through the middles of the cells the roofs touch: a cell is touched by a roof that
    # only crosses its corner, so this is already as wide as the roof, and wider would
    # close the gaps between neighbours. A single row of cells still needs a width.
    grown = hull if hull.geom_type == "Polygon" else hull.buffer(cell / 2.0, join_style="mitre", mitre_limit=2.0)
    if grown.geom_type != "Polygon" or grown.area < MINIMUM_AREA_M2 / 2:
        return None
    box = np.asarray(grown.minimum_rotated_rectangle.exterior.coords[:-1], dtype=np.float64)
    if len(box) == 4:
        sides = sorted((float(np.linalg.norm(box[1] - box[0])), float(np.linalg.norm(box[2] - box[1]))))
        if sides[1] > SPAN_LENGTH_M and sides[1] > SPAN_ASPECT * max(sides[0], 1e-6):
            return None
    eased = grown.simplify(OUTLINE_TOLERANCE_M, preserve_topology=True)
    if eased.geom_type != "Polygon" or eased.is_empty or len(eased.exterior.coords) - 1 > OUTLINE_MAX_CORNERS:
        eased = grown.minimum_rotated_rectangle
    if eased.geom_type != "Polygon" or eased.area < MINIMUM_AREA_M2 / 2:
        return None
    corners = np.asarray(eased.exterior.coords[:-1], dtype=np.float64)
    if len(corners) < 3:
        return None
    # Counter-clockwise, so walls face out and the roof faces up.
    x, y = corners[:, 0], corners[:, 1]
    if np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y) < 0:
        corners = corners[::-1]
    return corners


def _outlines(points, cell, cuts=MAX_CUTS):
    """Outlines covering a body's cells: one, or a few where one would fill a yard."""
    from shapely.geometry import MultiPoint
    hull = MultiPoint(points).convex_hull
    if cuts > 0 and len(points) >= 12 and hull.area > HOLLOW_SHARE * len(points) * cell * cell:
        box = np.asarray(hull.minimum_rotated_rectangle.exterior.coords[:-1], dtype=np.float64)
        if len(box) == 4:
            first, second = box[1] - box[0], box[2] - box[1]
            axis = first if np.linalg.norm(first) >= np.linalg.norm(second) else second
            along = points @ (axis / max(np.linalg.norm(axis), 1e-9))
            near = along <= (along.min() + along.max()) / 2.0
            if near.any() and not near.all():
                return _outlines(points[near], cell, cuts - 1) + _outlines(points[~near], cell, cuts - 1)
    outline = _outline(hull, cell)
    return [] if outline is None else [outline]


def far_buildings(content, *, decoder=decode_colours):
    """[(corners in the tile's plan, base, top, roof colour, wall colours by side)] and the tile's frame.

    Heights are metres above the tile's centre and colours sRGB bytes; the wall
    colours are one row for each of the WALL_SIDES sectors a wall can face.
    """
    tile = _read(content, decoder)
    vertices, records, roofs = tile["vertices"], tile["records"], tile["roofs"]
    if not len(vertices) or not len(roofs):
        return [], tile["frame"]
    origin = vertices[:, :2].min(axis=0)
    extent = vertices[:, :2].max(axis=0) - origin
    if not np.all(np.isfinite(extent)) or extent.max() > MAX_EXTENT_M:
        raise FarTileError("Tile extent out of range")
    count = int(max(records.max(), tile["roof_records"].max(), tile["wall_records"].max() if len(tile["wall_records"]) else 0)) + 1
    # The lowest point of each record: the ground it stands on.
    ground = np.full(count, np.inf)
    np.minimum.at(ground, records, vertices[:, 2])
    # The highest roof over every cell, whose record it is and what colour it has. Roofs
    # too many or too large to cover at this grid are read on a coarser one.
    cell = max(CELL_M, float(extent.max()) / GRID_EDGE)
    for _ in range(8):
        columns, rows = (int(value) for value in np.floor(extent / cell) + 1)
        samples = _roof_cells(roofs, origin, cell, columns, rows)
        if samples is not None:
            break
        cell *= 1.5
    else:
        raise FarTileError("Tile exceeds the roof sample budget")
    sample_cells, sample_heights, sample_owner = samples
    order = np.lexsort((sample_heights, sample_cells))
    sorted_cells = sample_cells[order]
    last = np.r_[sorted_cells[1:] != sorted_cells[:-1], True]
    cells, top, triangle = sorted_cells[last], sample_heights[order][last], sample_owner[order][last]
    owner, colour = tile["roof_records"][triangle], tile["roof_colours"][triangle]
    tall = top - ground[owner] >= MINIMUM_HEIGHT_M
    cells, top, owner, colour = cells[tall], top[tall], owner[tall], colour[tall]
    if not len(cells):
        return [], tile["frame"]
    top_grid = np.zeros(rows * columns)
    owner_grid = np.full(rows * columns, -1, dtype=np.int64)
    top_grid[cells], owner_grid[cells] = top, owner
    top_grid, owner_grid = top_grid.reshape(rows, columns), owner_grid.reshape(rows, columns)
    occupied = owner_grid >= 0
    right = (occupied[:, :-1] & occupied[:, 1:] & (owner_grid[:, :-1] == owner_grid[:, 1:])
             & (np.abs(top_grid[:, :-1] - top_grid[:, 1:]) <= HEIGHT_STEP_M))
    down = (occupied[:-1] & occupied[1:] & (owner_grid[:-1] == owner_grid[1:])
            & (np.abs(top_grid[:-1] - top_grid[1:]) <= HEIGHT_STEP_M))
    _, body = np.unique(_label(occupied, right, down).reshape(-1)[cells], return_inverse=True)
    size = np.bincount(body)
    starts = np.r_[0, np.cumsum(size)[:-1]]
    # The lowest vertex in or beside each cell: where the walls under a body end.
    low = np.full(rows * columns, np.inf)
    vertex_column = np.clip(np.floor((vertices[:, 0] - origin[0]) / cell), 0, columns - 1).astype(np.int64)
    vertex_row = np.clip(np.floor((vertices[:, 1] - origin[1]) / cell), 0, rows - 1).astype(np.int64)
    np.minimum.at(low, vertex_row * columns + vertex_column, vertices[:, 2])
    padded = np.pad(low.reshape(rows, columns), 1, constant_values=np.inf)
    low = np.minimum.reduce([padded[1 + dy:1 + dy + rows, 1 + dx:1 + dx + columns] for dy in (-1, 0, 1) for dx in (-1, 0, 1)]).reshape(-1)
    by_height = np.lexsort((top, body))
    roof_height = top[by_height][starts + np.floor((size - 1) * ROOF_SHARE).astype(np.int64)]
    by_body = np.argsort(body, kind="stable")
    base = np.minimum.reduceat(low[cells][by_body], starts)
    body_owner = owner[by_body][starts]
    base = np.where(np.isfinite(base), base, ground[body_owner])
    roof_colour = np.stack([np.bincount(body, weights=colour[:, channel]) for channel in range(3)], axis=1) / size[:, None]
    # Each record's walls, averaged by area for each side they face. A side with no wall
    # takes the record's average, and a record with no walls its roof's colour.
    wall_sum, wall_area = np.zeros((count * WALL_SIDES, 3)), np.zeros(count * WALL_SIDES)
    wall_key = tile["wall_records"] * WALL_SIDES + tile["wall_sides"]
    np.add.at(wall_sum, wall_key, tile["wall_colours"] * tile["wall_areas"][:, None])
    np.add.at(wall_area, wall_key, tile["wall_areas"])
    wall_sum, wall_area = wall_sum.reshape(count, WALL_SIDES, 3), wall_area.reshape(count, WALL_SIDES)
    kept = np.flatnonzero((size * cell * cell >= MINIMUM_AREA_M2) & (roof_height - base >= MINIMUM_HEIGHT_M))
    centres = np.stack([origin[0] + (cells % columns + 0.5) * cell, origin[1] + (cells // columns + 0.5) * cell], axis=1)[by_body]
    buildings = []
    for index in kept:
        record = body_owner[index]
        whole = wall_area[record].sum()
        mean = wall_sum[record].sum(axis=0) / whole if whole > 0 else roof_colour[index]
        wall = np.where(wall_area[record][:, None] > 0, wall_sum[record] / np.maximum(wall_area[record], 1e-12)[:, None], mean)
        for corners in _outlines(centres[starts[index]:starts[index] + size[index]], cell):
            buildings.append((corners, float(base[index]), float(roof_height[index]), roof_colour[index], wall))
    return buildings, tile["frame"]


def _linear(colour):
    """sRGB bytes to the linear values a glTF vertex colour is written in."""
    value = np.clip(np.asarray(colour, dtype=np.float64) / 255.0, 0.0, 1.0)
    return np.where(value <= 0.04045, value / 12.92, ((value + 0.055) / 1.055) ** 2.4)


def _prisms(buildings, frame):
    """(positions float32, colours uint8 RGBA, indices) for every building as a prism."""
    east, north, up = frame
    positions, colours, indices, offset = [], [], [], 0
    for corners, base, top, roof, wall in buildings:
        n = len(corners)
        ground = corners[:, :1] * east + corners[:, 1:] * north
        following = np.roll(ground, -1, axis=0)
        # Every wall has its own four corners, so it can have the colour of the side it faces;
        # the roof has its own ring. Corners run counter-clockwise: a wall faces right of its run.
        run = np.roll(corners, -1, axis=0) - corners
        side = _side(run[:, 1], -run[:, 0])
        positions.append(np.concatenate([np.stack([ground + base * up, following + base * up, following + top * up, ground + top * up],
                                                  axis=1).reshape(-1, 3), ground + top * up]))
        colours.append(np.concatenate([np.repeat(_linear(wall[side]), 4, axis=0), np.tile(_linear(roof), (n, 1))]))
        quad = 4 * np.arange(n)[:, None]
        walls = (quad + np.array([0, 1, 2, 0, 2, 3])).reshape(-1)
        ring = np.arange(n)
        fan = np.stack([np.full(n - 2, 4 * n), 4 * n + ring[1:-1], 4 * n + ring[2:]], axis=1).reshape(-1)
        indices.append(np.concatenate([walls, fan]) + offset)
        offset += 5 * n
    if not positions:
        return np.zeros((0, 3), np.float32), np.zeros((0, 4), np.uint8), np.zeros(0, np.uint32)
    colour = np.concatenate(colours)
    rgba = np.concatenate([colour, np.ones((len(colour), 1))], axis=1)
    return (np.concatenate(positions).astype(np.float32), np.round(rgba * 255.0).astype(np.uint8),
            np.concatenate(indices).astype(np.uint32))


def _pad(data, fill=b"\0"):
    return data + fill * (-len(data) % 4)


def far_b3dm(content, *, decoder=decode_colours):
    """The far stand-in for one provider mesh tile, as a b3dm of untextured prisms."""
    doc, _ = _parse_b3dm(content)
    buildings, frame = far_buildings(content, decoder=decoder)
    positions, colours, indices = _prisms(buildings, frame)
    if not len(positions):
        # Nothing tall or large enough here. The engine still wants something to load:
        # one triangle with no size draws nothing and the photograph shows through.
        positions, colours, indices = np.zeros((3, 3), np.float32), np.zeros((3, 4), np.uint8), np.arange(3, dtype=np.uint32)
    center = doc["extensions"]["CESIUM_RTC"]["center"]
    small = len(positions) <= 65535
    index_bytes = _pad((indices.astype(np.uint16) if small else indices).tobytes())
    position_bytes, colour_bytes = positions.tobytes(), colours.tobytes()
    binary = index_bytes + position_bytes + colour_bytes
    binary += b"\0" * (-len(binary) % 8)
    out = {"asset": {"version": "2.0", "generator": "AeroDT far stand-in"},
           "extensionsUsed": ["CESIUM_RTC", "KHR_materials_unlit"], "extensions": {"CESIUM_RTC": {"center": center}},
           "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "matrix": _Z_UP_TO_Y_UP_COLUMNS}],
           "meshes": [{"primitives": [{"attributes": {"POSITION": 1, "COLOR_0": 2}, "indices": 0, "material": 0, "mode": 4}]}],
           # Photographs carry their own light, and so does their average: unlit, as the facades are.
           "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": 1},
                          "extensions": {"KHR_materials_unlit": {}}, "doubleSided": True}],
           "buffers": [{"byteLength": len(binary)}],
           "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": indices.size * (2 if small else 4), "target": 34963},
                           {"buffer": 0, "byteOffset": len(index_bytes), "byteLength": len(position_bytes), "target": 34962},
                           {"buffer": 0, "byteOffset": len(index_bytes) + len(position_bytes), "byteLength": len(colour_bytes), "target": 34962}],
           "accessors": [{"bufferView": 0, "componentType": 5123 if small else 5125, "count": int(indices.size), "type": "SCALAR"},
                         {"bufferView": 1, "componentType": 5126, "count": len(positions), "type": "VEC3",
                          "min": positions.min(axis=0).tolist(), "max": positions.max(axis=0).tolist()},
                         {"bufferView": 2, "componentType": 5121, "normalized": True, "count": len(colours), "type": "VEC4"}]}
    # Chunk lengths chosen so the glb starts and the tile ends on eight bytes, as the format asks.
    encoded = json.dumps(out, separators=(",", ":")).encode()
    encoded += b" " * ((4 - len(encoded)) % 8)
    glb = struct.pack("<3I", 0x46546C67, 2, 12 + 8 + len(encoded) + 8 + len(binary))
    glb += struct.pack("<2I", len(encoded), 0x4E4F534A) + encoded
    glb += struct.pack("<2I", len(binary), 0x004E4942) + binary
    # No features: a stand-in is looked at, never picked or styled by building.
    feature = b'{"BATCH_LENGTH":0}'
    feature += b" " * ((4 - len(feature)) % 8)
    return struct.pack("<4s6I", b"b3dm", 1, 28 + len(feature) + len(glb), len(feature), 0, 0, 0) + feature + glb
