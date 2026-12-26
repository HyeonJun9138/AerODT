"""Read bounded windows from the public GEDTM30, geoid and Overture archives."""
from functools import lru_cache
import math
import re
from urllib.request import Request, urlopen

import certifi
import rasterio
from rasterio.windows import Window

DTM = ("https://s3.opengeohub.org/global/edtm/"
       "filtered.dtm_edtm_m_30m_s_20060101_20151231_go_epsg.4326.3855_v20250619.tif")
GEOID = "https://cdn.proj.org/us_nga_egm08_25.tif"

OVERTURE = "https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/"
ZOOM = 14


def overture_url(release):
    return f"{OVERTURE}tiles/{release}/"


def overture_release():
    """The newest release. A new one comes every month and only the last two stay, so no name can be written down here."""
    req = Request(OVERTURE + "?list-type=2&prefix=tiles/&delimiter=/", headers={"User-Agent": "AeroDT/1"})
    with urlopen(req, timeout=20) as response:
        names = re.findall(r"<Prefix>tiles/([0-9]{4}-[0-9]{2}-[0-9]{2}[.][0-9]+)/</Prefix>", response.read(1024*1024).decode())
    if not names:
        raise OSError("Overture archive names no release")
    return max(names)


def fetch_terrain_window(url, bounds):
    """Return one native window and its georeferencing; download COG byte ranges."""
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT="20",
                      GDAL_HTTP_MAX_RETRY="1", GDAL_HTTP_CAINFO=certifi.where(),
                      CURL_CA_BUNDLE=certifi.where()), rasterio.open("/vsicurl/" + url) as ds:
        w, s, e, n = bounds
        top, left = ds.index(w, n)
        bottom, right = ds.index(e, s)
        window = Window(left - 2, top - 2, right - left + 5, bottom - top + 5)
        data = ds.read(1, window=window)
        profile = dict(driver="GTiff", width=data.shape[1], height=data.shape[0], count=1,
                       dtype=data.dtype, nodata=ds.nodata, crs=ds.crs, transform=ds.window_transform(window))
        return data, profile, ds.scales[:1]


def tile_lonlat(x, y):
    width = 2**ZOOM
    return 360*x/width - 180, math.degrees(math.atan(math.sinh(math.pi*(1-2*y/width))))


def _tile_of(lon, lat):
    width = 2**ZOOM
    return int((lon+180)/360*width), int((1-math.asinh(math.tan(math.radians(lat)))/math.pi)*width/2)


def overture_tiles(bounds, release):
    """Read user-selected tiles from the anonymously accessible ODbL archives of one release."""
    from pmtiles.reader import Reader
    from pmtiles.tile import Compression

    west, south, east, north = bounds
    left, top = _tile_of(west, north)
    right, bottom = _tile_of(east, south)
    for theme in ("buildings", "transportation"):
        url = overture_url(release) + theme + ".pmtiles"

        @lru_cache(maxsize=48)
        def read_range(offset, size):
            if not 0 < size <= 12 * 1024 * 1024:
                raise ValueError("Invalid Overture tile or directory length")
            req = Request(url, headers={"Range": f"bytes={offset}-{offset+size-1}", "User-Agent": "AeroDT/1"})
            with urlopen(req, timeout=20) as response:
                if response.status != 206:
                    raise OSError("Overture archive did not honor a bounded range request")
                block = response.read(size + 1)
                if len(block) != size:
                    raise OSError("Overture archive returned an incomplete range")
                return block

        reader = Reader(read_range)
        if reader.header()["tile_compression"] != Compression.GZIP:
            raise ValueError("Unsupported Overture tile compression")
        for y in range(top, bottom+1):
            for x in range(left, right+1):
                tile = reader.get(ZOOM, x, y)
                if tile:
                    yield theme, x, y, tile
