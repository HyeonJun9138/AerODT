"""Orthophoto tiles from this computer, same origin only; accepts no file paths.

ADR 20261119_orthophoto_imagery. Where no sheet reaches inside the package's box the answer is a
clear tile, so the imagery underneath shows and the map logs no failed requests.
"""
import struct
import zlib

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

PREFIX = '/api/visualization/imagery/orthophoto'


def _clear_png(size=256):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

    rows = b''.join(b'\x00' + bytes(4 * size) for _ in range(size))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b''))


CLEAR_TILE = _clear_png()


def create_orthophoto_router(tiles):
    router = APIRouter()

    def forbidden(request):
        origin = request.headers.get('origin')
        return ((origin and origin != str(request.base_url).rstrip('/'))
                or request.headers.get('sec-fetch-site') == 'cross-site')

    @router.get(PREFIX, include_in_schema=False)
    def metadata(request: Request):
        if forbidden(request):
            return JSONResponse({'error': 'Same-origin access required'}, 403)
        return JSONResponse(tiles.metadata() if tiles else {'schema_version': 1, 'enabled': False},
                            headers={'Cache-Control': 'no-store'})

    @router.get(PREFIX + '/{level}/{x}/{y}', include_in_schema=False)
    def tile(request: Request, level: int, x: int, y: int):
        if forbidden(request):
            return Response(status_code=403)
        if tiles is None:
            return Response(status_code=404)
        version = request.query_params.get('v')
        if version is not None and version != tiles.metadata()['version']:
            # Never put another package's pictures into the browser cache under this key.
            return Response(status_code=409, headers={'Cache-Control': 'no-store'})
        try:
            data = tiles.tile(level, x, y)
        except ValueError:
            return Response(status_code=400)
        except (OSError, RuntimeError):
            return Response(status_code=503)
        headers = {'Cache-Control': 'private, max-age=31536000, immutable' if version else 'private, max-age=3600',
                   'X-Content-Type-Options': 'nosniff'}
        if data is None:
            return Response(CLEAR_TILE, media_type='image/png', headers=headers)
        return Response(data, media_type='image/webp', headers=headers)

    return router
