"""Same-origin relay for V-World tiles and building cells. The API key stays on
the server; the browser only ever names a layer, a tile or a cell."""
import asyncio
import gzip

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from communication.external.vworld import (
    IMAGERY_EMPTY_SECONDS, IMAGERY_RETRY_SECONDS, TILE_LAYERS, TILE_LEVELS, TILE_MISSING_SECONDS, TRANSPARENT_PNG,
    ImageryUnavailable, TILE_URL_VERSIONS, TileUnavailable,
)

TILE_CACHE = "public, max-age=86400"
CELL_CACHE = "private, max-age=3600"
MESH_CACHE = "private, max-age=86400"
NO_STORE = {"Cache-Control": "no-store"}


def _cross_origin(request):
    origin = request.headers.get("origin")
    return (origin and origin != str(request.base_url).rstrip("/")) or request.headers.get("sec-fetch-site") == "cross-site"


def holds_copy(request, etag):
    """Whether the browser says it still has exactly this answer (If-None-Match)."""
    tags = [tag.strip().removeprefix('W/') for tag in request.headers.get('if-none-match', '').split(',')]
    return '*' in tags or etag.removeprefix('W/') in tags


def accepts_gzip(header):
    qualities = {}
    for item in header.lower().split(','):
        coding, *parameters = item.strip().split(';')
        quality = 1.0
        for parameter in parameters:
            if parameter.strip().startswith('q='):
                try:
                    quality = float(parameter.strip()[2:])
                except ValueError:
                    quality = 0
        qualities[coding] = quality
    return qualities.get('gzip', qualities.get('*', 0)) > 0


def create_vworld_router(client, *, tiles_client=None):
    """`client` is a VWorldClient or None when no key is configured."""
    router = APIRouter()
    tiles_client = tiles_client or client

    @router.get("/api/visualization/vworld/tiles/{layer}/{level}/{row}/{column}.{extension}", include_in_schema=False)
    async def tile(request: Request, layer: str, level: int, row: int, column: int, extension: str):
        if _cross_origin(request):
            return JSONResponse({"error": "Same-origin access required"}, 403, headers=NO_STORE)
        if client is None:
            return JSONResponse({"error": "V-World not configured"}, 404, headers=NO_STORE)
        if TILE_LAYERS.get(layer) != extension or not (TILE_LEVELS[0] <= level <= TILE_LEVELS[1]):
            return JSONResponse({"error": "Unknown tile"}, 404, headers=NO_STORE)
        try:
            answer = await client.tile(layer, level, row, column)
        except ValueError:
            return JSONResponse({"error": "Unknown tile"}, 404, headers=NO_STORE)
        except Exception as error:
            # Never relay upstream URLs, bodies or the key.
            delay = error.retry_after if isinstance(error, ImageryUnavailable) else IMAGERY_RETRY_SECONDS
            return JSONResponse({"error": "Tile provider unavailable"}, 503,
                                headers={**NO_STORE, "Retry-After": str(delay)})
        if answer is None:
            # Outside the service area: a clear tile lets the world imagery show through.
            return Response(TRANSPARENT_PNG, media_type="image/png",
                            headers={"Cache-Control": f"public, max-age={IMAGERY_EMPTY_SECONDS}"})
        content, kind = answer
        # No ETag: with one a browser would keep the same copy day after day, and the provider's
        # photos are to be stored no longer than this day.
        return Response(content, media_type=kind, headers={"Cache-Control": TILE_CACHE})

    @router.get("/api/visualization/vworld/buildings/{column}/{row}", include_in_schema=False)
    async def buildings(request: Request, column: int, row: int):
        if _cross_origin(request):
            return JSONResponse({"error": "Same-origin access required"}, 403, headers=NO_STORE)
        if client is None:
            return JSONResponse({"error": "V-World not configured"}, 404, headers=NO_STORE)
        try:
            cell = await client.buildings(column, row)
        except Exception:
            return JSONResponse({"error": "Building provider unavailable"}, 503, headers=NO_STORE)
        return JSONResponse({"schema_version": 1, **cell}, headers={"Cache-Control": CELL_CACHE})

    @router.get("/api/visualization/vworld/3d-index/{east}/{north}.json", include_in_schema=False)
    async def first_view(request: Request, east: int, north: int, codec: str = "webp"):
        if _cross_origin(request):
            return JSONResponse({"error": "Same-origin access required"}, 403, headers=NO_STORE)
        try:
            payload = await tiles_client.tile_index(east, north, codec) if tiles_client else None
        except ValueError:
            return JSONResponse({"error": "Unknown map cell"}, 400, headers=NO_STORE)
        if payload is None:
            return Response(status_code=204, headers=NO_STORE)
        return await encoded_response(request, payload, CELL_CACHE)

    @router.get("/api/visualization/vworld/3d/{path:path}", include_in_schema=False)
    async def tiles3d(request: Request, path: str, texture: str = "full", codec: str = "webp"):
        if _cross_origin(request):
            return JSONResponse({"error": "Same-origin access required"}, 403, headers=NO_STORE)
        if tiles_client is None:
            return JSONResponse({"error": "V-World not configured"}, 404, headers=NO_STORE)
        try:
            payload = await tiles_client.tiles3d_payload(path, texture=texture, codec=codec, gone=request.is_disconnected)
        except ValueError:
            return JSONResponse({"error": "Unknown 3D tile"}, 404, headers=NO_STORE)
        except Exception as error:
            delay = error.retry_after if isinstance(error, TileUnavailable) else TILE_MISSING_SECONDS
            return JSONResponse({"error": "3D tile provider unavailable"}, 503,
                                headers={**NO_STORE, "Retry-After": str(delay)})
        # Reuse today's facade bytes across visits. Traversal documents and
        # clients without the current mesh version still revalidate hourly.
        versions = TILE_URL_VERSIONS[codec]
        versioned = path.endswith(".b3dm") and request.query_params.get("v") == versions["mesh"]
        return await encoded_response(request, payload, MESH_CACHE if versioned else CELL_CACHE)

    async def encoded_response(request, payload, policy):
        headers = {"Cache-Control": policy, "X-Content-Type-Options": "nosniff",
                   "Vary": "Accept-Encoding", "ETag": payload.etag}
        if holds_copy(request, payload.etag):
            return Response(status_code=304, headers=headers)
        content = payload.content
        if accepts_gzip(request.headers.get('accept-encoding', '')):
            headers['Content-Encoding'] = 'gzip'  # Middleware must not recompress.
        else:
            content = await asyncio.to_thread(gzip.decompress, content)
        return Response(content, media_type=payload.kind, headers=headers)

    return router
