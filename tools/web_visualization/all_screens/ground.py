"""A flat world for the map of the tour, in the place of the terrain of a provider.

The height is that of the sea near Seoul above the ellipsoid. The program lays its own ground (FABDEM) over it, so vertiports,
aircraft and streets stand where they always do; only the land far away is flat.
"""
import json
import struct

ADDRESS = 'https://assets.ion.cesium.com/flat-world-of-the-tour/'
SEA_M, LEVELS = 23, 15
SIDE = 65  # heightmap-1.0: 65 x 65 numbers of (height + 1000) * 5, one byte for the four children, one for land or water
TILE = struct.pack('<H', (SEA_M + 1000) * 5) * SIDE ** 2 + bytes((15, 0))
LAYER = json.dumps({
    'tilejson': '2.1.0', 'format': 'heightmap-1.0', 'version': '1.0.0', 'scheme': 'tms', 'projection': 'EPSG:4326',
    'tiles': ['{z}/{x}/{y}.terrain?v={version}'], 'bounds': [-180, -90, 180, 90], 'minzoom': 0, 'maxzoom': LEVELS - 1,
    'available': [[{'startX': 0, 'startY': 0, 'endX': 2 ** (level + 1) - 1, 'endY': 2 ** level - 1}] for level in range(LEVELS)]})


def answer(route):
    layer = 'layer.json' in route.request.url
    headers = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'max-age=3600',
               'content-type': 'application/json' if layer else 'application/octet-stream'}
    try:
        route.fulfill(status=200, headers=headers, body=LAYER if layer else TILE)
    except Exception:  # the page has gone
        pass
