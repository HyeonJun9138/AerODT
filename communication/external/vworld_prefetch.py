"""V-World precise 3D tiles fetched ahead of time around fixed places and along the ways between them.

Around a vertiport the operator takes off, lands and looks around at low
height, and every tile there costs a provider download plus a facade
conversion the first time anybody asks for it. This walks the same relayed
tileset documents a browser would (so every variant it saves is exactly the
one a browser will ask for: codec, texture detail, URL) and saves every mesh
whose region reaches within `radius_m` of a place, nearest first, into the
relay's disk cache. Further out, to `far_radius_m`, it saves only the far
stand-ins (vworld_far): what a look across the city from a vertiport is drawn
with, a few dozen kilobytes each. Then the copies for phones are made from
what is saved, and after all of that the desktop's tiles along the routes, whose
passengers see new houses for the whole of a flight. It never enters the
memory cache, takes at most `concurrency` provider slots, and waits whenever a
browser is loading tiles: the operator's own view always goes first.

Display data only: nothing about the places or the simulation is changed.
"""
import asyncio
import gzip
import heapq
import itertools
import json
import math
import time
import zlib
from urllib.parse import parse_qs

import numpy as np

RELAY = "/api/visualization/vworld/3d/"
ROOT = "vworld_3d_facility.json"
EARTH_RADIUS_M = 6378137.0
# How far out the stand-ins are saved: as far as the page ever draws them
# (building_streaming.js FAR_RANGE_CEILING). Each costs one download of the provider's
# coarsest mesh (0.2-1.5 MB) the first time, and there are not many: 5,600 within 30 km
# of 39 places, 1,850 of them within 6 km, 160 MB saved.
FAR_RADIUS_M = 30000.0
# How many saved tiles are looked up in one visit to the disk. A pass over a prepared
# network is a few hundred thousand of them, each a tenth of a millisecond.
LOOK_UP = 16
# How long the network must rest after an edit before the preparation follows it.
SETTLE_S = 60.0
# After so many tiles in a row that would not come, a provider that is away is given a minute:
# it is not asked for a whole network in vain.
FAILURES_IN_A_ROW = 8
REST_S = 60.0
# The preparation ends early rather than take the last of a disk: what lies along the routes of a
# network of 28 vertiports and 486 links is 49,000 tiles, about 16 GB, and four hours of asking for them.
PREFETCH_LEAVES_FREE = 20 * 1024 ** 3


def _relay_target(uri):
    """(path, texture, codec) of a relayed content URI, or None if foreign."""
    if not isinstance(uri, str) or not uri.startswith(RELAY):
        return None
    path, _, query = uri[len(RELAY):].partition("?")
    params = parse_qs(query)
    asked = params.get("texture", ["full"])[0]
    texture = asked if asked in ("overview", "far") else "full"
    codec = params.get("codec", ["webp"])[0]
    return path, texture, codec


def _load(content):
    return json.loads(gzip.decompress(content))


def region_distance_m(region, longitude, latitude):
    """Ground distance (m) from a place (degrees) to a region (radians)."""
    west, south, east, north = region[:4]
    lon, lat = math.radians(longitude), math.radians(latitude)
    dx = max(west - lon, 0.0, lon - east) * EARTH_RADIUS_M * math.cos(lat)
    dy = max(south - lat, 0.0, lat - north) * EARTH_RADIUS_M
    return math.hypot(dx, dy)


def points_along(ways, every_m=1000.0):
    """Points at most `every_m` apart on each straight way between two places (degrees), every way once."""
    points = {}
    for way in ways:
        (lon, lat), (to_lon, to_lat) = sorted(way)  # there and back see the same houses
        metres = math.radians(math.hypot((to_lon - lon) * math.cos(math.radians((lat + to_lat) / 2)), to_lat - lat)) * EARTH_RADIUS_M
        steps = max(1, math.ceil(metres / every_m))
        for step in range(steps + 1):
            points[lon + (to_lon - lon) * step / steps, lat + (to_lat - lat) * step / steps] = None
    return list(points)


