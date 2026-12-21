"""V-World precise 3D tiles fetched ahead of time around fixed places.

Around a vertiport the operator takes off, lands and looks around at low
height, and every tile there costs a provider download plus a facade
conversion the first time anybody asks for it. This walks the same relayed
tileset documents a browser would (so every variant it saves is exactly the
one a browser will ask for: codec, texture detail, URL) and saves every mesh
whose region reaches within `radius_m` of a place, nearest first, into the
relay's disk cache. Further out, to `far_radius_m`, it saves only the far
stand-ins (vworld_far): what a look across the city from a vertiport is drawn
with, a few kilobytes each. It never enters the memory cache, takes at most
`concurrency` provider slots, and waits whenever a browser is loading tiles:
the operator's own view always goes first.

Display data only: nothing about the places or the simulation is changed.
"""
import asyncio
import gzip
import heapq
import json
import math
import time
import zlib
from urllib.parse import parse_qs

RELAY = "/api/visualization/vworld/3d/"
ROOT = "vworld_3d_facility.json"
EARTH_RADIUS_M = 6378137.0
# How far out the stand-ins are saved. Each costs one download of the provider's
# coarsest mesh (0.2-1.5 MB) the first time, so this is a circle, not the country.
FAR_RADIUS_M = 6000.0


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
        stack = [root]
        while stack:
            tile = stack.pop()
            if not isinstance(tile, dict):
                continue
            region = (tile.get('boundingVolume') or {}).get('region')
            metres = region_distance_m(region, longitude, latitude) if region and len(region) >= 4 else 0
            if metres > 2000:
                continue
            content = tile.get('content') or {}
            child = _relay_target(content.get('uri') or content.get('url'))
            if child and child[0].endswith('.json') and child[0] not in visited:
                heapq.heappush(queue, (depth + 1, metres, child[0]))
            stack.extend(tile.get('children') or [])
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
        # after a restart it is hundreds of documents (996 around 18 vertiports).
        self.pace_s = pace_s
        self.clock = clock
        self.sleep = sleep
        self._inflight = 0
        self.status = {"state": "idle", "places": 0, "documents": 0, "tiles": 0, "cached": 0, "fetched": 0,
                       "failed": 0, "started": None, "finished": None}

    def _near(self, region, places):
        if not (isinstance(region, list) and len(region) >= 4):
            return 0.0  # no region: keep walking, it may contain places
        return min(region_distance_m(region, lon, lat) for lon, lat in places)

    async def _document(self, path):
        while True:
            # Documents wait for the browser as meshes do: a restart used to
            # walk them while the operator's first view was still loading.
            await self._wait_for_quiet()
            try:
                payload = await self.client.tiles3d_payload(path, texture="full", codec=self.codec)
                # Unpacking and parsing a district document is not loop work.
                return await asyncio.to_thread(_load, payload.content)
            except RuntimeError as error:
                if "busy" not in str(error):
                    raise
                await self.sleep(self.idle_wait_s)

    async def collect(self, places):
        """Mesh variants within the radius, nearest first: [(distance, path, texture, codec)].

        Between the radius and the far radius only stand-ins are taken, and nothing
        under one is opened: the meshes it stands for are not wanted out there.
        """
        meshes, queue, seen = {}, [ROOT], set()
        while queue:
            path = queue.pop()
            if path in seen:
                continue
            seen.add(path)
            try:
                document = await self._document(path)
            except (RuntimeError, ValueError, OSError):
                continue
            self.status["documents"] += 1
            stack = [document.get("root")]
            while stack:
                tile = stack.pop()
                if not isinstance(tile, dict):
                    continue
                distance = self._near((tile.get("boundingVolume") or {}).get("region"), places)
                if distance > self.far_radius_m:
                    continue
                outside = distance > self.radius_m
                content = tile.get("content") or {}
                target = _relay_target(content.get("uri") or content.get("url"))
                if target:
                    child, texture, codec = target
                    if child.endswith(".json"):
                        queue.append(child)
                    elif child.endswith(".b3dm") and (texture == "far" or not outside):
                        near = self._near((content.get("boundingVolume") or {}).get("region")
                                          or (tile.get("boundingVolume") or {}).get("region"), places)
                        key = (child, texture, codec)
                        meshes[key] = min(near, meshes.get(key, math.inf))
                    if outside and child.endswith(".b3dm"):
                        continue
                stack.extend(tile.get("children") or [])
            await self.sleep(self.pace_s)
        return sorted((distance, *key) for key, distance in meshes.items())

    async def _wait_for_quiet(self):
        # A browser's tile requests always go first (a prefetch is never among
        # them: it does not pass through the relay's shared request table).
        while self.client.live_tile_requests() > 0:
            await self.sleep(self.idle_wait_s)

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
        if local_only:
            result = codec + '_' + ('converted' if result == 'fetched' else result)
        self.status[result] = self.status.get(result, 0) + 1

    async def run(self, places):
        places = [(float(lon), float(lat)) for lon, lat in places
                  if math.isfinite(float(lon)) and math.isfinite(float(lat))]
        self.status.update(state="collecting", places=len(places), started=self.clock(), finished=None)
        if not places:
            self.status.update(state="done", finished=self.clock())
            return self.status
        meshes = await self.collect(places)
        self.status.update(state="fetching", tiles=len(meshes))
        # A few workers share one nearest-first line: never tens of thousands
        # of waiting tasks at once.
        line = iter(meshes)

        async def worker():
            for _, path, texture, codec in line:
                await self._one(path, texture, codec)

        await asyncio.gather(*(worker() for _ in range(self.concurrency)))
        # Only use the completed disk pass. The first phone need not pay for
        # conversion; a missing BC source never starts a second download.
        if self.webp_radius_m or self.astc_radius_m:
            self.status.update(state="converting")
            # Share the same bounded pool and nearest-first order across both
            # mobile representations. Neither may start a provider request.
            variants = (('astc', self.astc_radius_m), ('webp', self.webp_radius_m))
            nearby = ((path, texture, variant) for dist, path, texture, codec in meshes
                      if texture != 'far' and codec == 'bc'
                      for variant, radius in variants if radius and dist <= radius)

            async def convert():
                for path, texture, variant in nearby:
                    await self._one(path, texture, variant, local_only=True)

            await asyncio.gather(*(convert() for _ in range(self.concurrency)))
        self.status.update(state="done", finished=self.clock())
        return self.status
