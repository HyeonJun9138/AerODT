"""V-World (국토교통부 공간정보 오픈플랫폼): map tiles and building footprints
for Korea, so the display can be switched from the world-wide providers to the
national ones where they cover.

Two of V-World's services answer with a plain API key and are relayed here.
The key never leaves this process: the browser asks this server for a tile or
a cell of buildings, and this module asks V-World.

* WMTS tiles (Base, Satellite, Hybrid, midnight) at levels 6..19, Korea only.
  Outside the service area V-World answers an OWS exception instead of an
  image; that is reported as "not covered" so the caller can draw nothing.
* Data API GetFeature on the building layer LT_C_BLDGINFO: footprints as
  MultiPolygons with height (metres, when surveyed), floors above ground and a
  name. One request may cover at most 10 km² and 1000 features, so callers ask
  for fixed 0.01° cells and this module pages through them.

The separate public TDServer facility_LOD4 3D Tiles service is also relayed,
with legacy CRN textures modernized in bounded memory. It receives no key.
The legacy XDServer DEM is not used; elevation stays Cesium World Terrain.
"""
import asyncio
import copy
import gzip
import hashlib
import heapq
import itertools
import math
import json
import posixpath
import re
import struct
import time
import zlib
from xml.etree import ElementTree
from collections import OrderedDict
from dataclasses import dataclass
from email.utils import parsedate_to_datetime

import httpx

from communication.external.vworld_texture import ASTC_INSTALLED, CODECS as TILE_CODECS

WMTS_URL = "https://api.vworld.kr/req/wmts/1.0.0"
DATA_URL = "https://api.vworld.kr/req/data"
# The public, textured 3D Tiles service is separate from the legacy XDServer.
# Never accept a caller-supplied host or forward our Data API credential here.
TILES3D_URL = "https://xdworld.vworld.kr/TDServer/services/facility_LOD4/"
TILES3D_RELAY = "/api/visualization/vworld/3d/"
MAX_TILE_BYTES = 32 * 1024 * 1024
MAX_IMAGERY_BYTES = 4 * 1024 * 1024
IMAGERY_CACHE_ENTRIES = 2048
IMAGERY_CACHE_SECONDS = 3600
IMAGERY_EMPTY_SECONDS = 300
IMAGERY_RETRY_SECONDS = 10
# How long a photo that was lost on its way is left alone, longer each time in a row. Nearly every
# failure is one broken connection, and ten seconds for the first of them was ten seconds of
# blur for a picture the provider sends in a tenth of a second. One the provider turned away
# (403, a page or a notice instead of a picture) rests IMAGERY_RETRY_SECONDS from the first.
IMAGERY_PAUSES = (1, 3, IMAGERY_RETRY_SECONDS)
# A photo comes in about a tenth of a second. One that is not here after this long is asked for once more
# beside the first request, and whichever brings it first is taken: now and then the provider never answers
# a request, and its patch stayed blurred for the twenty seconds of the limit (a first view that waited for
# one opened after 29 s instead of 9, 2026-12-29). Only so many at a time, and the place of one goes to the next
# only when the second request brought the photo: a provider that is slow with everything is not asked for twice
# as much.
SILENT_PHOTO_SECONDS = 3.0
SILENT_PHOTOS_AT_ONCE = 2
# One more try inside the same request, for a photo as for a 3D tile, comes after this long.
SECOND_TRY_SECONDS = .35
# How many meshes and how many documents may be on their way at once, and how long one more
# request waits for a place among them. The page takes the first refusal of a tile as final,
# so a refused mesh is a hole for the rest of the visit and a refused document one with all
# its buildings; the lanes empty a full line of cold tiles in a few seconds.
TILE_LINE = 64
DOCUMENT_LINE = 16
TILE_PATIENCE_SECONDS = 8.0
TILE_BUSY_SECONDS = 2
# How long a 3D tile is left alone after its second try failed too, longer each time in a row.
# Each pause ends before the page asks again by itself (city_requests.js RETRY_AFTER_MS): one
# that did not would only turn that question away, and the building would come a turn later.
TILE_PAUSES = (1, 5, 40)
# A tile that is not there, or cannot be read, does not come by asking.
TILE_MISSING_SECONDS = 60
# How long the idle preparation at least leaves the provider alone after it has asked for a pause.
PREPARATION_REST_SECONDS = 300
# A connection to the provider stays open over the pauses between two turns of the map: a new
# one costs two or three round trips (TCP, TLS) before the first byte. One it closed itself
# meanwhile is noticed before it is used again, or costs the second try.
PROVIDER_LIMITS = httpx.Limits(max_connections=100, max_keepalive_connections=20, keepalive_expiry=60.0)
# The provider's file of a coarsest mesh is wanted twice within moments: the page draws its stand-in
# first and asks for the photo copy of the same file once that is there. It is kept this long and
# within this many bytes for the second form, instead of 0.2-1.5 MB over the line once more.
SOURCE_SECONDS = 120.0
SOURCE_BYTES = 32 * 1024 * 1024
# The documents of a first view that are fetched ahead of the page, as many as one bundle holds,
# and how long after a walk the same place is not walked again: what it lacks then is not there.
WALK_DOCUMENTS = 48
WALK_AGAIN_SECONDS = 600
TILE_REPRESENTATION_VERSION = "v5-gzip1"
TILE_METADATA_VERSION = "v9-far-split-gzip1"
# Block-compressed facade atlases (KTX2 BC1/BC3) for S3TC browsers.
TILE_BC_REPRESENTATION_VERSION = "v3-bc-joined-gzip1"
TILE_BC_METADATA_VERSION = "v6-bc-meta-joined-gzip1"
TILE_ASTC_REPRESENTATION_VERSION = "v2-astc4-joined-gzip1"
TILE_ASTC_METADATA_VERSION = "v2-astc4-meta-joined-gzip1"
# What a disk holds from before the pictures and meshes of a tile were joined
# (vworld_join): (documents, meshes). Each is made into today's form when it is first
# asked for, so a place once visited never needs its provider again.
TILE_APART_VERSIONS = {"bc": ("v5-bc-meta-far-split-gzip1", "v2-bc-gzip1"),
                       "astc": ("v1-astc4-meta-far-split-gzip1", "v1-astc4-gzip1")}
# The far stand-in of a mesh tile (vworld_far): prisms with no texture, so one saved
# file serves every codec.
TILE_FAR_REPRESENTATION_VERSION = "v4-far-gzip1"
TILE_WORKER_IDLE_SECONDS = 90.0
# BC documents and meshes get their own URL versions, so no browser keeps a
# cached answer across representation changes (up to one day for meshes).
TILE_BC_URL_VERSIONS = {"json": "9", "mesh": "8"}
TILE_WEBP_URL_VERSIONS = {"json": "7", "mesh": "4"}
TILE_ASTC_URL_VERSIONS = {"json": "10", "mesh": "9"}
TILE_URL_VERSIONS = {"bc": TILE_BC_URL_VERSIONS, "webp": TILE_WEBP_URL_VERSIONS, "astc": TILE_ASTC_URL_VERSIONS}
# How a document from before names its meshes, and how today's does.
TILE_APART_MESHES = {b"6": TILE_BC_URL_VERSIONS["mesh"].encode(), b"7": TILE_ASTC_URL_VERSIONS["mesh"].encode()}
# The coarsest mesh the provider has (B_0, a few hundred metres square) still draws
# every wall of every building in it, in ten to twenty draws. Each one is put under a
# new tile of its own that holds its far stand-in instead, with this error (and never
# less than this many times the mesh's own, so the mesh still refines after it): the
# engine draws the stand-in until the tile is near enough for that many metres to show,
# and only then asks for the mesh. On a 1600x900 view that is about 5 km (measured
# 2026-11-19: a view north over the city from 2.6 km up went from 6,154 draws and
# 39.5 ms of main thread a frame at an error of 100 to 1,803 draws and 20.2 ms at 60).
FAR_GEOMETRIC_ERROR = 60.0
FAR_ERROR_SHARE = 1.5
FAR_TILE = re.compile(r"(?:^|/)B_0_[0-9]+_[0-9]+\.b3dm\?")
TEXTURES = ("full", "overview", "far")
# Big tileset documents are split into parts that load on demand. A district
# document of 1,939 tiles cost the page 54 ms in one frame (Cesium builds every
# tile's resource URL and bounding volume at once, most of them never visited);
# a mesh whose subtree has at least this many tiles hands its children to a
# part document instead, so a load is a few milliseconds and happens only where
# the camera refines.
SPLIT_MIN_SUBTREE = 48
PART_PATTERN = re.compile(r"^(?P<stem>.+)\.aerodtpart(?P<index>[1-9][0-9]{0,5})\.json$")


