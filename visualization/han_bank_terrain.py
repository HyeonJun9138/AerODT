"""Han shore conditioning for display tiles. Keep the original DEM read-only.

The same signed-distance image as the water shader distinguishes flats on
land from river, islands and piers. Work on a fixed one-arcsecond lattice,
including a halo, so changing the requested tile or LOD cannot move a bank.
"""
from functools import lru_cache
import math
from pathlib import Path
import struct
import zlib


WIDTH, HEIGHT, STEP = 3072, 1280, 12.5
LON, LAT = 127., 37.56
BLOCK = 128
HALO = 12
POSTS = 3600


def _decode(data):
    """Read the HBR1 asset produced by build_han_banks, south to north."""
    import numpy as np
    header = struct.unpack_from('<4sHHfddI', data)
    if (header[:-1] != (b'HBR1', WIDTH, HEIGHT, STEP, LON, LAT)
            or zlib.crc32(data[32:]) != header[-1]):
        raise ValueError('Invalid Han shore data')
    pixels = np.empty(WIDTH * HEIGHT, dtype=np.uint8)
    offset, i = 32, 0
    while offset < len(data):
        word, = struct.unpack_from('<H', data, offset)
        offset += 2
        kind, count = word >> 14, word & 16383
        if not count or kind == 3 or i + count > pixels.size:
            raise ValueError('Invalid Han shore run')
        if kind == 0:
            pixels[i:i+count] = np.frombuffer(data, np.uint8, count, offset)
            offset += count
        else:
            pixels[i:i+count] = 255 if kind == 2 else 0
        i += count
    if i != pixels.size:
        raise ValueError('Truncated Han shore')
    return pixels.reshape(HEIGHT, WIDTH), header[-1]


def _interpolate(grid, x, y):
    import numpy as np
    i, j = x.astype(np.int32), y.astype(np.int32)
    u, v = x - i, y - j
    return ((grid[j, i]*(1-u) + grid[j, i+1]*u)*(1-v)
            + (grid[j+1, i]*(1-u) + grid[j+1, i+1]*u)*v)


def _distance(pixels, lon, lat):
    """WGS84 tangent frame of the Han distance image, positive on water."""
    import numpy as np
    ref = math.radians(LAT)
    p, a = np.radians(lat), np.radians(lon - LON)
    e2 = .0066943799901413165
    c, s = np.cos(p), np.sin(p)
    n = 6378137 / np.sqrt(1 - e2*s*s)
    n0 = 6378137 / math.sqrt(1 - e2*math.sin(ref)**2)
    east = n*c*np.sin(a)
    north = (1-e2)*(n*s - n0*math.sin(ref))*math.cos(ref) - (n*c*np.cos(a)-n0*math.cos(ref))*math.sin(ref)
    x = east/STEP + WIDTH/2 - .5
    y = north/STEP + HEIGHT/2 - .5
    edge = np.minimum.reduce([x, y, WIDTH-1-x, HEIGHT-1-y])
    value = _interpolate(pixels, np.clip(x, 0, WIDTH-1.01), np.clip(y, 0, HEIGHT-1.01))
    return (value-128)*.5, edge*STEP


def _box(image, radius):
    """Separable box mean, with empty support outside this padded patch."""
    import numpy as np
    length = 2*radius+1
    for axis in (0, 1):
        a = np.moveaxis(image, axis, 0)
        total = np.pad(a, ((radius+1, radius), (0, 0))).cumsum(axis=0, dtype=np.float64)
        image = np.moveaxis((total[length:]-total[:-length])/length, 0, axis)
    return image


def _fade(x):
    import numpy as np
    t = np.clip(x, 0, 1)
    return t*t*(3-2*t)


def bank_profile(raw, valid, distance):
    """Estimate the two sides separately. Never drag a roof across the river."""
    import numpy as np
    # A marked water pixel alone is insufficient. Require locally level
    # 3x3 support on the DEM to obtain a stage for this stretch of river.
    h = np.where(valid, raw, 0.)
    wet = valid & (distance > 12) & (_box(valid, 1) > .999)
    wet &= np.abs(_box(h*h, 1) - _box(h, 1)**2) < .12**2
    if not wet.any():
        return raw
    weight = _box(wet, 10)
    water = _box(h*wet, 10) / np.maximum(weight, .0001)
    water_variance = _box(h*h*wet, 10) / np.maximum(weight, .0001) - water*water
    # Keep hills and the backs of steep banks. A shoulder is taken from
    # neighbouring land only, excluding any residual water under the photo.
    land = valid & (distance < -14)
    support = _box(land, 4)
    mean = _box(h*land, 4) / np.maximum(support, .0001)
    variance = np.maximum(0., _box(h*h*land, 4)/np.maximum(support, .0001) - mean*mean)
    flat = 1 - _fade((variance - 16.) / 48.)
    strength = _fade((weight-.003)/.085) * _fade(support/.18) * flat
    # A level roof or a platform out over the water is not another
    # river stage. Leave mixed stages and unconfirmed banks untouched.
    strength *= (1 - _fade((water_variance - 1.)/3.)) * _fade((mean-water-.5)/2.)
    strength *= 1 - _fade((h-water-22)/14)
    strength *= _fade((h-water+4)/4)
    target = water + np.maximum(0., mean-water)*_fade((9.-distance)/63.)
    # Deep water keeps its measured level and steps. The shoreline uses
    # a short slope normal to the mapped bank instead of the DEM cell edge.
    strength *= 1 - _fade((distance-12)/40)
    return np.where(valid, raw + strength*np.clip(target-h, -18., 18.), raw)


class HanBankTerrain:
    @classmethod
    def load(cls, dem, path):
        try:
            with Path(path).open('rb') as file:
                data = file.read(262145)
            if len(data) > 262144:
                return None
            pixels, crc = _decode(data)
        except (OSError, ImportError, ValueError, struct.error):
            return None
        return cls(dem, pixels, crc)

    def __init__(self, dem, pixels, crc):
        self.dem, self.pixels = dem, pixels
        self.version = f'bank1-{crc:08x}'
        self.block = lru_cache(maxsize=96)(self._block)

    def _block(self, bx, by):
        import numpy as np
        indices = np.arange(-HALO, BLOCK+1+HALO)
        lon, lat = np.meshgrid((bx*BLOCK+indices)/POSTS, (by*BLOCK+indices)/POSTS)
        distance, edge = _distance(self.pixels, lon, lat)
        if not ((distance > 12) & (edge > 0)).any() or not (distance < -14).any():
            return None
        heights, weights = self.dem.sample_many(lon, lat)
        corrected = bank_profile(heights, (weights >= 1.) & (edge > 0), distance)
        change = (corrected-heights)*_fade(edge/240.)
        return change[HALO:-HALO, HALO:-HALO].astype(np.float32)

    def apply(self, lons, lats, heights, weights):
        import numpy as np
        lon, lat = np.asarray(lons), np.asarray(lats)
        inside = (np.abs(lon-LON) < .222) & (np.abs(lat-LAT) < .076) & (weights >= 1.)
        if not inside.any():
            return
        ids = np.flatnonzero(inside)
        x, y = lon[ids]*POSTS, lat[ids]*POSTS
        bx, by = (x//BLOCK).astype(np.int32), (y//BLOCK).astype(np.int32)
        keys = bx * 4096 + by
        for key in np.unique(keys):
            i, j = divmod(int(key), 4096)
            change = self.block(i, j)
            if change is not None:
                use = keys == key
                heights[ids[use]] += _interpolate(change, x[use]-i*BLOCK, y[use]-j*BLOCK)
