"""Bounded, same-origin local terrain wire format; accepts no file paths."""
import re

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

# The version in the address stands for the height files and for the calculation, so an answer
# under it never changes. For an hour only, every visit fetched the ground of its city again:
# 34 KB a tile, a few hundred of them.
KEPT = {'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff'}
UNVERSIONED = {'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff'}


def create_local_terrain_router(tiles, *, source='local'):
    if source not in ('local', 'conditioned', 'bare_earth'):
        raise ValueError('Unknown terrain source')
    router = APIRouter()
    prefix = '/api/visualization/terrain/' + source

    def described():
        """What the map is told, its version standing for the files and for the calculation."""
        meta = tiles.metadata()
        form = getattr(tiles, 'tile_format', None)
        return meta if form is None else {**meta, 'version': f"{meta['version']}-t{form}"}

    def policy(version):
        """How long an answer under this version may be kept, None for one that is not to be answered."""
        if version == described()['version']:
            return KEPT
        # A page that was open while the server changed names the files alone. They gave it the first
        # calculation, so it goes on with that. Refused, it draws the world's surface model under the city.
        if getattr(tiles, 'tile_format', None) == 1 and version == tiles.metadata()['version']:
            return UNVERSIONED
        return None

    def forbidden(request):
        origin = request.headers.get('origin')
        return ((origin and origin != str(request.base_url).rstrip('/'))
                or request.headers.get('sec-fetch-site') == 'cross-site')

    @router.get(prefix, include_in_schema=False)
    def metadata(request: Request):
        if forbidden(request):
            return JSONResponse({'error': 'Same-origin access required'}, 403)
        body = {**described(), 'sample_batch': 1} if tiles else {'schema_version': 1, 'enabled': False}
        if callable(getattr(tiles, 'cells', None)):
            body['sample_cells'] = 1
        return JSONResponse(body,
                            headers={'Cache-Control': 'no-store'})

    @router.get(prefix + '/cells/1', include_in_schema=False)
    def cells(request: Request):
        if forbidden(request):
            return Response(status_code=403)
        if tiles is None or not callable(getattr(tiles, 'cells', None)):
            return Response(status_code=404)
        meta, headers = described(), policy(request.query_params.get('v'))
        if headers is None:
            return Response(status_code=409, headers={'Cache-Control': 'no-store'})
        # Four corner heights and four blend weights per cell. Endpoints
        # never submit a path or a floating-point geographic coordinate.
        xy = request.query_params.get('xy', '')
        parts = xy.split(',') if len(xy) <= 64 * 18 else []
        if not 1 <= len(parts) <= 64 or not all(
                re.fullmatch(r'[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,2}\.[0-9]{1,2}', p) for p in parts):
            return Response(status_code=400)
        coords = [tuple(map(int,p.split('.'))) for p in parts]
        n, size = 2**meta['max_level'], meta['width']-1
        if len(set(coords)) != len(coords) or any(
                x >= 2*n or y >= n or c >= size or r >= size for x,y,c,r in coords):
            return Response(status_code=400)
        try:
            data = tiles.cells(coords)
        except (OSError, RuntimeError, ValueError):
            return Response(status_code=503)
        if len(data) != 32 * len(coords):
            return Response(status_code=503)
        return Response(data, media_type='application/octet-stream', headers=headers)

    @router.get(prefix + '/samples/1', include_in_schema=False)
    def samples(request: Request):
        if forbidden(request):
            return Response(status_code=403)
        if tiles is None:
            return Response(status_code=404)
        meta, headers = described(), policy(request.query_params.get('v'))
        if headers is None:
            return Response(status_code=409, headers={'Cache-Control': 'no-store'})
        # Only maximum-detail point reads share a transfer. Validate the whole
        # request before any work. Each native tile is exactly 33,800 bytes.
        xy = request.query_params.get('xy', '')
        if len(xy) > 12 * 12 or not re.fullmatch(r'[0-9]{1,5}\.[0-9]{1,5}(?:,[0-9]{1,5}\.[0-9]{1,5}){0,11}', xy):
            return Response(status_code=400)
        coords = [tuple(map(int, pair.split('.'))) for pair in xy.split(',')]
        level = meta['max_level']
        if (len(set(coords)) != len(coords)
                or any(x >= 2**(level + 1) or y >= 2**level for x, y in coords)):
            return Response(status_code=400)
        parts = []
        try:
            for x, y in coords:
                data = tiles.tile(level, x, y)
                if data is None:
                    return Response(status_code=204)
                parts.append(data)
        except ValueError:
            return Response(status_code=400)
        except (OSError, RuntimeError):
            return Response(status_code=503)
        return Response(b''.join(parts), media_type='application/octet-stream', headers=headers)

    @router.get(prefix + '/{level}/{x}/{y}', include_in_schema=False)
    def tile(request: Request, level: int, x: int, y: int):
        if forbidden(request):
            return Response(status_code=403)
        if tiles is None:
            return Response(status_code=404)
        version = request.query_params.get('v')
        headers = UNVERSIONED if version is None else policy(version)
        if headers is None:
            # Never put new heights into the browser cache under an old dataset key.
            return Response(status_code=409, headers={'Cache-Control': 'no-store'})
        try:
            result = tiles.tile(level, x, y)
        except ValueError:
            return Response(status_code=400)
        except (OSError, RuntimeError):
            return Response(status_code=503)
        if result is None:
            return Response(status_code=204)
        return Response(result, media_type='application/octet-stream', headers=headers)
    return router