def split_tileset(document, min_subtree=SPLIT_MIN_SUBTREE):
    """(top document, {part index: part document}) for a raw tileset document.

    Deterministic: parts are numbered in pre-order of the original tree, so a
    part path always names the same subtree. A mesh tile keeps its content; its
    children move to a part whose root has the tile's volume, error and refine,
    and the tile gets a single child referring to that part.
    """
    document = copy.deepcopy(document)
    stem = None
    parts, numbers, sizes = {}, itertools.count(1), {}

    def size(tile):
        key = id(tile)
        if key not in sizes:
            sizes[key] = 1 + sum(size(child) for child in tile.get("children") or [] if isinstance(child, dict))
        return sizes[key]

    def mesh(tile):
        content = tile.get("content")
        return isinstance(content, dict) and any(
            isinstance(content.get(name), str) and content[name].split("?")[0].endswith(".b3dm") for name in ("uri", "url"))

    def visit(tile, refine):
        if not isinstance(tile, dict):
            return
        refine = tile.get("refine", refine)
        children = [child for child in tile.get("children") or [] if isinstance(child, dict)]
        if children and mesh(tile) and size(tile) - 1 >= min_subtree and isinstance(tile.get("boundingVolume"), dict):
            index = next(numbers)
            error = tile.get("geometricError", 0)
            part_root = {"boundingVolume": copy.deepcopy(tile["boundingVolume"]), "geometricError": error,
                         "refine": refine, "children": children}
            parts[index] = {"asset": copy.deepcopy(document.get("asset") or {"version": "1.0"}),
                            "geometricError": error, "root": part_root}
            tile["children"] = [{"boundingVolume": copy.deepcopy(tile["boundingVolume"]), "geometricError": error,
                                 "refine": refine, "content": {"uri": f"{{stem}}.aerodtpart{index}.json"}}]
        for child in children:
            visit(child, refine)

    visit(document.get("root"), document.get("root", {}).get("refine", "REPLACE") if isinstance(document.get("root"), dict) else "REPLACE")
    return document, parts


def _name_parts(document, stem):
    """Fill the part URIs (relative to the document's own directory)."""
    def walk(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key in ("uri", "url") and isinstance(child, str) and child.startswith("{stem}.aerodtpart"):
                    value[key] = stem + child[len("{stem}"):]
                else:
                    walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)
    walk(document)
    return document


def far_capable(path):
    """Whether a document's first meshes get a far stand-in. Bridges do not: a deck
    filled in to the ground is a wall across the river, and there are few of them."""
    return "bridge" not in posixpath.dirname(path).lower()


def relay_documents(content, upstream, codec="webp"):
    """Every relayed document one upstream tileset document becomes, encoded.

    {path: gzip bytes} for the document itself and for each of its parts,
    exactly as the relay serves them (split, URIs rewritten for `codec`,
    coverage and LOD extras). A pure function of the upstream bytes, so it can
    run in a conversion worker process: parsing, splitting and rewriting a
    2,000-tile district document is CPU-bound Python, and done in the server's
    own threads it holds the GIL the event loop needs. After a restart the
    vertiport prefetch walked 996 such documents and /api/health took 3 s for
    two minutes (2026-09-23): vertiports, routes and every building waited.
    """
    raw = json.loads(content.decode("utf-8-sig"))
    top, parts = split_tileset(raw)
    base = upstream[:-len(".json")]
    stem = posixpath.basename(base)
    documents = {upstream: top, **{f"{base}.aerodtpart{index}.json": part for index, part in parts.items()}}
    # A part hangs under a mesh of its document: only the document itself has first meshes.
    return {path: gzip.compress(VWorldClient._relay_document(_name_parts(document, stem), path, codec, far=path == upstream),
                                compresslevel=1, mtime=0)
            for path, document in documents.items()}
USER_AGENT = "AeroDT/0.1 (local dashboard; V-World relay)"
# Layer name -> file extension V-World serves it as.
TILE_LAYERS = {"Base": "png", "Satellite": "jpeg", "Hybrid": "png", "midnight": "png"}
TILE_LEVELS = (6, 19)
# The service area, generously: anything asked outside it is answered without a request.
COVERAGE = {"lomin": 124.0, "lomax": 132.2, "lamin": 32.8, "lamax": 39.2}
BUILDING_LAYER = "LT_C_BLDGINFO"
# Cells are fixed on this grid so every browser asks for the same boxes and the
# cache answers the second one. 0.01° is about 0.9 km × 1.1 km: well inside the
# 10 km² request limit and two or three pages in the densest districts.
CELL_DEGREES = 0.01
PAGE_SIZE = 1000
MAX_PAGES = 8
# Floors are the usual answer; a surveyed height is rarer and wins when present.
METRES_PER_FLOOR = 3.3
MINIMUM_HEIGHT_M = 3.0


@dataclass(frozen=True)
class TilePayload:
    """One pre-encoded HTTP representation shared by all waiting browsers."""
    content: bytes
    kind: str
    etag: str


def tile_payload(content, kind, *, already_encoded=False):
    # This runs in a worker. GZipMiddleware used to recompress every cache hit
    # at level 9 on the event loop, blocking telemetry along with tile loading.
    encoded = content if already_encoded else gzip.compress(content, compresslevel=1, mtime=0)
    return TilePayload(encoded, kind, 'W/"' + hashlib.sha256(encoded).hexdigest() + '"')


def tile_kind(path):
    if path.endswith('.json'):
        return 'application/json'
    if path.endswith(('.jpg', '.jpeg')):
        return 'image/jpeg'
    if path.endswith('.png'):
        return 'image/png'
    return 'application/octet-stream'


def _tile_record_key(path, texture, codec="webp", apart=False):
    if texture == "far":
        return f"{TILE_FAR_REPRESENTATION_VERSION}:{path}:far"
    if apart:
        return f"{TILE_APART_VERSIONS[codec][not path.endswith('.json')]}:{path}:{texture}:{codec}"
    # Updating display metadata must not discard already converted mesh photos.
    if codec == "webp":
        version = TILE_METADATA_VERSION if path.endswith('.json') else TILE_REPRESENTATION_VERSION
        return f"{version}:{path}:{texture}"
    if codec == "astc":
        version = TILE_ASTC_METADATA_VERSION if path.endswith('.json') else TILE_ASTC_REPRESENTATION_VERSION
    else:
        version = TILE_BC_METADATA_VERSION if path.endswith('.json') else TILE_BC_REPRESENTATION_VERSION
    return f"{version}:{path}:{texture}:{codec}"


def _tile_cache_key(path, texture, codec):
    # WebP keys stay two-part: saved and in-memory entries keep their identity.
    return (path, texture) if codec == "webp" else (path, texture, codec)


def _document_of_joined_meshes(record):
    """A document saved before the meshes were joined, under today's mesh addresses.

    Nothing else in it changed: the tree, its errors and regions are the same.
    """
    if not record:
        return None
    packed, ttl = record
    try:
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        raw = decoder.decompress(packed, MAX_TILE_BYTES + 1)
    except zlib.error:
        return None
    if not decoder.eof or len(raw) > MAX_TILE_BYTES:
        return None
    raw = re.sub(rb'\?v=([67])(?=["&])', lambda found: b'?v=' + TILE_APART_MESHES[found[1]], raw)
    return gzip.compress(raw, compresslevel=1, mtime=0), ttl


def _astc_document_from_bc(record):
    """Reuse the validated, already split BC tree without a provider round trip.

    Only our own compact relay format is accepted. Its versioned paths and
    declaration are the only codec-dependent bytes. Preserve the source TTL.
    """
    if not record:
        return None
    packed, ttl = record
    try:
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        raw = decoder.decompress(packed, MAX_TILE_BYTES + 1)
    except zlib.error:
        return None
    marker = b'"aerodtTextureCodec":"bc"'
    if not decoder.eof or len(raw) > MAX_TILE_BYTES or marker not in raw:
        return None
    raw = raw.replace(marker, b'"aerodtTextureCodec":"astc"')
    for extension, kind in (('.json', 'json'), ('.b3dm', 'mesh')):
        before = extension + '?v=' + TILE_BC_URL_VERSIONS[kind] + '&codec=bc'
        after = extension + '?v=' + TILE_ASTC_URL_VERSIONS[kind] + '&codec=astc'
        raw = raw.replace(before.encode(), after.encode())
    if b'&codec=bc' in raw:
        return None
    return gzip.compress(raw, compresslevel=1, mtime=0), ttl


