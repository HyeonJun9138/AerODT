"""Terrain lines of sight and the terrain-masked ingress plan.

Lines of sight. Between two points the terrain blocks when, at some point along the way, it rises
above the straight line, with the 4/3-Earth bulge s(d - s) / 2R added to it (standard
refraction). From a fixed site (a radar, a missile team, a target) the same test is answered in
constant time from its horizon table: rays every 2°, samples 100 m apart to 5 km, 200 m to 15
km and 400 m beyond, and along each ray the highest elevation slope of the terrain met so far.
A point is seen when its own slope from the site is above that horizon, interpolated between
the two nearest rays (terrain within a few tens of metres of the point is the point's own).

The ingress plan. At load the planner samples the ground on a grid of 400 m cells over the box
spanned by start and goal (plus a margin) and marks the cells where an aircraft at the planned
height above the ground would be inside a known radar's detection range for that aircraft and
above its horizon. A* over the 8-connected grid: step cost = length · (1 + w · exposed), the
heuristic the straight distance (admissible since every step costs at least its length). The
cell path is then pulled taut: a corner is cut wherever the straight segment crosses no more
exposed cells than the corner did.

Exposure seconds of a path (the straight one or the planned one) are counted the way the run
counts the seconds actually flown: every half second of flight at the planned height above the
ground, exposed when inside a radar's range for this aircraft and in its line of sight.
"""
from __future__ import annotations

import bisect
import heapq
import math
from typing import Callable

EFFECTIVE_EARTH_RADIUS_M = 6_371_000.0 * 4.0 / 3.0
_INV_2R = 1.0 / (2.0 * EFFECTIVE_EARTH_RADIUS_M)
HORIZON_RAYS = 180
SQRT2 = math.sqrt(2.0)

HeightXY = Callable[[float, float], float]


def sample_distances(max_range_m: float) -> list[float]:
    """Distances along a horizon ray: 100 m apart to 5 km, 200 m to 15 km, 400 m beyond."""
    out, d = [], 0.0
    while d < max_range_m:
        d += 100.0 if d < 5000.0 else (200.0 if d < 15000.0 else 400.0)
        out.append(d)
    return out


def line_of_sight(height_xy: HeightXY, ax: float, ay: float, az: float, bx: float, by: float, bz: float,
                  step_m: float = 150.0, max_samples: int = 80) -> bool:
    """Whether the straight line from a to b clears the terrain (4/3-Earth bulge included)."""
    dx, dy = bx - ax, by - ay
    d = math.hypot(dx, dy)
    if d < 1.0:
        return True
    n = int(d / step_m)
    if n > max_samples:
        n = max_samples
    if n < 2:
        n = 2
    dz = bz - az
    for k in range(1, n):
        f = k / n
        s = f * d
        if height_xy(ax + f * dx, ay + f * dy) + s * (d - s) * _INV_2R > az + f * dz:
            return False
    return True


class HorizonTable:
    """The terrain horizon around a fixed site, for line-of-sight lookups in constant time."""

    __slots__ = ('x', 'y', 'z', 'max_range', 'rays', 'step', 'distances', 'horizon')

    def __init__(self, height_xy: HeightXY, x: float, y: float, z: float, max_range_m: float, rays: int = HORIZON_RAYS) -> None:
        self.x, self.y, self.z = float(x), float(y), float(z)
        self.max_range = float(max_range_m)
        self.rays = int(rays)
        self.step = 2.0 * math.pi / self.rays
        self.distances = sample_distances(self.max_range)
        self.horizon: list[list[float]] = []
        for ray in range(self.rays):
            azimuth = ray * self.step
            sx, sy = math.sin(azimuth), math.cos(azimuth)
            best = -1e9
            row = []
            for d in self.distances:
                slope = (height_xy(self.x + sx * d, self.y + sy * d) - d * d * _INV_2R - self.z) / d
                if slope > best:
                    best = slope
                row.append(best)
            self.horizon.append(row)

    def visible(self, px: float, py: float, pz: float, margin_m: float = 60.0) -> bool:
        """Whether a point at height pz (m above sea level) can be seen from the site."""
        dx, dy = px - self.x, py - self.y
        d = math.hypot(dx, dy)
        if d < 1.0:
            return True
        if d > self.max_range:
            return False
        own = margin_m if margin_m > 0.02 * d else 0.02 * d
        k = bisect.bisect_left(self.distances, d - own) - 1
        if k < 0:
            return True
        a = (math.atan2(dx, dy) % (2.0 * math.pi)) / self.step
        r0 = int(a) % self.rays
        r1 = (r0 + 1) % self.rays
        frac = a - int(a)
        horizon = self.horizon[r0][k] * (1.0 - frac) + self.horizon[r1][k] * frac
        return (pz - d * d * _INV_2R - self.z) / d >= horizon


