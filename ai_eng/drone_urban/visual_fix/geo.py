"""Where things are for the visual position fix (영상 위치 보정, 2026-12-13).

Site metres are north and east of the campus origin (konkuk_campus.json `origin`, on the WGS 84 tangent plane the
scene uses). The recorded flights (datasets/drone_urban/20261212-generative-view, meta.jsonl) measure their poses from
the launch point of the course they fly, `campus_lakeside`, at site (10.87, -342.81). The map the drone carries is the
aerial photograph the simulated ground is painted with: V-World Satellite z19 tiles (Web Mercator, 256 pixels, about
0.24 m a pixel), kept on disk by the ground detail run of 2026-12-11.
"""
import json
import math
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[3]
CAMPUS = ROOT / "data/simulation/drone/konkuk_campus.json"
TILES = ROOT / "data/workspace/logs/runs/20261211-ground-detail/ortho"
ZOOM, TILE = 19, 256
# campus_lakeside's launch point (konkuk_observation_courses.json, camera_track_ne_m[0]), site north and east.
LAUNCH_NE = (10.87, -342.81)


class Frame:
    """Site metres and z19 pixels of the campus (as project_support/tools/visual_assets/build_campus_ground_detail.py)."""

    def __init__(self, origin):
        e2 = 6.69437999014e-3
        self.lat, self.lon = math.radians(origin["latitude"]), math.radians(origin["longitude"])
        s = math.sin(self.lat)
        f = 1 - e2 * s * s
        prime = 6378137 / math.sqrt(f)
        self.e_scale = prime * math.cos(self.lat)
        self.n_scale = 6378137 * (1 - e2) / f ** 1.5
        self.side = TILE * 2 ** ZOOM
        self.metres = 2 * math.pi * self.e_scale / self.side

    def pixel(self, north, east):
        """Global z19 pixel (x right, y down) of site metres; arrays work too."""
        north, east = np.asarray(north, np.float64), np.asarray(east, np.float64)
        lat, lon = self.lat + north / self.n_scale, self.lon + east / self.e_scale
        return np.stack([(lon / math.pi + 1) / 2 * self.side,
                         (1 - np.arcsinh(np.tan(lat)) / math.pi) / 2 * self.side], -1)

    def site(self, x, y):
        """Site metres (north, east) of a global z19 pixel."""
        x, y = np.asarray(x, np.float64), np.asarray(y, np.float64)
        lon = (x / self.side * 2 - 1) * math.pi
        lat = np.arctan(np.sinh((1 - y / self.side * 2) * math.pi))
        return np.stack([(lat - self.lat) * self.n_scale, (lon - self.lon) * self.e_scale], -1)


def campus():
    return json.loads(CAMPUS.read_text(encoding="utf8"))


def site_of_pose(pose):
    """Site (north, east) of a flight pose (north_m, east_m from the launch point)."""
    return LAUNCH_NE[0] + pose["north_m"], LAUNCH_NE[1] + pose["east_m"]


class OrthoMap:
    """The aerial photograph as one RGB picture, and where site metres fall on it."""

    def __init__(self, tiles=TILES):
        found = [tuple(int(v) for v in p.stem.split("_")) for p in Path(tiles).glob("*_*.jpeg")]
        if not found:
            raise FileNotFoundError(f"No z19 tiles in {tiles}")
        xs, ys = [t[0] for t in found], [t[1] for t in found]
        self.x0, self.y0 = min(xs), min(ys)
        width, height = (max(xs) - self.x0 + 1) * TILE, (max(ys) - self.y0 + 1) * TILE
        self.picture = np.zeros((height, width, 3), np.uint8)
        for x, y in found:
            tile = cv2.imdecode(np.fromfile(str(Path(tiles) / f"{x}_{y}.jpeg"), np.uint8), cv2.IMREAD_COLOR)
            self.picture[(y - self.y0) * TILE:(y - self.y0 + 1) * TILE, (x - self.x0) * TILE:(x - self.x0 + 1) * TILE] = tile[..., ::-1]
        self.frame = Frame(campus()["origin"])
        self.metres = self.frame.metres

    def pixel(self, north, east):
        """Pixel (x, y) on the picture of site metres."""
        return self.frame.pixel(north, east) - np.array([self.x0 * TILE, self.y0 * TILE])

    def site(self, x, y):
        return self.frame.site(np.asarray(x) + self.x0 * TILE, np.asarray(y) + self.y0 * TILE)

    def crop(self, north, east, size, picture=None):
        """A size x size north-up piece of the picture (or of `picture`, a layer of the same grid) centred on site
        metres, at subpixel position (outside the map: zeros)."""
        x, y = self.pixel(north, east)
        source = self.picture if picture is None else picture
        matrix = np.float32([[1, 0, x - (size - 1) / 2], [0, 1, y - (size - 1) / 2]])
        return cv2.warpAffine(source, matrix, (size, size), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                              borderMode=cv2.BORDER_CONSTANT)