def _transparent_png():
    """A 1x1 fully transparent PNG, built rather than pasted so it is never corrupt."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    header = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(b"\x00\x00\x00\x00\x00")) + chunk(b"IEND", b""))


TRANSPARENT_PNG = _transparent_png()


class ImageryUnavailable(RuntimeError):
    def __init__(self, retry_after, message="tile provider unavailable"):
        super().__init__(message)
        self.retry_after = max(1, math.ceil(retry_after))


class TileUnavailable(RuntimeError):
    """A 3D tile or document that cannot be had now, and when it is worth asking again."""

    def __init__(self, retry_after, message="3D tile provider unavailable"):
        super().__init__(message)
        self.retry_after = max(1, math.ceil(retry_after))


class ProviderHiccup(RuntimeError):
    """The provider was overloaded twice, or its photo came without its end: this passes, it is no refusal."""


def _upstream_retry_seconds(header):
    if header:
        if re.fullmatch(r"[0-9]{1,12}", header):
            return max(1, int(header))
        try:
            return max(1, math.ceil(parsedate_to_datetime(header).timestamp() - time.time()))
        except (ValueError, TypeError, OverflowError, OSError):
            pass
    return IMAGERY_RETRY_SECONDS


def _imagery_value(content, kind):
    """Cache complete image containers or an explicit WMTS coverage exception."""
    if kind == "image/png" and content.startswith(b"\x89PNG\r\n\x1a\n") and content.endswith(TRANSPARENT_PNG[-12:]):
        return bytes(content), kind
    if kind == "image/jpeg" and content.startswith(b"\xff\xd8\xff") and content.endswith(b"\xff\xd9"):
        return bytes(content), kind
    if kind.startswith("image/") and (not content or content.startswith((b"\x89PNG", b"\xff\xd8\xff"))):
        raise ProviderHiccup("photo without its end")
    if "xml" in kind and len(content) <= 65536:
        document = ElementTree.fromstring(content)
        codes = {item.get("exceptionCode") for item in document.iter() if item.tag.rsplit("}", 1)[-1] == "Exception"}
        if codes and codes <= {"FileNotFound", "TileOutOfRange"}:
            return None
    raise ValueError("invalid imagery response")


def cell_bounds(column, row):
    """The degree box of cell (column, row): lomin, lamin, lomax, lamax."""
    return (round(column * CELL_DEGREES, 6), round(row * CELL_DEGREES, 6),
            round((column + 1) * CELL_DEGREES, 6), round((row + 1) * CELL_DEGREES, 6))


def cell_of(longitude, latitude):
    return (math.floor(float(longitude) / CELL_DEGREES), math.floor(float(latitude) / CELL_DEGREES))


def covered(longitude, latitude):
    return COVERAGE["lomin"] <= longitude <= COVERAGE["lomax"] and COVERAGE["lamin"] <= latitude <= COVERAGE["lamax"]


def cell_covered(column, row):
    lomin, lamin, lomax, lamax = cell_bounds(column, row)
    return covered(lomin, lamin) and covered(lomax, lamax)


def building_height(properties):
    """Metres from the surveyed height, else the floor count, else a low box."""
    try:
        height = float(properties.get("height") or 0)
    except (TypeError, ValueError):
        height = 0.0
    if height > 0:
        return round(height, 1)
    try:
        floors = int(float(properties.get("grnd_flr") or 0))
    except (TypeError, ValueError):
        floors = 0
    return round(max(MINIMUM_HEIGHT_M, floors * METRES_PER_FLOOR), 1)


def simplify_building(feature):
    """One building for the display: the outer ring of each polygon, its holes,
    the height to extrude to and a name. Anything malformed answers None."""
    if not isinstance(feature, dict):
        return None
    geometry = feature.get("geometry") or {}
    properties = feature.get("properties") or {}
    coordinates = geometry.get("coordinates")
    if geometry.get("type") == "Polygon":
        polygons = [coordinates]
    elif geometry.get("type") == "MultiPolygon":
        polygons = coordinates
    else:
        return None
    rings = []
    try:
        for polygon in polygons or []:
            outer = [[round(float(x), 6), round(float(y), 6)] for x, y in polygon[0]]
            if len(outer) < 4:
                continue
            holes = [[[round(float(x), 6), round(float(y), 6)] for x, y in hole] for hole in polygon[1:] if len(hole) >= 4]
            rings.append({"outer": outer, "holes": holes})
    except (TypeError, ValueError):
        return None
    if not rings:
        return None
    try:
        floors = int(float(properties.get("grnd_flr") or 0))
    except (TypeError, ValueError):
        floors = 0
    name = properties.get("bld_nm")
    return {"id": str(feature.get("id") or ""), "name": name.strip() if isinstance(name, str) else "",
            "height_m": building_height(properties), "floors": floors, "rings": rings}


class VWorldClient:
    """Relays tiles and building cells for one API key; caches building cells in memory."""

    def __init__(self, key, domain, *, transport=None, timeout_seconds=20.0, clock=time.monotonic,
                 cell_cache_size=160, cell_ttl_seconds=6 * 3600, tiles_cache_bytes=96 * 1024 * 1024,
                 public_tiles_only=False, tile_records=None, imagery_cache_bytes=24 * 1024 * 1024,
                 texture_workers=None, imagery_cache_entries=None, attended=None):
        if not public_tiles_only and (not isinstance(key, str) or not key.strip()):
            raise ValueError("V-World credential not configured")
        self._key = None if public_tiles_only else key.strip()
        self._domain = domain
        self._transport = transport
        self._timeout = timeout_seconds
        self._clock = clock
        self._client = None
        self._cells = OrderedDict()
        self._cell_cache_size = cell_cache_size
        self._cell_ttl = cell_ttl_seconds
        self._pending = {}
        self._tiles = OrderedDict()
        self.tiles_cache_bytes = 0
        self._tiles_budget = tiles_cache_bytes
        self._tiles_pending = {}
        # A place among the requests on their way (`_tiles_pending`), held until its tile is there.
        self._tile_line = asyncio.Semaphore(TILE_LINE)
        self._document_line = asyncio.Semaphore(DOCUMENT_LINE)
        self._closing = False
        self._index_pending = {}
        self._walks = {}
        self._walked = OrderedDict()
        # Relayed documents of recent upstream documents ({path: gzip bytes} by
        # (upstream, codec)), so a part needs no second download or split even
        # without a disk cache. A dozen district documents at most.
        self._split_documents = OrderedDict()
        self._sources = OrderedDict()
        self._sources_bytes = 0
        self._tile_slots = asyncio.Semaphore(8)
        # Traversal metadata must not wait behind mesh downloads/conversion.
        self._metadata_slots = asyncio.Semaphore(2)
        self._tile_read_slots = asyncio.Semaphore(4)
        # Texture conversion keeps the GIL (see vworld_texture_worker): with a
        # worker pool each lane is a real core; in-process two lanes suffice.
        self._texture_workers = texture_workers
        self._workers_warming = None
        self._workers_first = None
        self._workers_retiring = None
        self._workers_busy = 0
        self._workers_deadline = 0
        # Whether somebody has a map open; the application says (None: nobody is known to).
        self.attended = attended
        lanes = texture_workers.size if texture_workers is not None else 2
        self._texture_slots = asyncio.Semaphore(lanes)
        # BC and WebP pages must not wait on each other's conversions.
        self._bc_texture_slots = asyncio.Semaphore(lanes)
        self._cell_slots = asyncio.Semaphore(3)
        self._tiles_retry = OrderedDict()
        self._preparation_rests_until = 0
        self._tile_records = tile_records
        self._saving = None
        # Keyed imagery is kept only in this client's bounded memory. Browsers
        # that revisit an evicted GPU tile, or share the same view, should not
        # download it from the provider again. This is independent of 3D slots.
        self._imagery = OrderedDict()
        self.imagery_cache_bytes = 0
        self._imagery_budget = max(0, int(imagery_cache_bytes))
        self._imagery_entry_budget = max(1, int(IMAGERY_CACHE_ENTRIES if imagery_cache_entries is None else imagery_cache_entries))
        self._imagery_pending = {}
        self._imagery_slots = asyncio.Semaphore(8)
        self._photos_asked_again, self._second_request_helps = 0, False
        self._imagery_retry = OrderedDict()
        self._imagery_resume_at = 0

    def _http(self):
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout, transport=self._transport, limits=PROVIDER_LIMITS,
                                             headers={"User-Agent": USER_AGENT}, follow_redirects=False)
        return self._client

    async def aclose(self):
        self._closing = True
        pending = (list(self._walks.values()) + list(self._pending.values()) + list(self._tiles_pending.values())
                   + list(self._index_pending.values()) + list(self._imagery_pending.values()))
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        if self._tile_records is not None:
            # Tiles that visitors already have and the disk does not.
            if self._saving is not None:
                await asyncio.gather(self._saving, return_exceptions=True)
                self._saving = None
            await asyncio.to_thread(self._tile_records.write_waiting)
        self._walks.clear()
        self._pending.clear()
        self._tiles_pending.clear()
        self._index_pending.clear()
        self._tiles.clear()
        self._split_documents.clear()
        self._sources.clear()
        self._sources_bytes = 0
        self._tiles_retry.clear()
        self.tiles_cache_bytes = 0
        self._imagery_pending.clear()
        self._imagery.clear()
        self._imagery_retry.clear()
        self._imagery_resume_at = 0
        self.imagery_cache_bytes = 0
        if self._client is not None:
            await self._client.aclose()
            self._client = None
        if self._texture_workers is not None:
            if self._workers_retiring is not None:
                self._workers_retiring.cancel()
                await asyncio.gather(self._workers_retiring, return_exceptions=True)
                self._workers_retiring = None
            await asyncio.to_thread(self._texture_workers.close)
            for name in ("_workers_warming", "_workers_first"):
                if getattr(self, name) is not None:
                    await asyncio.gather(getattr(self, name), return_exceptions=True)
                    setattr(self, name, None)

    # ---------------------------------------------------------------- tiles
    async def tile(self, layer, level, row, column):
        """(bytes, content type) of a tile, or None where V-World has none.
        Raises ValueError for a request the service cannot take at all."""
        if not self._key:
            raise ValueError("V-World credential not configured")
        extension = TILE_LAYERS.get(layer)
        if extension is None:
            raise ValueError("unknown layer")
        if not (TILE_LEVELS[0] <= level <= TILE_LEVELS[1]) or row < 0 or column < 0 or max(row, column) >= 2 ** level:
            raise ValueError("tile out of range")
        key = (layer, level, row, column)
        now = self._clock()
        cached = self._imagery.get(key)
        if cached is not None:
            if cached[0] > now:
                self._imagery.move_to_end(key)
                return cached[1]
            self._forget_imagery(key)
        remaining = max(self._imagery_resume_at, self._imagery_retry.get(key, (0, 0))[0]) - now
        if remaining > 0:
            raise ImageryUnavailable(remaining)
        if key not in self._imagery_pending:
            if len(self._imagery_pending) >= 64:
                raise ImageryUnavailable(1, "tile provider busy")
            task = asyncio.create_task(self._fetch_imagery(key, extension))
            self._imagery_pending[key] = task
            def done(task):
                self._imagery_pending.pop(key, None)
                if not task.cancelled():
                    task.exception()
            task.add_done_callback(done)
        # One caller navigating away must not cancel other viewers' tile.
        return await asyncio.shield(self._imagery_pending[key])

    def _forget_imagery(self, key):
        cached = self._imagery.pop(key)
        if cached[1] is not None:
            self.imagery_cache_bytes -= len(cached[1][0])

    def _remember_imagery(self, key, value):
        size = len(value[0]) if value is not None else 0
        if size > self._imagery_budget:
            return
        if key in self._imagery:
            self._forget_imagery(key)
        while self._imagery and (self.imagery_cache_bytes + size > self._imagery_budget
                                or len(self._imagery) >= self._imagery_entry_budget):
            self._forget_imagery(next(iter(self._imagery)))
        ttl = IMAGERY_CACHE_SECONDS if value is not None else IMAGERY_EMPTY_SECONDS
        self._imagery[key] = (self._clock() + ttl, value)
        self.imagery_cache_bytes += size

    async def _fetch_imagery(self, key, extension):
        layer, level, row, column = key
        try:
            async with self._imagery_slots:
                value = await self._first_photo(f"{WMTS_URL}/{self._key}/{layer}/{level}/{row}/{column}.{extension}")
                self._remember_imagery(key, value)
                self._imagery_retry.pop(key, None)
                return value
        except ImageryUnavailable:
            raise
        except Exception as error:
            passing = isinstance(error, (httpx.TransportError, ProviderHiccup))
            failures = self._imagery_retry.get(key, (0, 0))[1] + 1
            pause = IMAGERY_PAUSES[min(failures, len(IMAGERY_PAUSES)) - 1] if passing else IMAGERY_RETRY_SECONDS
            self._imagery_retry[key] = (self._clock() + pause, failures)
            self._imagery_retry.move_to_end(key)
            while len(self._imagery_retry) > 256:
                self._imagery_retry.popitem(last=False)
            raise ImageryUnavailable(pause) from None

    async def _first_photo(self, url):
        """The photo from whichever of two requests brings it, the second sent only when the first stays silent."""
        tries, second, waited = {asyncio.create_task(self._download_imagery(url))}, None, False
        try:
            done, tries = await asyncio.wait(tries, timeout=SILENT_PHOTO_SECONDS)
            while not done and second is None:
                free = self._photos_asked_again < SILENT_PHOTOS_AT_ONCE and self._imagery_resume_at <= self._clock()
                if free and (self._second_request_helps or not waited):
                    self._photos_asked_again += 1
                    second = asyncio.create_task(self._download_imagery(url))
                    tries.add(second)
                else:
                    waited = True
                    done, tries = await asyncio.wait(tries, timeout=SILENT_PHOTO_SECONDS / 10)
            while True:
                if not done:
                    done, tries = await asyncio.wait(tries, return_when=asyncio.FIRST_COMPLETED)
                failures = [task.exception() for task in done]
                for task, failure in zip(done, failures):
                    if failure is None:
                        if second is not None:
                            self._second_request_helps = task is second
                        return task.result()
                # The provider asked everybody to wait, or nobody is left to wait for.
                asked_to_wait = [failure for failure in failures if isinstance(failure, ImageryUnavailable)]
                if asked_to_wait or not tries:
                    raise (asked_to_wait or failures)[0]
                done = ()
        finally:
            if second is not None:
                self._photos_asked_again -= 1
            for task in tries:
                task.cancel()
            if tries:
                await asyncio.gather(*tries, return_exceptions=True)

    async def _download_imagery(self, url):
        """One photo, asked for once more when the line broke or the provider was overloaded."""
        for attempt in range(2):
            remaining = self._imagery_resume_at - self._clock()
            if remaining > 0:
                raise ImageryUnavailable(remaining)
            try:
                async with self._http().stream("GET", url) as response:
                    header = response.headers.get("retry-after")
                    if response.status_code == 429 or (response.status_code == 503 and header is not None):
                        delay = _upstream_retry_seconds(header)
                        self._imagery_resume_at = max(self._imagery_resume_at, self._clock() + delay)
                        raise ImageryUnavailable(self._imagery_resume_at - self._clock())
                    overloaded = response.status_code in {502, 503, 504} and header is None
                    if attempt or not overloaded:
                        if overloaded:
                            raise ProviderHiccup("tile provider unavailable")
                        kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
                        if response.status_code != 200 or not (kind.startswith("image/") or "xml" in kind):
                            raise RuntimeError("tile provider unavailable")
                        content = bytearray()
                        async for chunk in response.aiter_bytes():
                            content.extend(chunk)
                            if len(content) > MAX_IMAGERY_BYTES:
                                raise RuntimeError("tile exceeds transfer budget")
                        return _imagery_value(content, kind)
            except httpx.TransportError as error:
                # One that was silent for the whole time limit has kept its lane long enough: the
                # page has given up on it by then (15 s) and asks again by itself.
                if attempt or isinstance(error, httpx.TimeoutException):
                    raise
            await asyncio.sleep(SECOND_TRY_SECONDS)

    # ------------------------------------------------------------ buildings
    async def buildings(self, column, row):
        """The buildings of one cell, from memory when it was asked recently."""
        if not self._key:
            raise ValueError("V-World credential not configured")
        key = (int(column), int(row))
        now = self._clock()
        cached = self._cells.get(key)
        if cached is not None and cached["expires"] > now:
            self._cells.move_to_end(key)
            return cached["value"]
        if key not in self._pending:
            if len(self._pending) >= 64:
                raise RuntimeError("Building provider busy")
            task = asyncio.create_task(self._fetch_cell(key))
            self._pending[key] = task
            def done(task):
                self._pending.pop(key, None)
                if not task.cancelled():
                    task.exception()
            task.add_done_callback(done)
        return await asyncio.shield(self._pending[key])

    async def _fetch_cell(self, key):
        async with self._cell_slots:
            return await self._fetch_cell_pages(key)

    async def _fetch_cell_pages(self, key):
        column, row = key
        lomin, lamin, lomax, lamax = cell_bounds(column, row)
        if not cell_covered(column, row):
            value = {"cell": [column, row], "bbox": [lomin, lamin, lomax, lamax], "buildings": [], "total": 0, "truncated": False}
            self._remember(key, value)
            return value
        buildings, total, truncated = [], 0, False
        for page in range(1, MAX_PAGES + 1):
            document = await self._page(f"BOX({lomin},{lamin},{lomax},{lamax})", page)
            status = document.get("status")
            if status == "NOT_FOUND":
                break
            if status != "OK":
                raise RuntimeError("building provider unavailable")
            record = document.get("record") or {}
            total = int(record.get("total") or 0)
            features = (((document.get("result") or {}).get("featureCollection") or {}).get("features")) or []
            for feature in features:
                building = simplify_building(feature)
                if building is not None:
                    buildings.append(building)
            if len(features) < PAGE_SIZE or page * PAGE_SIZE >= total:
                break
        else:
            truncated = True
        value = {"cell": [column, row], "bbox": [lomin, lamin, lomax, lamax], "buildings": buildings,
                 "total": total, "truncated": truncated}
        self._remember(key, value)
        return value

    async def _page(self, box, page):
        response = await self._http().get(DATA_URL, params={
            "service": "data", "version": "2.0", "request": "GetFeature", "data": BUILDING_LAYER,
            "key": self._key, "domain": self._domain, "format": "json", "crs": "EPSG:4326",
            "geomFilter": box, "size": PAGE_SIZE, "page": page})
        if response.status_code != 200:
            raise RuntimeError("building provider unavailable")
        try:
            return response.json().get("response") or {}
        except ValueError:
            raise RuntimeError("building provider unavailable") from None

    def _remember(self, key, value):
        self._cells[key] = {"value": value, "expires": self._clock() + self._cell_ttl}
        self._cells.move_to_end(key)
        while len(self._cells) > self._cell_cache_size:
            self._cells.popitem(last=False)

    # ----------------------------------------------------- textured buildings
    @staticmethod
    def _tile_path(path):
        if (not isinstance(path, str) or len(path) > 500
                or not re.fullmatch(r"[A-Za-z0-9_$/.-]+\.(?:json|b3dm|glb|bin|jpg|jpeg|png|ktx2)", path)
                or path.startswith("/") or any(part in ("", ".", "..") for part in path.split("/"))):
            raise ValueError("Unknown 3D tile")
        return path

    async def tiles3d(self, path, *, texture="full", codec="webp"):
        """Identity bytes for non-HTTP callers; cached bytes stay compressed."""
        payload = await self.tiles3d_payload(path, texture=texture, codec=codec)
        content = await asyncio.to_thread(gzip.decompress, payload.content)
        return content, payload.kind

    async def tiles3d_payload(self, path, *, texture="full", codec="webp", gone=None):
        """One tile as it goes to the page. `gone` (async) says whether the asker has left meanwhile."""
        path = self._tile_path(path)
        if texture not in TEXTURES or (texture != "full" and not path.endswith(".b3dm")):
            raise ValueError("Unknown texture detail")
        if codec not in TILE_CODECS:
            raise ValueError("Unknown texture codec")
        if codec == "astc" and not ASTC_INSTALLED:
            codec = "webp"
        if texture == "far" or not path.endswith((".json", ".b3dm")):
            codec = "webp"  # Only metadata and textured meshes differ by texture codec.
        key = _tile_cache_key(path, texture, codec)
        found = self._tile_at_hand(key)
        if found is None:
            line = self._document_line if path.endswith('.json') else self._tile_line
            await self._place_in_line(line, gone)
            try:
                found = self._tile_at_hand(key)  # another viewer may have brought it during the wait
                if found is None:
                    found = asyncio.create_task(self._fetch_tile3d(path, texture, codec))
                    self._tiles_pending[key] = found
                    place, line = line, None
                    # A disconnected browser cannot leave a completed task held forever.
                    def done(task):
                        self._tiles_pending.pop(key, None)
                        place.release()
                        if not task.cancelled():
                            task.exception()
                    found.add_done_callback(done)
            finally:
                if line is not None:
                    line.release()
        return found if isinstance(found, TilePayload) else await asyncio.shield(found)

    def _tile_at_hand(self, key):
        """A tile from memory, or the request that is bringing it, or None when it must be asked for."""
        cached = self._tiles.get(key)
        if cached and cached[0] > self._clock():
            self._tiles.move_to_end(key)
            return cached[1]
        remaining = self._tiles_retry.get(key, (0, 0))[0] - self._clock()
        if remaining > 0:
            raise TileUnavailable(remaining)
        return self._tiles_pending.get(key)

    async def _place_in_line(self, line, gone):
        """Take a place among the requests on their way, waiting for one if they are all taken."""
        if not line.locked():
            await line.acquire()
            return
        try:
            async with asyncio.timeout(TILE_PATIENCE_SECONDS):
                await line.acquire()
        except TimeoutError:
            raise TileUnavailable(TILE_BUSY_SECONDS, "3D tile provider busy") from None
        # A camera that turned on has cancelled what it asked for. The place goes to somebody
        # who is still looking, and the provider is not asked for a tile nobody wants.
        wanted = False
        try:
            wanted = not self._closing and not (gone is not None and await gone())
        finally:  # cancelled in the middle of the question too: a place lost is lost for good
            if not wanted:
                line.release()
        if not wanted:
            raise TileUnavailable(TILE_BUSY_SECONDS, "3D tile no longer wanted")

    @staticmethod
    def _relay_document(document, path, codec="webp", far=True):
        # The selected format travels with every nested tileset and mesh.
        carried = "" if codec == "webp" else "&codec=" + codec

        def rewrite(value):  # noqa: C901 - one pass over every URI
            if isinstance(value, dict):
                for key, child in list(value.items()):
                    if key in ("uri", "url") and isinstance(child, str):
                        # Files in this service are relative to their tileset.
                        # Foreign hosts, traversal and query-string credentials fail closed.
                        VWorldClient._tile_path(child)
                        target = posixpath.join(posixpath.dirname(path), child)
                        versions = TILE_URL_VERSIONS[codec]
                        version = versions["json" if target.endswith(".json") else "mesh"]
                        if codec == "astc" and not target.endswith((".json", ".b3dm")):
                            # Shared assets have the same URL in cold and BC-derived trees.
                            version = TILE_BC_URL_VERSIONS["mesh"]
                        value[key] = TILES3D_RELAY + VWorldClient._tile_path(target) + "?v=" + version
                        if target.endswith((".json", ".b3dm")):
                            value[key] += carried
                    else:
                        rewrite(child)
            elif isinstance(value, list):
                for child in value:
                    rewrite(child)
        if not isinstance(document, dict) or "root" not in document or "asset" not in document:
            raise RuntimeError("Invalid 3D tile metadata")
        VWorldClient._annotate_coverage(document["root"])
        rewrite(document)
        VWorldClient._expand_empty_lod(document["root"])
        if far and far_capable(path):
            VWorldClient._add_far_level(document["root"])
            # The page reads this from the root document (which holds no mesh itself) to know
            # that distant buildings cost little here and may be drawn further out.
            extras = document.setdefault("extras", {})
            if isinstance(extras, dict):
                extras["aerodtFarError"] = FAR_GEOMETRIC_ERROR
        if codec != "webp":
            # What the page receives, not what it asked for: a page talking to
            # an older relay (which ignores codec) must not assume BC texels.
            extras = document.setdefault("extras", {})
            if isinstance(extras, dict):
                extras["aerodtTextureCodec"] = codec
        # Positions, real mesh LOD errors/refinement and materials stay intact.
        return json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode()

    @staticmethod
    def _annotate_coverage(tile):
        """Expose a real mesh's own region through Cesium's public tile extras.

        Empty spatial indexes and external JSON may cover whole districts while
        containing no displayed mesh. Only binary content can suppress simple
        fallback buildings, and the viewer still requires visible loaded geometry
        and a narrow region before using this hint. Source geometry is unchanged.
        """
        if not isinstance(tile, dict):
            return
        content = tile.get("content")
        if isinstance(content, dict) and any(
                isinstance(content.get(name), str) and content[name].endswith(".b3dm")
                for name in ("uri", "url")):
            region = None
            for volume in (content.get("boundingVolume"), tile.get("boundingVolume")):
                candidate = volume.get("region") if isinstance(volume, dict) else None
                if not isinstance(candidate, list) or len(candidate) != 6:
                    continue
                if not all(isinstance(value, (int, float)) and not isinstance(value, bool)
                           and math.isfinite(value) for value in candidate):
                    continue
                west, south, east, north, minimum, maximum = candidate
                if (-math.pi <= west < east <= math.pi
                        and -math.pi / 2 <= south < north <= math.pi / 2
                        and minimum <= maximum):
                    region = candidate
                    break
            if region is not None:
                extras = tile.setdefault("extras", {})
                if isinstance(extras, dict):
                    extras.setdefault("aerodtCoverageRegion", list(region))
        for child in tile.get("children") or []:
            VWorldClient._annotate_coverage(child)

    @staticmethod
    def _expand_empty_lod(tile, inherited_refine="REPLACE"):
        """An empty spatial index is not a coarse building representation.

        facility_LOD4 has ADD/REPLACE nodes with no content and small errors
        (e.g. 80 m). Cesium can stop at those nodes on zoom-out and select NO
        geometry, even while reporting tilesLoaded. Promote only contentless
        nodes' traversal error; real model errors still choose coarse/fine LOD.
        The finite floor and normal Cesium memory/frustum budgets remain active.
        This modifies display metadata only, not coordinates or building meshes.
        """
        if not isinstance(tile, dict):
            return
        children = tile.get("children") or []
        refine = tile.get("refine", inherited_refine)
        if children and not tile.get("content") and not tile.get("contents"):
            tile["geometricError"] = max(float(tile.get("geometricError") or 0), 4096.0)
        elif children and refine == "REPLACE":
            # A real coarse substitute has finer children. Keep its geometry,
            # but don't spend facade-resolution VRAM on an entire distant city.
            # Leaf and ADD content keep full photos; these never get replaced.
            content = tile.get("content") or {}
            for name in ("uri", "url"):
                uri = content.get(name)
                if isinstance(uri, str) and re.search(r"\.b3dm\?v=\d+", uri) and "texture=" not in uri:
                    content[name] = uri + "&texture=overview"
        for child in children:
            VWorldClient._expand_empty_lod(child, refine)

    @staticmethod
    def _add_far_level(tile, mesh_above=False, inherited_refine="REPLACE"):
        """Put a far stand-in above every coarsest mesh; True if any was added.

        The mesh tile keeps its place, its volume and its neighbours. What it held
        (content, error, children, extras) moves into a single child of the same
        volume, and the tile itself takes the stand-in and the larger error, so the
        engine reaches the mesh by refining, exactly as it reaches every finer mesh.
        Display metadata only: no mesh, position or region is changed.
        """
        if not isinstance(tile, dict):
            return False
        refine = tile.get("refine", inherited_refine)
        content = tile.get("content") if isinstance(tile.get("content"), dict) else {}
        name = next((key for key in ("uri", "url") if isinstance(content.get(key), str)), None)
        uri = content.get(name) if name else None
        mesh = isinstance(uri, str) and ".b3dm?" in uri
        if mesh and not mesh_above and FAR_TILE.search(uri) and isinstance(tile.get("boundingVolume"), dict):
            kept = ("boundingVolume", "transform", "viewerRequestVolume")
            inner = {key: tile.pop(key) for key in list(tile) if key not in kept}
            inner["boundingVolume"] = copy.deepcopy(tile["boundingVolume"])
            inner["refine"] = refine
            error = inner.get("geometricError")
            error = float(error) if isinstance(error, (int, float)) and not isinstance(error, bool) and math.isfinite(error) else 0.0
            # The stand-in covers the same ground as the mesh: it keeps the mesh's coverage
            # hint, so simple fallback buildings are not drawn through it.
            extras = {"aerodtFar": True}
            coverage = inner.get("extras", {}).get("aerodtCoverageRegion") if isinstance(inner.get("extras"), dict) else None
            if coverage is not None:
                extras["aerodtCoverageRegion"] = list(coverage)
            tile.update(geometricError=max(FAR_GEOMETRIC_ERROR, error * FAR_ERROR_SHARE), refine="REPLACE",
                        content={"uri": uri.replace("&texture=overview", "") + "&texture=far"},
                        children=[inner], extras=extras)
            return True
        added = False
        for child in tile.get("children") or []:
            added = VWorldClient._add_far_level(child, mesh_above or mesh, refine) or added
        return added

    def _saved_tile(self, path, texture, codec):
        saved = self._tile_records.get(_tile_record_key(path, texture, codec))
        if not saved and codec != 'webp' and path.endswith('.json'):
            saved = _document_of_joined_meshes(self._tile_records.get(_tile_record_key(path, texture, codec, apart=True)))
            if saved:
                self._tile_records.put(_tile_record_key(path, texture, codec), *saved)
            elif codec == 'astc':
                return _astc_document_from_bc(self._saved_tile(path, texture, 'bc'))
        return saved

    def _local_index(self, east, north, codec):
        from communication.external.vworld_prefetch import local_traversal_index
        missing = []

        def read(path):
            saved = self._saved_tile(self._tile_path(path), 'full', codec)
            if not saved:
                missing.append(path)
            return saved

        suffix = '?v=' + TILE_URL_VERSIONS[codec]['json']
        if codec != 'webp':
            suffix += '&codec=' + codec
        documents, ttl = local_traversal_index(read, east / 100, north / 100, suffix)
        if not documents:
            return None, 0, missing
        return tile_payload(json.dumps(documents, separators=(',', ':')).encode(), 'application/json'), ttl, missing

    def _walk_ahead(self, east, north, codec):
        """Fetch the documents of a new place before the page has found out their names.

        The page learns a document's name from the one before it: root, district, block, part, each
        a turn between page and server on top of the provider's own time. Asked for from here only
        the provider's time remains. The page's requests find theirs done or on the way, in the
        same table and the same lanes; one at a time, so a walk leaves the other lane to them. All of
        it is a guess: once the provider has asked for a pause, a walk asks for nothing more.
        False when there is nothing to expect of a walk: this place has just had one."""
        key = (east, north, codec)
        if self._walked.get(key, 0) > self._clock():
            return False
        if self._closing or key in self._walks or len(self._walks) >= 2:
            return True

        async def walk():
            from communication.external.vworld_prefetch import ROOT, documents_near
            queue, seen = [(0, 0, ROOT)], {ROOT}
            for _ in range(WALK_DOCUMENTS):
                if not queue or self.provider_wants_rest():
                    return
                _, depth, path = heapq.heappop(queue)  # the nearest first, down to its last part
                try:
                    payload = await self.tiles3d_payload(path, codec=codec)
                    named = await asyncio.to_thread(documents_near, payload.content, east / 100, north / 100)
                except (RuntimeError, ValueError, KeyError, TypeError, OSError, zlib.error):
                    continue  # the page meets the same refusal and has its own rules for it
                for metres, child in named:
                    if child not in seen:
                        seen.add(child)
                        heapq.heappush(queue, (metres, depth + 1, child))

        def done(task):
            self._walks.pop(key, None)
            if not task.cancelled():
                task.exception()
                self._walked[key] = self._clock() + WALK_AGAIN_SECONDS
                while len(self._walked) > 256:
                    self._walked.popitem(last=False)

        task = self._walks[key] = asyncio.create_task(walk())
        task.add_done_callback(done)
        return True

    async def tile_index(self, east, north, codec):
        """Optional, bounded first-view metadata shared across fresh clients."""
        if codec not in TILE_CODECS or abs(east) > 18000 or abs(north) > 9000:
            raise ValueError('Unknown map cell')
        if codec == 'astc' and not ASTC_INSTALLED:
            return None
        if self._tile_records is None:
            return None
        self._first_worker()
        key = (f'index:{east}:{north}', 'index', codec)
        cached = self._tiles.get(key)
        if cached and cached[0] > self._clock():
            self._tiles.move_to_end(key)
            return cached[1]

        async def prepare():
            try:
                payload, ttl, missing = await asyncio.to_thread(self._local_index, east, north, codec)
                # What a walk brings belongs in the next answer: one with gaps is not kept.
                growing = bool(missing) and self._walk_ahead(east, north, codec)
                if payload and not growing:
                    self._remember_tile(key, payload, ttl)
                return payload
            except (ValueError, TypeError, ArithmeticError, OSError, AttributeError):
                return None
            finally:
                self._index_pending.pop(key, None)

        if key not in self._index_pending:
            if len(self._index_pending) >= 2:
                return None
            self._index_pending[key] = asyncio.create_task(prepare())
        return await asyncio.shield(self._index_pending[key])

    def _read_tile3d(self, path, texture, codec):
        # Validate and prepare the HTTP response in a single worker visit.
        saved = self._saved_tile(path, texture, codec)
        if saved:
            encoded, remaining = saved
            return tile_payload(encoded, tile_kind(path), already_encoded=True), remaining
        return None

    async def _fetch_tile3d(self, path, texture="full", codec="webp"):
        # Resident disk tiles need no network/texture slot. Bound reads
        # independently so revisiting a view works even during cold downloads.
        if self._tile_records:
            async with self._tile_read_slots:
                saved = await asyncio.to_thread(self._read_tile3d, path, texture, codec)
                if saved:
                    payload, remaining = saved
                    self._remember_tile(_tile_cache_key(path, texture, codec), payload, remaining)
                    return payload
        # Hold the slot through conversion as well: finished downloads waiting
        # for the CPU must not pile up dozens of 32 MB binary buffers.
        slots = self._metadata_slots if path.endswith('.json') else self._tile_slots
        async with slots:
            return await self._fetch_tile3d_body(path, texture, codec)

    async def _convert_tile(self, content, *, overview, codec):
        from communication.external.vworld_texture import modernize_b3dm
        from communication.external.vworld_texture_worker import TextureConversionError
        if self._texture_workers is not None:
            try:
                return await asyncio.to_thread(self._texture_workers.convert, content, overview=overview, codec=codec)
            except TextureConversionError:
                raise  # the tile itself is malformed; converting here fails the same way
            except Exception:
                pass  # no worker could start or one died: convert here instead
        return await asyncio.to_thread(modernize_b3dm, content, overview=overview, codec=codec)

    async def _convert_far(self, content):
        from communication.external.vworld_far import far_b3dm
        from communication.external.vworld_texture_worker import TextureConversionError
        if self._texture_workers is not None:
            try:
                return await asyncio.to_thread(self._texture_workers.far, content)
            except TextureConversionError:
                raise
            except Exception:
                pass  # no worker could start or one died: build it here instead
        return await asyncio.to_thread(far_b3dm, content)

    def _remember_tile(self, key, payload, ttl=3600):
        size = len(payload.content)
        if size > self._tiles_budget:
            return
        old = self._tiles.pop(key, None)
        if old:
            self.tiles_cache_bytes -= len(old[1].content)
        while self._tiles and self.tiles_cache_bytes + size > self._tiles_budget:
            self.tiles_cache_bytes -= len(self._tiles.popitem(last=False)[1][1].content)
        self._tiles[key] = (self._clock() + ttl, payload)
        self.tiles_cache_bytes += size

    def live_tile_requests(self, own=0):
        """Foreground 3D and imagery requests, excluding the caller's own."""
        return max(0, len(self._tiles_pending) - own) + len(self._imagery_pending) + len(self._index_pending)

    def provider_wants_rest(self):
        """Whether the provider has asked for a pause that the idle preparation still keeps."""
        return self._preparation_rests_until > self._clock()

    async def saved_tiles(self, wanted):
        """For each (path, texture, codec) whether the disk has it, in one visit to a worker for all."""
        if self._tile_records is None:
            return [False] * len(wanted)
        keys = [_tile_record_key(path, texture, codec) for path, texture, codec in wanted]
        return await asyncio.to_thread(lambda: [self._tile_records.has(key) for key in keys])

    async def saved_document(self, path, codec):
        """A document's saved copy as it is sent, or None. It takes no place in memory or in a line."""
        if self._tile_records is None:
            return None
        saved = await asyncio.to_thread(self._saved_tile, self._tile_path(path), "full", codec)
        return saved[0] if saved else None

    async def prefetch_tile3d(self, path, *, texture="full", codec="webp", local_only=False):
        """Fetch, convert and save one tile to disk ahead of any browser.

        Answers "cached" (already saved), "fetched" or "failed". Unlike a
        browser request it never enters the memory cache, so a long prefetch
        cannot push the views being flown out of it.
        """
        path = self._tile_path(path)
        if codec not in TILE_CODECS or texture not in TEXTURES or (texture != "full" and not path.endswith(".b3dm")):
            raise ValueError("Unknown texture variant")
        if texture == "far" or not path.endswith((".json", ".b3dm")):
            codec = "webp"
        if local_only and (codec not in ('webp', 'astc') or texture == 'far' or not path.endswith('.b3dm')):
            return "failed"
        if self._tile_records is None:
            return "failed"
        record = _tile_record_key(path, texture, codec)
        if await asyncio.to_thread(self._tile_records.has, record):
            return "cached"
        key = _tile_cache_key(path, texture, codec)
        if key in self._tiles_pending:
            return "fetched"  # a browser is fetching it right now
        try:
            slots = self._metadata_slots if path.endswith('.json') else self._tile_slots
            async with slots:
                payload = await self._fetch_tile3d_body(path, texture, codec, remember=False, local_only=local_only)
                if payload is None:
                    return "failed"
        except RuntimeError:
            return "failed"
        return "fetched"

    def _remember_documents(self, upstream, codec, documents):
        key = (upstream, codec)
        self._split_documents[key] = documents
        self._split_documents.move_to_end(key)
        while len(self._split_documents) > 12:
            self._split_documents.popitem(last=False)

    async def _relay_documents(self, content, upstream, codec):
        """relay_documents in a conversion worker process, else in a thread."""
        if self._texture_workers is not None:
            try:
                return await asyncio.to_thread(self._texture_workers.relay_documents, content, upstream, codec)
            except Exception:
                pass  # no worker could start, one died, or the document is bad: the same work here decides
        return await asyncio.to_thread(relay_documents, content, upstream, codec)

    async def _save(self, path, texture, codec, content, *, now=False):
        """Keep a copy on disk without letting the visitor wait for it.

        The store answers for the copy from the moment it has it, so nobody fetches the tile again
        meanwhile. Only with too many waiting already, or `now`, does the caller wait for the disk."""
        key = _tile_record_key(path, texture, codec)
        if now or not self._tile_records.put_later(key, content):
            await asyncio.to_thread(self._tile_records.put, key, content)
        elif self._saving is None or self._saving.done():
            self._saving = asyncio.create_task(self._write_copies())

    async def _write_copies(self):
        # One writer. Copies are handed over on this loop, so none can slip in unseen at its end.
        while self._tile_records.waiting():
            await asyncio.to_thread(self._tile_records.write_waiting)

    async def _save_documents(self, documents, texture, codec, skip, *, now=False):
        # A part asked for later is then a disk read, never a second download.
        for path, encoded in documents.items():
            if path != skip:
                await self._save(path, texture, codec, encoded, now=now)

    def _take_source(self, upstream):
        """A provider file kept for its second form, or None. It is kept no longer after that."""
        while self._sources and next(iter(self._sources.values()))[0] <= self._clock():
            self._sources_bytes -= len(self._sources.popitem(last=False)[1][1])  # the oldest is the first
        held = self._sources.pop(upstream, None)
        if held is None:
            return None
        self._sources_bytes -= len(held[1])
        return held[1]

    async def _source_tile3d(self, upstream):
        content = self._take_source(upstream)
        if content is None:
            content = await self._download_tile3d(upstream)
            if FAR_TILE.search(upstream + "?"):
                self._take_source(upstream)
                self._sources[upstream] = (self._clock() + SOURCE_SECONDS, content)
                self._sources_bytes += len(content)
                while self._sources_bytes > SOURCE_BYTES:
                    self._sources_bytes -= len(self._sources.popitem(last=False)[1][1])
        return content

    async def _download_tile3d(self, upstream):
        """Keep a selected mesh or index alive through one interrupted transfer."""
        for attempt in range(2):
            try:
                async with self._http().stream("GET", TILES3D_URL + upstream) as response:
                    if response.status_code == 200:
                        content = bytearray()
                        async for chunk in response.aiter_bytes():
                            content.extend(chunk)
                            if len(content) > MAX_TILE_BYTES:
                                raise RuntimeError("3D tile exceeds transfer budget")
                        return bytes(content)
                    header = response.headers.get("retry-after")
                    if response.status_code == 429 or header is not None:
                        # For a visitor this one tile rests. The idle preparation has thousands more
                        # to ask for, each refused in its turn: it stops altogether for a while.
                        rest = max(PREPARATION_REST_SECONDS, _upstream_retry_seconds(header))
                        self._preparation_rests_until = max(self._preparation_rests_until, self._clock() + rest)
                    if response.status_code not in {408, 502, 503, 504} or header is not None:
                        raise RuntimeError("3D tile provider unavailable")
                    if attempt:
                        raise ProviderHiccup("3D tile provider unavailable")
            except httpx.TransportError:
                if attempt:
                    raise
            # The shared request keeps its existing lane. Waiting viewers cannot
            # start parallel retries or duplicate texture conversion.
            await asyncio.sleep(SECOND_TRY_SECONDS)

    async def _retire_workers(self):
        # One timer for a whole burst, even when thousands of tiles arrive.
        # Use wall time rather than simulation time, including when paused.
        loop = asyncio.get_running_loop()
        while True:
            await asyncio.sleep(max(0, self._workers_deadline - loop.time()))
            if self._workers_busy or not (self._workers_warming is None or self._workers_warming.done()):
                self._workers_deadline = loop.time() + TILE_WORKER_IDLE_SECONDS
            elif loop.time() >= self._workers_deadline:
                # While somebody has a map open one converter stays: the next place they fly to
                # needs it at once, and its first building waited for an interpreter to start.
                keep = 1 if self.attended is not None and self.attended() else 0
                drained = await asyncio.to_thread(self._texture_workers.retire_idle, keep)
                if drained and not self._workers_busy and loop.time() >= self._workers_deadline:
                    self._workers_warming = None  # the next miss starts what is missing
                    if not keep:
                        return
                self._workers_deadline = loop.time() + TILE_WORKER_IDLE_SECONDS

    def _watch_workers(self):
        self._workers_deadline = asyncio.get_running_loop().time() + TILE_WORKER_IDLE_SECONDS
        if self._workers_retiring is None or self._workers_retiring.done():
            self._workers_retiring = asyncio.create_task(self._retire_workers())

    def _first_worker(self):
        """One converter for a page that has just come: starting it takes a quarter of a second,
        which the first building of a new place spent waiting. The others start with that building."""
        if self._closing or self._texture_workers is None or self.attended is None:
            return
        if self._workers_first is None or self._workers_first.done():
            self._workers_first = asyncio.create_task(asyncio.to_thread(self._texture_workers.warm, 1))
            self._watch_workers()

    def _saved_facade(self, path, texture, codec):
        # The same form with its meshes still apart needs only the join. For another
        # device, whole pictures come before the ones the join has cut.
        sources = {'bc': [('bc', True)], 'astc': [('astc', True), ('bc', True), ('bc', False)], 'webp': [('bc', True), ('bc', False)]}
        for source, apart in sources[codec]:
            saved = self._tile_records.get(_tile_record_key(path, texture, source, apart))
            if not saved:
                continue
            decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
            data = decoder.decompress(saved[0], MAX_TILE_BYTES + 1)
            if decoder.eof and len(data) <= MAX_TILE_BYTES and data.startswith(b'b3dm'):
                return data
        return None

    async def _facade_from_disk(self, path, texture, codec):
        # Same public mesh, different GPU. Avoid downloading Crunch again.
        # Failed or unsupported local inputs still have the provider path.
        try:
            async with self._tile_read_slots:
                source = await asyncio.to_thread(self._saved_facade, path, texture, codec)
            if source is not None:
                async with (self._bc_texture_slots if codec == 'bc' else self._texture_slots):
                    return await self._convert_tile(source, overview=texture == 'overview', codec=codec)
        except (OSError, RuntimeError, ValueError, TypeError, KeyError, IndexError, zlib.error):
            pass
        return None

    async def _fetch_tile3d_body(self, path, texture="full", codec="webp", remember=True, *, local_only=False):
        key = _tile_cache_key(path, texture, codec)
        part = PART_PATTERN.match(path) if path.endswith(".json") else None
        upstream = f"{part.group('stem')}.json" if part else path
        needs_worker = False
        try:
            documents = self._split_documents.get((upstream, codec)) if part else None
            if documents is not None:
                # A part comes from its document, already fetched for its parent.
                self._split_documents.move_to_end((upstream, codec))
                encoded = documents.get(path)
                if encoded is None:
                    raise RuntimeError("Unknown tileset part")
                payload = await asyncio.to_thread(tile_payload, encoded, "application/json", already_encoded=True)
                if remember:
                    self._remember_tile(key, payload)
                if self._tile_records:
                    await self._save(path, texture, codec, payload.content, now=not remember)
                self._tiles_retry.pop(key, None)
                return payload
            # A saved flight often needs no conversion at all. Only a miss
            # that needs an actual document or mesh starts the interpreters.
            # Overlap their launch with the first upstream network round trip.
            needs_worker = self._texture_workers is not None and upstream.endswith((".json", ".b3dm"))
            if needs_worker:
                self._workers_busy += 1
                if self._workers_warming is None:
                    self._workers_warming = asyncio.create_task(asyncio.to_thread(self._texture_workers.warm))
            local = None
            if texture != 'far' and path.endswith('.b3dm') and self._tile_records:
                local = await self._facade_from_disk(path, texture, codec)
            if local_only and local is None:
                return None
            content = local if local is not None else await self._source_tile3d(upstream)
            kind = "application/octet-stream"
            encoded = False
            if path.endswith(".json"):
                documents = await self._relay_documents(content, upstream, codec)
                if path not in documents:
                    raise RuntimeError("Unknown tileset part")
                self._remember_documents(upstream, codec, documents)
                if self._tile_records:
                    await self._save_documents(documents, texture, codec, path, now=not remember)
                content, kind, encoded = documents[path], "application/json", True
            elif path.endswith(".b3dm") and texture == "far":
                async with self._texture_slots:
                    content = await self._convert_far(content)
            elif path.endswith(".b3dm") and local is None:
                async with (self._bc_texture_slots if codec == "bc" else self._texture_slots):
                    content = await self._convert_tile(content, overview=texture == "overview", codec=codec)
            elif path.endswith(".glb") and not content.startswith(b"glTF"):
                raise RuntimeError("Invalid 3D tile")
            elif path.endswith((".jpg", ".jpeg")):
                kind = "image/jpeg"
            elif path.endswith(".png"):
                kind = "image/png"
            payload = await asyncio.to_thread(tile_payload, content, kind, already_encoded=encoded)
            if remember:
                self._remember_tile(key, payload)
            if self._tile_records:
                await self._save(path, texture, codec, payload.content, now=not remember)
            self._tiles_retry.pop(key, None)
            return payload
        except Exception as error:
            self._take_source(upstream)  # whatever was wrong with it, the next try gets a new one
            failures = self._tiles_retry.get(key, (0, 0))[1] + 1
            passing = isinstance(error, (httpx.TransportError, ProviderHiccup))
            pause = TILE_PAUSES[min(failures, len(TILE_PAUSES)) - 1] if passing else TILE_MISSING_SECONDS
            self._tiles_retry[key] = (self._clock() + pause, failures)
            self._tiles_retry.move_to_end(key)
            while len(self._tiles_retry) > 256:
                self._tiles_retry.popitem(last=False)
            raise TileUnavailable(pause) from None
        finally:
            if needs_worker:
                self._workers_busy -= 1
                self._watch_workers()