class MaskingGrid:
    """Ground heights and exposed cells on a coarse grid, and the A* plan over it."""

    def __init__(self, height_xy: HeightXY, bounds, cell_m: float, agl_m: float) -> None:
        x0, y0, x1, y1 = bounds
        self.cell = float(cell_m)
        self.agl = float(agl_m)
        self.x0, self.y0 = float(x0), float(y0)
        self.nx = max(2, int(math.ceil((x1 - x0) / self.cell)) + 1)
        self.ny = max(2, int(math.ceil((y1 - y0) / self.cell)) + 1)
        self.ground = [height_xy(self.x0 + i * self.cell, self.y0 + j * self.cell) for j in range(self.ny) for i in range(self.nx)]
        self.base_exposed = bytearray(self.nx * self.ny)
        self.exposed = bytearray(self.nx * self.ny)

    def center(self, index: int) -> tuple[float, float]:
        return self.x0 + (index % self.nx) * self.cell, self.y0 + (index // self.nx) * self.cell

    def index_of(self, x: float, y: float) -> int:
        i = min(self.nx - 1, max(0, int(round((x - self.x0) / self.cell))))
        j = min(self.ny - 1, max(0, int(round((y - self.y0) / self.cell))))
        return j * self.nx + i

    def mark(self, table: HorizonTable, range_m: float, base: bool = True) -> int:
        """Mark the cells a site sees within range_m at the planned height; returns how many."""
        marked = 0
        target = self.base_exposed if base else self.exposed
        reach = int(math.ceil(range_m / self.cell))
        ci = int(round((table.x - self.x0) / self.cell))
        cj = int(round((table.y - self.y0) / self.cell))
        for j in range(max(0, cj - reach), min(self.ny, cj + reach + 1)):
            for i in range(max(0, ci - reach), min(self.nx, ci + reach + 1)):
                cx, cy = self.x0 + i * self.cell, self.y0 + j * self.cell
                if math.hypot(cx - table.x, cy - table.y) > range_m:
                    continue
                index = j * self.nx + i
                if table.visible(cx, cy, self.ground[index] + self.agl):
                    if not target[index]:
                        marked += 1
                    target[index] = 1
        if base:
            self.exposed[:] = self.base_exposed
        return marked

    def mark_circle(self, x: float, y: float, radius_m: float, base: bool = False) -> int:
        """Mark every cell within radius_m of (x, y), line of sight or not (a keep-out circle
        around a team that can move a few hundred metres to find one)."""
        marked = 0
        target = self.base_exposed if base else self.exposed
        reach = int(math.ceil(radius_m / self.cell))
        ci, cj = int(round((x - self.x0) / self.cell)), int(round((y - self.y0) / self.cell))
        for j in range(max(0, cj - reach), min(self.ny, cj + reach + 1)):
            for i in range(max(0, ci - reach), min(self.nx, ci + reach + 1)):
                if math.hypot(self.x0 + i * self.cell - x, self.y0 + j * self.cell - y) <= radius_m:
                    index = j * self.nx + i
                    if not target[index]:
                        marked += 1
                    target[index] = 1
        if base:
            self.exposed[:] = self.base_exposed
        return marked

    def reset_extra(self) -> None:
        """Forget marks added with base=False."""
        self.exposed[:] = self.base_exposed

    def segment_exposure(self, ax: float, ay: float, bx: float, by: float) -> int:
        d = math.hypot(bx - ax, by - ay)
        n = max(1, int(d / (0.5 * self.cell)))
        count, last = 0, -1
        for k in range(n + 1):
            index = self.index_of(ax + (bx - ax) * k / n, ay + (by - ay) * k / n)
            if index != last:
                count += self.exposed[index]
                last = index
        return count

    def plan(self, start, goal, weight: float) -> list[tuple[float, float]]:
        """A* from start to goal (x, y); the taut path as points, exact start and goal kept."""
        nx, ny, cell, exposed = self.nx, self.ny, self.cell, self.exposed
        source, sink = self.index_of(*start), self.index_of(*goal)
        gx, gy = self.center(sink)
        g_cost = {source: 0.0}
        came: dict[int, int] = {}
        heap = [(0.0, 0.0, source)]
        steps = ((1, 0, cell), (-1, 0, cell), (0, 1, cell), (0, -1, cell),
                 (1, 1, cell * SQRT2), (1, -1, cell * SQRT2), (-1, 1, cell * SQRT2), (-1, -1, cell * SQRT2))
        closed = bytearray(nx * ny)
        while heap:
            _f, cost, index = heapq.heappop(heap)
            if closed[index]:
                continue
            if index == sink:
                break
            closed[index] = 1
            i, j = index % nx, index // nx
            for di, dj, length in steps:
                ni, nj = i + di, j + dj
                if ni < 0 or nj < 0 or ni >= nx or nj >= ny:
                    continue
                neighbour = nj * nx + ni
                if closed[neighbour]:
                    continue
                new_cost = cost + length * (1.0 + weight * exposed[neighbour])
                if new_cost < g_cost.get(neighbour, math.inf):
                    g_cost[neighbour] = new_cost
                    came[neighbour] = index
                    cx, cy = self.x0 + ni * cell, self.y0 + nj * cell
                    heapq.heappush(heap, (new_cost + math.hypot(gx - cx, gy - cy), new_cost, neighbour))
        cells = [sink]
        while cells[-1] != source:
            previous = came.get(cells[-1])
            if previous is None:
                return [tuple(start), tuple(goal)]
            cells.append(previous)
        cells.reverse()
        points = [self.center(index) for index in cells]
        points[0], points[-1] = (float(start[0]), float(start[1])), (float(goal[0]), float(goal[1]))
        return self._taut(points, cells)

    def _taut(self, points, cells, lookahead: int = 40) -> list[tuple[float, float]]:
        exposed = self.exposed
        prefix = [0]
        for index in cells:
            prefix.append(prefix[-1] + exposed[index])
        out = [points[0]]
        i, n = 0, len(points) - 1
        while i < n:
            best = i + 1
            for j in range(min(n, i + lookahead), i + 1, -1):
                corner = prefix[j + 1] - prefix[i]
                ax, ay = points[i]
                bx, by = points[j]
                if self.segment_exposure(ax, ay, bx, by) <= corner:
                    best = j
                    break
            out.append(points[best])
            i = best
        return out


def path_length(points) -> float:
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(points, points[1:]))


