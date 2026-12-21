# ADR 0072 — Camera-local scenery and buffered visual models

Date: 2026-09-12

The HTTP/1.1 dashboard previously admitted 32 Cesium requests per origin, while
aircraft shared the browser transport with terrain/building tiles. A 426,592-byte
GLB also took 5.67 seconds over server loopback: FileResponse scheduled a file
read for each 64 KiB chunk during an active receiver workload.

Visualization now derives a bounded building extent and haze from the camera
height and distance to a followed entity. The saved building distance is the
maximum; fog off restores that maximum. Native clipping, footprint selection
and shader haze use the same extent. Limits ease during camera transitions.
Object labels and authoritative geometry/physics are unchanged. Scene tiles
use four relay requests; direct hosts use eighteen and the global cap is 48.
Model readiness invalidates LOD promptly; approaching glyphs load by apparent
size and failed models have at most two delayed retries.

The communication adapter buffers complete GLBs up to 20 MiB, retaining at most
32 MiB of identity and gzip bytes together. Two workers and eight admitted
preparations bound read/compression work. Concurrent requests share a preparation.
An mtime-nanoseconds/size signature invalidates changed assets. StaticFiles owns
path validation; ranges and larger files use its existing response path.
Gzip has a distinct ETag, Vary: Accept-Encoding, conditional GET and HEAD support.
URLs, decoded bytes, model metadata, public snapshot schema and flight rules do
not change. Generic compression bypasses these negotiated GLB responses.

Verification and measured limits are recorded in the development log. Browser
benchmarks use isolated synthetic display tracks; they are not native flight or
remote desktop FPS evidence. Native/Unreal inputs are unchanged.

Cesium 1.143 source references: [Fog](https://github.com/CesiumGS/cesium/blob/1.143/packages/engine/Source/Scene/Fog.js),
[RequestScheduler](https://github.com/CesiumGS/cesium/blob/1.143/packages/engine/Source/Core/RequestScheduler.js).

## 2026-09-23 V-World loading fairness

The guarded Cesium3DTile.process time slice now maintains FIFO deferred work
per rendering context. An unfinished expensive head could previously consume
every frame while later models received no processing. Removed traversal entries
are pruned; the 3 ms allowance and geometry are unchanged. This adapter still
requires revalidation when upgrading Cesium.

V-World alone enables skipLevelOfDetail with progressive replacements retained
(immediatelyLoadDesiredLevelOfDetail=false). It receives twice the OSM texture
cache budget and 128 MiB overflow; public disk cache is bounded at 1 GiB/8192
entries with the existing one-hour expiry. This trades bounded memory/disk for
less eviction and repeated conversion, not reduced texture quality.
The root is fetched once by Cesium rather than prefetched by the application.
See the [Cesium tileset options](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html).

Measured sample timings, synthetic starvation reproduction, tests, actual browser
observations and the unverified full-view performance comparison are recorded
in CURRENT.md (2026-09-23). No runtime physics or mission scheduling changes.

## 2026-09-23 Windows cache I/O and view-local LOD convergence

Disk cache eviction reuses os.scandir DirEntry size/time instead of reopening
all saved tiles with Path.is_symlink/stat on every response under one lock.
Atomic writes, exact byte/entry limits, LRU, one-hour expiry and corruption
checks remain unchanged. This removes a measured local I/O convoy, not a
provider rate limit.

A real zoom-out/return test also exposed thousands of repeated cached tile loads
at the GPU limit. For textured tiles, retain Cesium's observed memory-adjusted
SSE as a view-local lower bound on requested detail until a substantial view or
explicit quality/distance change. This prevents its per-frame recovery from
immediately reloading the children that a coarser replacement just evicted.
It does not enlarge GPU budgets or change meshes/textures; the tradeoff is that
a stationary memory-limited view keeps the achieved LOD instead of continuously
retrying finer LOD. Motion-only SSE relaxation is not mistaken for memory pressure.
[Cesium processTiles and decreaseScreenSpaceError](https://github.com/CesiumGS/cesium/blob/1.143/packages/engine/Source/Scene/Cesium3DTileset.js)
were checked against the deployed 1.143 adapter baseline.

Read-only diagnostics expose bounded recent timings and public tile events,
without URL queries/credentials. Tile-visible bookkeeping is sampled at 2 Hz.
Measurements and actual browser limitations are recorded in CURRENT.md.

## 2026-09-23 Superseded points

The relay request budget (four -> six), the V-World texture codec, the
conversion worker processes and the loading-aware textured LOD policy are
recorded in [ADR 0119](0119_vworld_block_compressed_facades.md).