class _Nearest:
    """`region_distance_m` to the nearest of many points at once: a pass asks for a quarter of a
    million tiles and, with the routes, 800 points."""

    def __init__(self, points):
        lon, lat = np.radians(np.array(list(points), float).reshape(-1, 2)).T
        self.lon, self.lat, self.east_m = lon, lat, np.cos(lat) * EARTH_RADIUS_M

    def __call__(self, region):
        if not self.lon.size:
            return math.inf
        if not (isinstance(region, list) and len(region) >= 4):
            return 0.0  # no region: keep walking, it may contain places
        west, south, east, north = region[:4]
        dx = np.maximum(np.maximum(west - self.lon, self.lon - east), 0.0) * self.east_m
        dy = np.maximum(np.maximum(south - self.lat, self.lat - north), 0.0) * EARTH_RADIUS_M
        return math.sqrt(float((dx * dx + dy * dy).min()))


def documents_named(root, longitude, latitude, reach_m=2000):
    """[(metres away, path)] of the documents a tile tree refers to within reach of a place."""
    named, stack = [], [root]
    while stack:
        tile = stack.pop()
        if not isinstance(tile, dict):
            continue
        region = (tile.get('boundingVolume') or {}).get('region')
        metres = region_distance_m(region, longitude, latitude) if region and len(region) >= 4 else 0
        if metres > reach_m:
            continue
        content = tile.get('content') or {}
        child = _relay_target(content.get('uri') or content.get('url'))
        if child and child[0].endswith('.json'):
            named.append((metres, child[0]))
        stack.extend(tile.get('children') or [])
    return named


def documents_near(content, longitude, latitude):
    """`documents_named` of one relayed document as it is sent. Unpacks and parses: not on the event loop."""
    return documents_named(_load(content)['root'], longitude, latitude)


def local_traversal_index(read, longitude, latitude, suffix):
    """Return nearby cached JSON texts in dependency order. No provider I/O.

    A browser entering Seoul otherwise needs up to six request round trips
    before it can name even one mesh. Keep the split documents intact so
    Cesium still builds just the subtrees it sees, on separate frames.
    """
    queue = [(0, 0, ROOT)]
    visited, documents = set(), {}
    remaining, lifetime = 1536 * 1024, 3600
    while queue and len(visited) < 48 and remaining > 0:
        depth, _, path = heapq.heappop(queue)
        if path in visited:
            continue
        visited.add(path)
        try:
            saved = read(path)
            if not saved:
                continue
            packed, ttl = saved
            decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
            raw = decoder.decompress(packed, remaining + 1)
            if len(raw) > remaining or not decoder.eof:
                continue
            text = raw.decode('utf-8')
            root = json.loads(text)['root']
        except (ValueError, OSError, KeyError, TypeError, zlib.error):
            continue  # Ordinary tile requests can fill any gap later.
        remaining -= len(raw)
        lifetime = min(lifetime, ttl)
        documents[RELAY + path + suffix] = text
        for metres, child in documents_named(root, longitude, latitude):
            if child not in visited:
                heapq.heappush(queue, (depth + 1, metres, child))
    return documents, lifetime