def resample(points, spacing_m: float) -> list[tuple[float, float]]:
    """Points every spacing_m along a polyline (the first and last kept)."""
    if len(points) < 2:
        return list(points)
    out = [tuple(points[0])]
    carry = 0.0
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        length = math.hypot(bx - ax, by - ay)
        if length <= 0.0:
            continue
        s = spacing_m - carry
        while s <= length:
            out.append((ax + (bx - ax) * s / length, ay + (by - ay) * s / length))
            s += spacing_m
        carry = length - (s - spacing_m)
    if math.hypot(out[-1][0] - points[-1][0], out[-1][1] - points[-1][1]) > 1.0:
        out.append(tuple(points[-1]))
    return out


def exposure_seconds(points, speed_mps: float, agl_m: float, height_xy: HeightXY, sites, sample_s: float = 0.5) -> float:
    """Seconds a path flown at speed_mps and agl_m above the ground spends seen by any site.

    sites: [(HorizonTable, range_m)] — inside the range and above the site's horizon counts."""
    total = 0.0
    for px, py in resample(points, speed_mps * sample_s)[:-1]:
        pz = height_xy(px, py) + agl_m
        for table, range_m in sites:
            if math.hypot(px - table.x, py - table.y) <= range_m and table.visible(px, py, pz):
                total += sample_s
                break
    return total
