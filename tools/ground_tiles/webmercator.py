"""Web Mercator (EPSG:3857) as the ground tiles use it: the same grid Cesium's WebMercatorTilingScheme and the
national imagery tiles use, so a tile drawn here lies exactly where a photograph tile of the same address lies.

Geometry is kept in Mercator metres. Over the few kilometres of one place the true length of a Mercator metre is
`cos(latitude)` metres everywhere to a part in ten thousand, so true widths are divided by `scale` to draw them.
"""
import math

R = 6378137.0
HALF = math.pi * R
TILE = 256


def forward(lon, lat):
    """Mercator metres of a longitude and latitude."""
    x = math.radians(lon) * R
    y = math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R
    return x, y


def inverse(x, y):
    return math.degrees(x / R), math.degrees(2 * math.atan(math.exp(y / R)) - math.pi / 2)


def tile_size_m(zoom):
    """Mercator metres across one tile."""
    return 2 * HALF / 2 ** zoom


def tile_bounds(zoom, x, y):
    """(west, south, east, north) of a tile in Mercator metres; y counts down from the north as XYZ tiles do."""
    size = tile_size_m(zoom)
    west, north = -HALF + x * size, HALF - y * size
    return west, north - size, west + size, north


def tiles_covering(zoom, west, south, east, north):
    """XYZ tile columns and rows that cover a Mercator rectangle."""
    size = tile_size_m(zoom)
    x0, x1 = int((west + HALF) // size), int((east + HALF) // size)
    y0, y1 = int((HALF - north) // size), int((HALF - south) // size)
    return range(x0, x1 + 1), range(y0, y1 + 1)


class Place:
    """A place's origin and the scale of Mercator metres there."""

    def __init__(self, lon, lat):
        self.lon, self.lat = lon, lat
        self.x, self.y = forward(lon, lat)
        self.scale = math.cos(math.radians(lat))

    def mercator(self, lon, lat):
        return forward(lon, lat)

    def m(self, metres):
        """True metres as Mercator metres here."""
        return metres / self.scale

    def local(self, x, y):
        """True east and north metres from the origin of a Mercator point."""
        return (x - self.x) * self.scale, (y - self.y) * self.scale

    def from_local(self, east, north):
        return self.x + east / self.scale, self.y + north / self.scale