class VWorldPrefetch:
    def __init__(self, client, *, codec="bc", radius_m=1500.0, far_radius_m=FAR_RADIUS_M, concurrency=2, idle_wait_s=0.5,
                 pace_s=0.05, clock=time.time, sleep=asyncio.sleep, webp_radius_m=0, astc_radius_m=0):
        self.client = client
        self.codec = codec
        self.radius_m = float(radius_m)
        self.webp_radius_m = min(self.radius_m, max(0, float(webp_radius_m)))
        self.astc_radius_m = min(self.radius_m, max(0, float(astc_radius_m)))
        # Never smaller than the circle everything is saved in: 0 keeps the stand-ins to it.
        self.far_radius_m = max(self.radius_m, float(far_radius_m or 0))
        self.concurrency = max(1, int(concurrency))
        self.idle_wait_s = idle_wait_s
        # A pause after every document walked: the walk is background work and
        # after a restart it is thousands of documents.
        self.pace_s = pace_s
        self.clock = clock
        self.sleep = sleep
        self._inflight = 0
        self._failures = 0
        self._go_on = None
        self.status = {"state": "idle", "places": 0, "way_points": 0, "documents": 0, "tiles": 0, "cached": 0, "fetched": 0,
                       "failed": 0, "started": None, "finished": None}

    async def _document(self, path):
        """One relayed document as it is sent."""
        while True:
            # Documents wait for the browser as meshes do: a restart used to
            # walk them while the operator's first view was still loading.
            await self._wait_for_quiet()
            # Its saved copy without a place in memory: thousands of them would push out the views being flown.
            saved = await self.client.saved_document(path, self.codec)
            if saved is not None:
                return saved
            try:
                return (await self.client.tiles3d_payload(path, texture="full", codec=self.codec)).content
            except RuntimeError as error:
                if "busy" not in str(error):
                    raise
                await self.sleep(self.idle_wait_s)

    def _wanted(self, content, near, along):
        """(documents to open, [(key, row)] of tiles to save) named by one document. Not loop work: a district
        document takes milliseconds to unpack, parse and measure."""
        documents, meshes = [], []
        stack = [_load(content).get("root")]
        while stack:
            tile = stack.pop()
            if not isinstance(tile, dict):
                continue
            region = (tile.get("boundingVolume") or {}).get("region")
            place, way = near(region), along(region)
            distance = min(place, way)
            if distance > self.far_radius_m:
                continue
            outside = distance > self.radius_m
            content = tile.get("content") or {}
            target = _relay_target(content.get("uri") or content.get("url"))
            if target:
                child, texture, codec = target
                if child.endswith(".json"):
                    documents.append(child)
                elif child.endswith(".b3dm") and (texture == "far" or not outside):
                    own = (content.get("boundingVolume") or {}).get("region")
                    if own:
                        place, way = near(own), along(own)
                    on_the_way = texture != "far" and place > self.radius_m
                    meshes.append(((child, texture, codec), (on_the_way, place)))
                if outside and child.endswith(".b3dm"):
                    continue
            stack.extend(tile.get("children") or [])
        return documents, meshes

    async def collect(self, places, ways=()):
        """Mesh variants to save: [(on the way, metres to the nearest place, path, texture, codec)].

        First everything round the places, nearest first, with the stand-ins further out; then
        what only the ways between them pass. Between the radius and the far radius only stand-ins
        are taken, and nothing under one is opened: the meshes it stands for are not wanted out
        there.
        """
        meshes, queue, seen = {}, [ROOT], set()
        near, along = _Nearest(places), _Nearest(ways)
        while queue and self._may_go_on():
            path = queue.pop()
            if path in seen:
                continue
            seen.add(path)
            try:
                documents, named = await asyncio.to_thread(self._wanted, await self._document(path), near, along)
            except (RuntimeError, ValueError, OSError, KeyError, TypeError, AttributeError):
                continue
            self.status["documents"] += 1
            queue.extend(documents)
            for key, row in named:
                meshes[key] = min(row, meshes.get(key, row))
            await self.sleep(self.pace_s)
        return await asyncio.to_thread(self._in_order, meshes)

    @staticmethod
    def _in_order(meshes):
        # Ring by ring: one sort of all of them held every other thread for a fifth of a second.
        rings = {}
        for key, (on_the_way, distance) in meshes.items():
            rings.setdefault((on_the_way, distance // 100), []).append((on_the_way, distance, *key))
        return [row for ring in sorted(rings) for row in sorted(rings[ring])]

    async def _wait_for_quiet(self):
        # A browser's tile requests always go first (a prefetch is never among
        # them: it does not pass through the relay's shared request table).
        while self.client.live_tile_requests() > 0 or self.client.provider_wants_rest():
            await self.sleep(self.idle_wait_s)

    def _may_go_on(self):
        return self._go_on is None or bool(self._go_on())

    def _count(self, result, codec, local_only, amount=1):
        if local_only:
            result = codec + '_' + ('converted' if result == 'fetched' else result)
        self.status[result] = self.status.get(result, 0) + amount

    async def _one(self, path, texture, codec, *, local_only=False):
        await self._wait_for_quiet()
        self._inflight += 1
        try:
            if local_only:
                result = await self.client.prefetch_tile3d(path, texture=texture, codec=codec, local_only=True)
            else:
                result = await self.client.prefetch_tile3d(path, texture=texture, codec=codec)
        except (ValueError, RuntimeError):
            result = "failed"
        finally:
            self._inflight -= 1
        self._count(result, codec, local_only)
        if not local_only:
            self._failures = self._failures + 1 if result == "failed" else 0
            if self._failures and self._failures % FAILURES_IN_A_ROW == 0:
                await self.sleep(REST_S)

    async def _save(self, tiles, *, local_only=False):
        """Save every (path, texture, codec) that is not saved yet, in their order."""
        # A few workers share one line: never tens of thousands of waiting tasks at once.
        line = iter(tiles)

        async def worker():
            while (batch := list(itertools.islice(line, LOOK_UP))) and self._may_go_on():
                await self._wait_for_quiet()
                saved = await self.client.saved_tiles(batch)
                for tile, there in zip(batch, saved):
                    if there:
                        self._count("cached", tile[2], local_only)
                    elif self._may_go_on():
                        await self._one(*tile, local_only=local_only)

        await asyncio.gather(*(worker() for _ in range(self.concurrency)))

    async def run(self, places, ways=(), *, go_on=None):
        """Save what is seen round `places` and from the points `ways` between them, while `go_on()`."""
        def finite(points):
            return [(float(lon), float(lat)) for lon, lat in points if math.isfinite(float(lon)) and math.isfinite(float(lat))]
        places, ways = finite(places), finite(ways)
        self._go_on = go_on
        self.status.clear()
        self.status.update(state="collecting", places=len(places), way_points=len(ways), documents=0, tiles=0, cached=0,
                           fetched=0, failed=0, started=self.clock(), finished=None)
        if places:
            meshes = await self.collect(places, ways)
            self.status.update(tiles=len(meshes))
            for part in (False, True):
                rows = [row for row in meshes if row[0] is part]
                if not rows:
                    continue
                self.status.update(state="fetching")
                await self._save(row[2:5] for row in rows)
                # Only use the completed disk pass. The first phone need not pay for
                # conversion; a missing BC source never starts a second download.
                # Both mobile representations share the bounded pool and the order.
                variants = [(codec, radius) for codec, radius in (('astc', self.astc_radius_m), ('webp', self.webp_radius_m)) if radius]
                if variants:
                    self.status.update(state="converting")
                    await self._save(((path, texture, variant) for _, distance, path, texture, codec in rows
                                      if texture != 'far' and codec == 'bc'
                                      for variant, radius in variants if distance <= radius), local_only=True)
        self.status.update(state="done" if self._may_go_on() else "stopped", finished=self.clock())
        return self.status

    async def follow(self, network, places, *, room=lambda: True, report=None, settle_s=SETTLE_S):
        """Run, and again whenever the network has changed: `network()` is a cheap mark of its state,
        `places()` (called in a worker) its (places, points along the ways), `room()` whether the disk
        may take more. What is saved already is only looked up."""
        prepared = object()
        while True:
            state = network()
            if state != prepared:
                prepared = state
                found = await asyncio.to_thread(places)
                if report is not None:
                    await report('started', dict(places=len(found[0]), way_points=len(found[1]), radius_m=self.radius_m,
                                                 far_radius_m=self.far_radius_m))
                status = await self.run(*found, go_on=lambda: network() == prepared and room())
                if report is not None:
                    await report('finished', dict(status))
            # Edits come in rows: the next look is a while after this pass or the edit that ended it.
            await self.sleep(settle_s)
