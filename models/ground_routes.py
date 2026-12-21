"""Static polyline geometry for conservative circular ground footprints.

Geometry uses local north/east metres. Capsules cover the full linear sweep,
not only sampled aircraft centres. Bounded caches contain static geometry;
no aircraft observations or live runtime state are retained here.
"""
from bisect import bisect_right
from collections import OrderedDict, namedtuple
from dataclasses import dataclass
from functools import lru_cache, wraps, cached_property
import heapq
import math
import struct
import sys
from threading import RLock

try:
    import numpy as _np
except ImportError:  # the scalar scan below is the whole implementation then
    _np = None

_EPS = 1e-10
_CACHE_CLEARANCE_QUANTUM_M = 1e-3
# The byte cap now measures what is actually held (each shared route once, see
# _bounded_conflict_cache), so it can be set to real memory. A taxi run against
# a potential route on the same taxiway keeps a cell for every densified
# segment, about 16 KB a pair; a busy hour holds eight to twelve thousand pairs,
# which at 128 MiB was still evicting pairs in use. The entry cap binds first,
# at roughly a quarter of this.
_CONFLICT_CACHE_MAX_BYTES = 512*1024*1024
# Sized to the day, not to a unit test. Every aircraft's ground run is a route
# of its own and is asked against every potential route of its port (66 at
# most ports, 120 at Magok), so thirty aircraft on the ground already need
# more than two thousand live pairs. At 2048 the oldest still-needed pairs
# were evicted every tick and scanned again, for whole seconds, under the
# day's lock. An entry accounts for about 2 KB, so this is ~32 MB at most,
# and the byte cap below still bounds it.
_CONFLICT_CACHE_MAX_ENTRIES = 16384
_CELL = struct.Struct('<Idd')  # Exact float64 bounds; other segment is the group index.
_INTERVAL = struct.Struct('<dd')
_ConflictCacheInfo = namedtuple('ConflictCacheInfo',
                               'hits misses maxsize currsize bytes evictions')


# Raw cells are kept in the entry only while there are few of them. A taxi run
# against another aircraft's run on the same taxiway has thousands (every
# densified segment of one against every one of the other), and holding them
# all made such an entry hundreds of kilobytes: a busy hour blew through the
# byte cap, the cap evicted pairs still in use every tick, and the day froze
# for seconds while they were scanned again under its lock. Everything that
# runs each tick reads the merged own-route intervals; the raw cells are wanted
# only for the two clipped boundary segments of a partial query, and those are
# remade per segment on demand and kept in a small cache of their own.
_INLINE_CELLS = 256


@dataclass(frozen=True, slots=True)
class _PackedConflictCells:
    interval_groups: tuple[bytes, ...]
    count: int
    route: object = None
    other: object = None
    radius: float = 0.
    inline_groups: tuple[bytes, ...] | None = None
    # True when the two routes' bounding boxes were already apart, so nothing
    # was scanned: an answer that costs one comparison to make again.
    disjoint: bool = False
    # The unions of every _BLOCK consecutive other-segments, so a range query
    # sorts a few block unions and two partial ends instead of every union in
    # the range. Merging unions that are already merged gives the same
    # components as merging their members: the sweep joins two intervals when
    # the gap is within _EPS, and a union's hull spans exactly its members'
    # coverage plus such gaps, so nothing joins or parts that would not have.
    block_unions: tuple[bytes, ...] | None = None

    def __len__(self):
        return self.count

    @property
    def groups(self):
        if self.inline_groups is not None:
            return self.inline_groups
        return _cells_by_other_segment(self.route, self.other, self.radius)

    def __iter__(self):
        # Preserve the former own-segment/other-segment order for diagnostics.
        # Runtime consumers read group buffers directly, without this merge.
        def cells(j, data):
            return ((i, j, low, high) for i, low, high in _CELL.iter_unpack(data))
        return heapq.merge(*(cells(j, data) for j, data in enumerate(self.groups) if data),
                           key=lambda cell: (cell[0], cell[1]))

    def retained_bytes(self):
        inline = self.inline_groups or ()
        return (sys.getsizeof(self)+sys.getsizeof(self.count)+sys.getsizeof(inline)
                +sum(sys.getsizeof(data) for data in inline)
                +sys.getsizeof(self.interval_groups)+sum(sys.getsizeof(data) for data in self.interval_groups)
                +sum(sys.getsizeof(data) for data in self.block_unions or ()))


def _route_retained_bytes(route):
    # Charge shared geometry to each key conservatively. Eviction therefore
    # bounds retained key references as well as the packed cell payload.
    # Build/charge the immutable point index before this route enters the
    # bounded cache, so later live point queries cannot add uncharged storage.
    tree = route._point_tree if len(route.points) > _POINT_SCAN_MIN_SEGMENTS else ()
    vector = route._vector_data if _np is not None else ()
    return (sys.getsizeof(route)+sys.getsizeof(route.__dict__)
            +sys.getsizeof(route.points)+sum(sys.getsizeof(point)
                +sum(sys.getsizeof(value) for value in point) for point in route.points)
            +sys.getsizeof(route.distances)+sum(map(sys.getsizeof, route.distances))
            +sys.getsizeof(route.bounds)+sum(map(sys.getsizeof, route.bounds))
            +sys.getsizeof(tree)+sum(sys.getsizeof(node)+sum(map(sys.getsizeof, node)) for node in tree)
            +sys.getsizeof(vector)+sum(sys.getsizeof(column) for column in vector))


def _bounded_conflict_cache(compute):
    entries = OrderedDict()   # key -> (result, cost): the packed cells and entry overhead
    routes = {}               # route -> [keys holding it, its bytes]: charged once, not per key
    lock = RLock()
    hits = misses = retained = evictions = 0

    # A route is one object however many pairs name it. The old accounting
    # charged its points to every entry, and a taxi run that starts from where
    # the aircraft stands is a route of five hundred densified points asked
    # against a hundred potential routes of its port: fifty kilobytes counted a
    # hundred times, five megabytes for one aircraft, and thirty aircraft on the
    # ground "held" far more than the byte cap while actually holding a few
    # megabytes. So the cap evicted pairs still in use on every tick and the
    # scans ran again -- under the day's lock, for seconds. Now a route is
    # charged when the first key holding it is stored and released when the
    # last one goes, which is what the cap was meant to bound.
    def _charge(route, sizes):
        nonlocal retained
        held = routes.get(route)
        if held is None:
            routes[route] = [1, sizes[route]]
            retained += sizes[route]
        else:
            held[0] += 1

    def _release(route):
        nonlocal retained
        held = routes[route]
        held[0] -= 1
        if held[0] == 0:
            retained -= held[1]
            del routes[route]

    def _evict_oldest():
        nonlocal retained, evictions
        (route, other, _), (_, cost) = entries.popitem(last=False)
        retained -= cost
        _release(route)
        _release(other)
        evictions += 1

    @wraps(compute)
    def cached(route, other, radius):
        nonlocal hits, misses, retained
        key = (route, other, radius)
        with lock:
            if key in entries:
                hits += 1
                entries.move_to_end(key)
                return entries[key][0]
            misses += 1
        result = compute(route, other, radius)
        # A pair whose boxes never met is not worth a slot: most potential
        # routes of a port are nowhere near a given taxi run, and the empty
        # answer is remade for the one comparison that produced it.
        if result.disjoint:
            return result
        cost = result.retained_bytes()+sys.getsizeof(key)+sys.getsizeof(radius)+256  # LRU/dict entry overhead.
        with lock:
            if key in entries:  # Another reader may have completed the same static pair.
                entries.move_to_end(key)
                return entries[key][0]
            # A route shared by many pairs has already been measured. Keep its
            # size locally as well: eviction below can release its last old key.
            sizes = {item: routes[item][1] if item in routes else _route_retained_bytes(item)
                     for item in (route, other)}
            def extra():
                return sum(size for item, size in sizes.items() if item not in routes)
            if cost+extra() <= _CONFLICT_CACHE_MAX_BYTES:
                while entries and (retained+cost+extra() > _CONFLICT_CACHE_MAX_BYTES or
                                   len(entries) >= _CONFLICT_CACHE_MAX_ENTRIES):
                    _evict_oldest()
                # Releasing the last key can make a previously shared route
                # newly chargeable. Oversize results remain usable, not cached.
                if retained+cost+extra() <= _CONFLICT_CACHE_MAX_BYTES:
                    _charge(route, sizes)
                    _charge(other, sizes)
                    entries[key] = (result, cost)
                    retained += cost
        return result

    def cache_clear():
        nonlocal hits, misses, retained, evictions
        with lock:
            entries.clear()
            routes.clear()
            hits = misses = retained = evictions = 0

    def cache_info():
        with lock:
            return _ConflictCacheInfo(hits, misses, _CONFLICT_CACHE_MAX_ENTRIES,
                                      len(entries), retained, evictions)

    cached.cache_clear = cache_clear
    cached.cache_info = cache_info
    return cached


def _route_cache_clearance(radius):
    """Upper-only cache envelope; exact point/capsule helpers are unchanged.

    A half-cell positive guard keeps nominal model sizes off cell boundaries.
    At ordinary metre scales the added radius is at most 1.5 cells. At extreme
    finite magnitudes a cell is below one ULP: preserve the finite input rather
    than overflow or reduce its clearance.
    """
    if not math.isfinite(radius) or radius < 0.:
        raise ValueError('route clearance must be finite and nonnegative')
    scaled = radius/_CACHE_CLEARANCE_QUANTUM_M
    if not math.isfinite(scaled):
        return radius
    upper = math.ceil(scaled+.5)*_CACHE_CLEARANCE_QUANTUM_M
    return max(radius, upper) if math.isfinite(upper) else radius


def _dot(a, b):
    return a[0]*b[0]+a[1]*b[1]


def _sub(a, b):
    return a[0]-b[0], a[1]-b[1]


def _lerp(a, b, t):
    return a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t


def _band(value, slope, low, high):
    # Called twice for every capsule test, so the two-element sort and the
    # clamping builtins are written out rather than called.
    if -_EPS < slope < _EPS:
        return (0., 1.) if low-_EPS <= value <= high+_EPS else None
    a = (low-value)/slope
    b = (high-value)/slope
    if a > b:
        a, b = b, a
    if a < 0.:
        a = 0.
    if b > 1.:
        b = 1.
    return (a, b) if a <= b+_EPS else None


def _circle_interval(a, b, centre, radius):
    # The arithmetic below is `_sub`/`_dot` written out. This is the innermost
    # function of the ground permission pass -- tens of thousands of calls per
    # tick, every one of them five Python frames deep for six multiplications --
    # so the helpers are spelled out here and kept above for everyone else.
    ax, ay = a
    bx, by = b
    cx, cy = centre
    vx, vy = bx-ax, by-ay
    ox, oy = ax-cx, ay-cy
    aa = vx*vx+vy*vy
    bb = ox*vx+oy*vy
    cc = ox*ox+oy*oy-radius*radius
    if aa < _EPS:
        return (0., 1.) if cc <= _EPS else None
    discriminant = bb*bb-aa*cc
    if discriminant < -_EPS:
        return None
    root = math.sqrt(discriminant if discriminant > 0. else 0.)
    low, high = (-bb-root)/aa, (-bb+root)/aa
    if low < 0.:
        low = 0.
    if high > 1.:
        high = 1.
    return (low, high) if low <= high+_EPS else None


def capsule_interval(a, b, c, d, radius):
    """Parameter interval of segment AB within radius of segment CD."""
    cx, cy = c
    dx, dy = d
    axis_x, axis_y = dx-cx, dy-cy
    length = math.hypot(axis_x, axis_y)
    if length < _EPS:
        return _circle_interval(a, b, c, radius)
    ax, ay = a
    unit_x, unit_y = axis_x/length, axis_y/length
    normal_x, normal_y = -unit_y, unit_x
    ox, oy = ax-cx, ay-cy
    vx, vy = b[0]-ax, b[1]-ay
    intervals = [x for x in (_circle_interval(a, b, c, radius),
                             _circle_interval(a, b, d, radius)) if x is not None]
    along = _band(ox*unit_x+oy*unit_y, vx*unit_x+vy*unit_y, 0., length)
    across = _band(ox*normal_x+oy*normal_y, vx*normal_x+vy*normal_y, -radius, radius)
    if along is not None and across is not None:
        low, high = max(along[0], across[0]), min(along[1], across[1])
        if low <= high+_EPS:
            intervals.append((low, high))
    if not intervals:
        return None
    # The capsule is convex, so the union is a single interval.
    return min(x[0] for x in intervals), max(x[1] for x in intervals)


@dataclass(frozen=True)
class RouteGeometry:
    points: tuple[tuple[float, float], ...]
    distances: tuple[float, ...]
    bounds: tuple[float, float, float, float]

    @cached_property
    def _hash_value(self):
        return hash((self.points,self.distances,self.bounds))

    def __hash__(self):
        # Static geometry is immutable. Avoid walking hundreds of coordinates
        # again for every bounded-cache or per-decision dictionary lookup.
        return self._hash_value

    @property
    def length_m(self):
        return self.distances[-1]

    @cached_property
    def _bounded(self):
        # Built once per geometry: the ground permission pass asked for these
        # rows for every (request, observation) pair of every logical step.
        return _bounded_rows(self)

    @cached_property
    def _boxes(self):
        """The rows' arc origin, span and box as arrays, for the point scan."""
        if _np is None:
            return None
        rows = self._bounded
        return tuple(_np.array([row[k] for row in rows], dtype=float) for k in (3, 4, 5, 6, 7, 8))

    @cached_property
    def _point_tree(self):
        """Arc-ordered bounding tree; contains static geometry, never observers."""
        return _point_tree_nodes(self._bounded)

    @cached_property
    def _vector_data(self):
        """Immutable segment columns shared by every static route-pair scan."""
        return _vector_segment_data(self._bounded)

    def point_at(self, distance_m):
        if len(self.points) == 1:
            return self.points[0]
        distance = max(0., min(self.length_m, distance_m))
        index = min(len(self.points)-2, max(0, bisect_right(self.distances, distance)-1))
        span = self.distances[index+1]-self.distances[index]
        return _lerp(self.points[index], self.points[index+1],
                     (distance-self.distances[index])/span)

    def potential_egress_intervals(self, routes, radius, start):
        """Static conflict zones in facility order, clipped to today's progress."""
        if start > self.length_m:
            return
        # Point obstacles use exact (unquantized) projection on each segment.
        # Real observed positions never enter the static route cache.
        for other, intervals in _potential_egress(self, routes, _route_cache_clearance(radius)):
            if intervals is None:
                yield from self.occupied_intervals(other, radius, start)
            else:
                for low, high in intervals:
                    if high >= start-_EPS:
                        yield max(start, low), high

    def occupied_intervals(self, other, radius_m, start_m=0., end_m=None,
                           other_start_m=0., other_end_m=None):
        """Own arc-length intervals whose swept disc intersects the other path."""
        end = self.length_m if end_m is None else end_m
        other_end = other.length_m if other_end_m is None else other_end_m
        if start_m > end or other_start_m > other_end:
            return ()
        if len(other.points) == 1:
            # Observed obstacle positions are transient, not static cache keys.
            # Broad-phase bounds only reject distant points. The extra metre
            # keeps numeric tangency tolerance entirely in the exact test.
            x,y=other.points[0];margin=abs(radius_m)+1.
            lo_x,lo_y,hi_x,hi_y=self.bounds
            if x<lo_x-margin or x>hi_x+margin or y<lo_y-margin or y>hi_y+margin:
                return ()
            intervals = []
            for _,a,b,origin,span,_,_,_,_ in _point_candidates(self, x, y, margin, start_m, end):
                interval = _circle_interval(a, b, other.points[0], radius_m)
                if interval is not None:
                    low = max(start_m, origin+span*interval[0])
                    high = min(end, origin+span*interval[1])
                    if low <= high+_EPS:
                        intervals.append((low, high))
            return _merge(intervals)
        # Only route-vs-route static geometry receives conservative cache
        # padding. The point-observation branch above uses its exact radius.
        radius_m = _route_cache_clearance(radius_m)
        # The same rejection already exists in _conflict_cells. Apply it before
        # partial queries allocate empty groups for every segment of a distant
        # route and repeatedly visit caches that deliberately omit such pairs.
        a0, a1, a2, a3 = self.bounds
        b0, b1, b2, b3 = other.bounds
        if a2+radius_m < b0 or b2+radius_m < a0 or a3+radius_m < b1 or b3+radius_m < a1:
            return ()
        if other_start_m <= 0. and other_end >= other.length_m:
            return tuple((max(start_m, low), min(end, high))
                         for low, high in _static_intervals(self, other, radius_m)
                         if high >= start_m-_EPS and low <= end+_EPS)
        first = min(len(other.points)-2,
                    max(0, bisect_right(other.distances, other_start_m)-1))
        last = min(len(other.points)-2,
                   max(first, bisect_right(other.distances, other_end)-1))
        cells = _conflict_cells(self, other, radius_m)
        if not cells:
            return ()
        intervals = list(_segment_range_intervals(self, other, radius_m, first+1, last-1))
        # Only the two clipped boundary segments need fresh capsule arithmetic.
        # All complete segments are a reusable static path slice.
        for j in sorted({first, last}):
            cells_by_segment = (cells.inline_groups if cells.inline_groups is not None
                                else {j: _raw_cells_for_segment(self, other, radius_m, j)})
            origin_b = other.distances[j]
            span_b = other.distances[j+1]-origin_b
            c = _lerp(other.points[j], other.points[j+1],
                      max(0., (other_start_m-origin_b)/span_b))
            d = _lerp(other.points[j], other.points[j+1],
                      min(1., (other_end-origin_b)/span_b))
            for i, low, high in _CELL.iter_unpack(cells_by_segment[j]):
                if high < start_m-_EPS or low > end+_EPS:
                    continue
                if len(self.points) == 1:
                    a = b = self.points[0]
                    origin = span = 0.
                else:
                    a, b = self.points[i:i+2]
                    origin = self.distances[i]
                    span = self.distances[i+1]-origin
                interval = capsule_interval(a, b, c, d, radius_m)
                if interval is not None:
                    intervals.append((origin+span*interval[0], origin+span*interval[1]))
        return tuple((max(start_m, low), min(end, high)) for low, high in _merge(intervals)
                     if high >= start_m-_EPS and low <= end+_EPS)


# The same path tuple comes back every logical step for every aircraft rolling
# on it (a request per step per aircraft), and the value-keyed cache below has
# to hash its few hundred points to find it each time -- measured at 8% of a
# busy tick. A tuple is immutable, so the object itself is the key while it
# lives; the entry keeps it alive, so its id cannot be reused underneath it.
_IDENTITY_GEOMETRY_MAX = 1024
_identity_geometry = {}


def route_geometry(path_m):
    if len(path_m) == 1:
        point = path_m[0]
        return RouteGeometry(path_m, (0.,), (*point, *point))
    if type(path_m) is not tuple:
        return _cached_route_geometry(path_m)
    entry = _identity_geometry.get(id(path_m))
    if entry is not None and entry[0] is path_m:
        return entry[1]
    geometry = _cached_route_geometry(path_m)
    if len(_identity_geometry) >= _IDENTITY_GEOMETRY_MAX:
        _identity_geometry.clear()
    _identity_geometry[id(path_m)] = (path_m, geometry)
    return geometry


@lru_cache(maxsize=512)
def _cached_route_geometry(path_m):
    """Build a reusable static route, discarding only zero-length segments."""
    clean = [path_m[0]]
    distances = [0.]
    for point in path_m[1:]:
        length = math.dist(clean[-1], point)
        if length > _EPS:
            clean.append(point)
            distances.append(distances[-1]+length)
    points = tuple(clean)
    return RouteGeometry(points, tuple(distances),
                         (min(p[0] for p in points), min(p[1] for p in points),
                          max(p[0] for p in points), max(p[1] for p in points)))


def _segments(route):
    if len(route.points) == 1:
        yield 0, route.points[0], route.points[0], 0., 0.
    else:
        for i, (a, b) in enumerate(zip(route.points, route.points[1:])):
            yield i, a, b, route.distances[i], route.distances[i+1]-route.distances[i]


def _boxes_apart(a, b, c, d, radius):
    return any(max(a[k], b[k])+radius < min(c[k], d[k]) or
               max(c[k], d[k])+radius < min(a[k], b[k]) for k in (0, 1))


@lru_cache(maxsize=512)
def _bounded_rows(route):
    return tuple((i, a, b, origin, span,
                  min(a[0], b[0]), min(a[1], b[1]),
                  max(a[0], b[0]), max(a[1], b[1]))
                 for i, a, b, origin, span in _segments(route))


def _bounded_segments(route):
    """Reuse exact endpoint bounds without changing samples or arc lengths."""
    try:
        return route._bounded
    except AttributeError:  # a bare geometry-like object, as some tests build
        return _bounded_rows(route)


# Below this many segments the six array operations cost more than the loop.
_POINT_SCAN_MIN_SEGMENTS = 32
_POINT_TREE_LEAF_SEGMENTS = 8


def _point_tree_nodes(rows):
    nodes = []

    def build(first, last):
        index = len(nodes)
        nodes.append(None)
        if last-first <= _POINT_TREE_LEAF_SEGMENTS:
            group = rows[first:last]
            bounds = (min(row[3] for row in group), max(row[3]+row[4] for row in group),
                      min(row[5] for row in group), min(row[6] for row in group),
                      max(row[7] for row in group), max(row[8] for row in group))
            right = 0
        else:
            middle = (first+last)//2
            left = build(first, middle)
            right = build(middle, last)
            a, b = nodes[left], nodes[right]
            bounds = (min(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]),
                      min(a[3], b[3]), max(a[4], b[4]), max(a[5], b[5]))
        nodes[index] = (*bounds, first, last, right)
        return index

    build(0, len(rows))
    return tuple(nodes)


def _point_candidates(route, x, y, margin, start_m, end):
    """The segments the point scan tests exactly: those whose arc range meets
    [start_m, end] and whose box, grown by the margin, holds the point.

    Dense routes skip whole distant subtrees before testing individual rows.
    Node extrema are selected from the rows, not rounded grid coordinates;
    rejection uses the same margin arithmetic as the exact row filter.
    Left-to-right traversal preserves the original interval accumulation order.
    """
    rows = _bounded_segments(route)
    tree = getattr(route, '_point_tree', None) if len(rows) >= _POINT_SCAN_MIN_SEGMENTS else None
    if tree is not None:
        result = []
        pending = [0]
        while pending:
            index = pending.pop()
            lo_arc, hi_arc, lo_x, lo_y, hi_x, hi_y, first, last, right = tree[index]
            if (hi_arc < start_m-_EPS or lo_arc > end+_EPS
                    or x < lo_x-margin or x > hi_x+margin or y < lo_y-margin or y > hi_y+margin):
                continue
            # A complete subtree inside the query needs no per-segment box
            # arithmetic either. This matters for densely sampled taxi paths:
            # the safety radius often contains dozens of consecutive knots.
            if (lo_arc >= start_m-_EPS and hi_arc <= end+_EPS
                    and not (x < hi_x-margin or x > lo_x+margin
                             or y < hi_y-margin or y > lo_y+margin)):
                result.extend(rows[first:last])
                continue
            if right:
                pending.append(right)
                pending.append(index+1)
                continue
            for k in range(first, last):
                row = rows[k]
                if not (row[3]+row[4] < start_m-_EPS or row[3] > end+_EPS
                        or x < row[5]-margin or x > row[7]+margin
                        or y < row[6]-margin or y > row[8]+margin):
                    result.append(row)
        return result
    boxes = getattr(route, '_boxes', None) if len(rows) >= _POINT_SCAN_MIN_SEGMENTS else None
    if boxes is None:
        return [row for row in rows
                if not (row[3]+row[4] < start_m-_EPS or row[3] > end+_EPS)
                and not (x<row[5]-margin or x>row[7]+margin or y<row[6]-margin or y>row[8]+margin)]
    origin, span, lo_x, lo_y, hi_x, hi_y = boxes
    keep = ~((origin+span < start_m-_EPS) | (origin > end+_EPS)
             | (x < lo_x-margin) | (x > hi_x+margin) | (y < lo_y-margin) | (y > hi_y+margin))
    return [rows[k] for k in _np.flatnonzero(keep)]


# Cells this wide index the other route's segments; a run's segment asks only
# the cells its box (grown by the radius) touches. Pairs that would have passed
# the exact box test always share a cell, so the grid only skips pairs the test
# would have rejected -- every pair it does hand on still gets that exact test.
_GRID_MIN_PAIRS = 2048
_GRID_PAD_M = 1e-3


@lru_cache(maxsize=512)
def _segment_grid(route, cell):
    index = {}
    for segment in _bounded_segments(route):
        _, _, _, _, _, min_x, min_y, max_x, max_y = segment
        for gx in range(math.floor(min_x/cell), math.floor(max_x/cell)+1):
            for gy in range(math.floor(min_y/cell), math.floor(max_y/cell)+1):
                index.setdefault((gx, gy), []).append(segment)
    return index


def _candidate_pairs(route, other, radius):
    """Every (own segment, other segment) pair whose boxes come within `radius`,
    own segments in order: exactly the pairs the plain double loop tested."""
    own = _bounded_segments(route)
    others = _bounded_segments(other)
    if len(own)*len(others) <= _GRID_MIN_PAIRS:
        for i, a, b, origin, span, amin_x, amin_y, amax_x, amax_y in own:
            for j, c, d, _, _, bmin_x, bmin_y, bmax_x, bmax_y in others:
                if (amax_x+radius < bmin_x or bmax_x+radius < amin_x or
                        amax_y+radius < bmin_y or bmax_y+radius < amin_y):
                    continue
                yield i, a, b, origin, span, j, c, d
        return
    cell = max(4., 2.*radius)
    index = _segment_grid(other, cell)
    pad = radius+_GRID_PAD_M
    for i, a, b, origin, span, amin_x, amin_y, amax_x, amax_y in own:
        seen = set()
        for gx in range(math.floor((amin_x-pad)/cell), math.floor((amax_x+pad)/cell)+1):
            for gy in range(math.floor((amin_y-pad)/cell), math.floor((amax_y+pad)/cell)+1):
                for segment in index.get((gx, gy), ()):
                    j = segment[0]
                    if j in seen:
                        continue
                    seen.add(j)
                    _, c, d, _, _, bmin_x, bmin_y, bmax_x, bmax_y = segment
                    if (amax_x+radius < bmin_x or bmax_x+radius < amin_x or
                            amax_y+radius < bmin_y or bmax_y+radius < amin_y):
                        continue
                    yield i, a, b, origin, span, j, c, d


# The pair scan as array arithmetic. A taxi run against another aircraft's run
# on the same taxiway is tens of thousands of segment pairs, and in the scalar
# loop each pair was five Python frames of arithmetic: 286 ms for one pair of
# Magok runs, once for every claim a landing aircraft meets, under the day's
# lock. Here the per-other-segment values that need a library call (the axis
# length from math.hypot, the unit and normal) are still computed in Python,
# exactly as capsule_interval computes them, and only the per-pair arithmetic
# runs elementwise -- in the same operation order, so every float is the one
# the scalar code produces. Verified bit-identical against the scalar scan on
# thousands of random and real route pairs (2026-09-22). Small pairs keep the
# scalar loop: below a few hundred pairs numpy's call overhead is the cost.
_VECTOR_MIN_PAIRS = 256
_CELL_DTYPE = _np.dtype([('i', '<u4'), ('lo', '<f8'), ('hi', '<f8')]) if _np is not None else None  # == '<Idd'


def _vector_circle(vx, vy, ox, oy, radius):
    np = _np
    aa = vx*vx+vy*vy
    bb = ox*vx+oy*vy
    cc = ox*ox+oy*oy-radius*radius
    degenerate = aa < _EPS
    disc = bb*bb-aa*cc
    with np.errstate(divide='ignore', invalid='ignore'):
        root = np.sqrt(np.where(disc > 0., disc, 0.))
        low = (-bb-root)/aa
        high = (-bb+root)/aa
    low = np.where(low < 0., 0., low)
    high = np.where(high > 1., 1., high)
    valid = (~degenerate) & (disc >= -_EPS) & (low <= high+_EPS)
    degenerate_valid = degenerate & (cc <= _EPS)
    low = np.where(degenerate_valid, 0., low)
    high = np.where(degenerate_valid, 1., high)
    return low, high, valid | degenerate_valid


def _vector_band(value, slope, low, high):
    np = _np
    flat = (slope > -_EPS) & (slope < _EPS)
    with np.errstate(divide='ignore', invalid='ignore'):
        a = (low-value)/slope
        b = (high-value)/slope
    swap = a > b
    first = np.where(swap, b, a)
    second = np.where(swap, a, b)
    first = np.where(first < 0., 0., first)
    second = np.where(second > 1., 1., second)
    valid = (~flat) & (first <= second+_EPS)
    flat_valid = flat & (value >= low-_EPS) & (value <= high+_EPS)
    first = np.where(flat_valid, 0., first)
    second = np.where(flat_valid, 1., second)
    return first, second, valid | flat_valid


def _vector_segment_data(rows):
    """Prepare per-segment arithmetic once, independently of a paired route."""
    np = _np
    n = len(rows)
    column = lambda k, count, source: np.fromiter((s[k] for s in source), float, count)
    point = lambda k, c, count, source: np.fromiter((s[k][c] for s in source), float, count)
    ax, ay, bx, by = point(1, 0, n, rows), point(1, 1, n, rows), point(2, 0, n, rows), point(2, 1, n, rows)
    origin, span = column(3, n, rows), column(4, n, rows)
    bounds = tuple(column(k, n, rows) for k in (5, 6, 7, 8))
    axis_x, axis_y = bx-ax, by-ay
    length = np.fromiter((math.hypot(float(x), float(y)) for x, y in zip(axis_x, axis_y)), float, n)
    short = length < _EPS
    with np.errstate(divide='ignore', invalid='ignore'):
        unit_x = axis_x/length
        unit_y = axis_y/length
    columns = (ax, ay, bx, by, origin, span, *bounds, unit_x, unit_y, length, short)
    for item in columns:
        item.flags.writeable = False
    return columns


def _vector_scan(own, others, radius, *, own_data=None, other_data=None):
    """Every intersecting (own, other) segment pair, in stable segment order."""
    np = _np
    if own_data is None:
        own_data = _vector_segment_data(own)
    if other_data is None:
        other_data = _vector_segment_data(others)
    ax, ay, bx, by, origin, span, amin_x, amin_y, amax_x, amax_y = own_data[:10]
    cx, cy, dx, dy = other_data[:4]
    bmin_x, bmin_y, bmax_x, bmax_y = other_data[6:10]
    unit_x, unit_y, length, short = other_data[10:]
    normal_x = -unit_y
    normal_y = unit_x
    keep = ~((amax_x[:, None]+radius < bmin_x[None, :]) | (bmax_x[None, :]+radius < amin_x[:, None]) |
             (amax_y[:, None]+radius < bmin_y[None, :]) | (bmax_y[None, :]+radius < amin_y[:, None]))
    ii, jj = np.nonzero(keep)
    if len(ii) == 0:
        empty = np.empty(0, dtype=np.int64)
        return empty, empty, np.empty(0), np.empty(0)
    a_x, a_y, b_x, b_y = ax[ii], ay[ii], bx[ii], by[ii]
    c_x, c_y, d_x, d_y = cx[jj], cy[jj], dx[jj], dy[jj]
    vx = b_x-a_x
    vy = b_y-a_y
    ox = a_x-c_x
    oy = a_y-c_y
    low1, high1, valid1 = _vector_circle(vx, vy, ox, oy, radius)
    low2, high2, valid2 = _vector_circle(vx, vy, a_x-d_x, a_y-d_y, radius)
    ux, uy, nx, ny, length_j = unit_x[jj], unit_y[jj], normal_x[jj], normal_y[jj], length[jj]
    along_a, along_b, along_valid = _vector_band(ox*ux+oy*uy, vx*ux+vy*uy, 0., length_j)
    across_a, across_b, across_valid = _vector_band(ox*nx+oy*ny, vx*nx+vy*ny, -radius, radius)
    low3 = np.maximum(along_a, across_a)
    high3 = np.minimum(along_b, across_b)
    valid3 = along_valid & across_valid & (low3 <= high3+_EPS)
    is_short = short[jj]
    valid2 = valid2 & ~is_short
    valid3 = valid3 & ~is_short
    lows = np.stack([np.where(valid1, low1, np.inf), np.where(valid2, low2, np.inf), np.where(valid3, low3, np.inf)])
    highs = np.stack([np.where(valid1, high1, -np.inf), np.where(valid2, high2, -np.inf), np.where(valid3, high3, -np.inf)])
    valid = valid1 | valid2 | valid3
    low = lows.min(axis=0)
    high = highs.max(axis=0)
    cell_low = origin[ii]+span[ii]*low
    cell_high = origin[ii]+span[ii]*high
    chosen = np.nonzero(valid)[0]
    return ii[chosen], jj[chosen], cell_low[chosen], cell_high[chosen]


@_bounded_conflict_cache
def _conflict_cells(route, other, radius):
    """Cache intersecting segment pairs, never frame-by-frame geometry scans."""
    a0, a1, a2, a3 = route.bounds
    b0, b1, b2, b3 = other.bounds
    width = max(1, len(other.points)-1)
    if a2+radius < b0 or b2+radius < a0 or a3+radius < b1 or b3+radius < a1:
        empty = (b'',)*width
        return _PackedConflictCells(empty, 0, route, other, radius, empty, disjoint=True)
    own = _bounded_segments(route)
    others = _bounded_segments(other)
    if _np is not None and len(own)*len(others) > _VECTOR_MIN_PAIRS:
        ii, jj, lows, highs = _vector_scan(own, others, radius,
                                        own_data=route._vector_data, other_data=other._vector_data)
        count = len(ii)
        if count > _INLINE_CELLS:
            # Large pairs need merged intervals, not hundreds of thousands of
            # Python (segment, low, high) objects discarded immediately after
            # merging. Keep the exact float64 endpoints in packed groups.
            unions = _vector_interval_groups(jj, lows, highs, width)
            return _PackedConflictCells(unions, count, route, other, radius,
                                        block_unions=_block_unions(unions))
        found = [[] for _ in range(width)]
        for i, j, low, high in zip(ii.tolist(), jj.tolist(), lows.tolist(), highs.tolist()):
            found[j].append((i, low, high))
    else:
        found = [[] for _ in range(width)]
        count = 0
        for i, a, b, origin, span, j, c, d in _candidate_pairs(route, other, radius):
            overlap = capsule_interval(a, b, c, d, radius)
            if overlap is None:
                continue
            # Consumers need only the own-route interval; reverse arc bounds
            # were unused and doubled capsule work for every intersecting pair.
            found[j].append((i, origin+span*overlap[0], origin+span*overlap[1]))
            count += 1
    unions = tuple(b''.join(_INTERVAL.pack(low, high) for low, high in
                            _merge((low, high) for _, low, high in cells)) for cells in found)
    blocks = _block_unions(unions)
    inline = None
    if count <= _INLINE_CELLS:
        # Own segments in order within each group, as the plain scan packed them.
        inline = tuple(b''.join(_CELL.pack(i, low, high)
                                for i, low, high in sorted(cells, key=lambda cell: cell[0]))
                       for cells in found)
    return _PackedConflictCells(unions, count, route, other, radius, inline, block_unions=blocks)


def _vector_interval_groups(indices, lows, highs, width):
    """The same sorted interval union as _merge, grouped by other segment."""
    np = _np
    if not len(indices):
        return (b'',)*width
    order = np.lexsort((highs, lows, indices))
    indices, lows, highs = indices[order], lows[order], highs[order]
    same = indices[1:] == indices[:-1]
    # Disjoint own arc segments are already ordered at both ends. Only groups
    # with a nested interval need a prefix maximum before testing for a gap.
    for group in np.unique(indices[1:][same & (highs[1:] < highs[:-1])]):
        first, end = np.searchsorted(indices, (group, group+1))
        np.maximum.accumulate(highs[first:end], out=highs[first:end])
    starts = np.r_[0, np.flatnonzero(~same | (lows[1:] > highs[:-1]+_EPS))+1]
    ends = np.r_[starts[1:]-1, len(indices)-1]
    packed = np.empty((len(starts), 2), dtype='<f8')
    packed[:, 0], packed[:, 1] = lows[starts], highs[ends]
    data = packed.tobytes()
    offsets = (np.searchsorted(indices[starts], np.arange(width+1))*_INTERVAL.size).tolist()
    return tuple(data[a:b] for a, b in zip(offsets, offsets[1:]))


@lru_cache(maxsize=16384)
def _raw_cells_for_segment(route, other, radius, j):
    """The raw cells of one other-segment, packed exactly as the full scan would."""
    a0, a1, a2, a3 = route.bounds
    b0, b1, b2, b3 = other.bounds
    if a2+radius < b0 or b2+radius < a0 or a3+radius < b1 or b3+radius < a1:
        return b''
    own = _bounded_segments(route)
    segment = _bounded_segments(other)[j]
    if _np is not None and len(own) > _VECTOR_MIN_PAIRS:
        ii, _, lows, highs = _vector_scan(own, (segment,), radius, own_data=route._vector_data,
                                        other_data=tuple(column[j:j+1] for column in other._vector_data))
        packed = _np.empty(len(ii), dtype=_CELL_DTYPE)
        packed['i'] = ii
        packed['lo'] = lows
        packed['hi'] = highs
        return packed.tobytes()
    _, c, d, _, _, bmin_x, bmin_y, bmax_x, bmax_y = segment
    data = bytearray()
    for i, a, b, origin, span, amin_x, amin_y, amax_x, amax_y in own:
        if (amax_x+radius < bmin_x or bmax_x+radius < amin_x or
                amax_y+radius < bmin_y or bmax_y+radius < amin_y):
            continue
        overlap = capsule_interval(a, b, c, d, radius)
        if overlap is None:
            continue
        data.extend(_CELL.pack(i, origin+span*overlap[0], origin+span*overlap[1]))
    return bytes(data)


def _merge(intervals):
    merged = []
    for low, high in sorted(intervals):
        if merged and low <= merged[-1][1]+_EPS:
            merged[-1] = (merged[-1][0], max(merged[-1][1], high))
        else:
            merged.append((low, high))
    return tuple(merged)


@lru_cache(maxsize=16384)
def _static_intervals(route, other, radius):
    return _merge(interval for data in _conflict_cells(route,other,radius).interval_groups
                  for interval in _INTERVAL.iter_unpack(data))


@lru_cache(maxsize=256)
def _potential_egress(route, configured, clearance):
    """Only immutable facility geometry; discard empty zones, retain the original order."""
    result = []
    for other in configured:
        if same_route_geometry(route, other):
            continue
        if len(other.points) == 1:
            result.append((other, None))
            continue
        a, b, c, d = route.bounds
        x, y, z, w = other.bounds
        if c+clearance < x or z+clearance < a or d+clearance < y or w+clearance < b:
            continue
        intervals = tuple((low, min(route.length_m, high)) for low, high in
                          _static_intervals(route, other, clearance) if low <= route.length_m+_EPS)
        if intervals:
            result.append((other, intervals))
    return tuple(result)


def _cells_by_other_segment(route, other, radius):
    cells = _conflict_cells(route, other, radius)
    if cells.inline_groups is not None:
        return cells.inline_groups
    return tuple(_raw_cells_for_segment(route, other, radius, j)
                 for j in range(max(1, len(other.points)-1)))


# Other-segments per pre-merged block. A taxi run against a claim has a few
# hundred segments, and the claim's progress moves `first` by one every metre
# or so, so each move re-merged hundreds of unions -- 8% of a busy tick.
_BLOCK = 16


def _block_unions(unions):
    return tuple(b''.join(_INTERVAL.pack(low, high) for low, high in
                          _merge(interval for data in unions[start:start+_BLOCK]
                                 for interval in _INTERVAL.iter_unpack(data)))
                 for start in range(0, len(unions), _BLOCK))


@lru_cache(maxsize=16384)
def _segment_range_intervals(route, other, radius, first, last):
    # Integer segment indices identify static subgeometry, not observed state.
    if last < first:
        return ()
    # Per-segment unions share the raw cell cache's byte budget and eviction.
    # A sliding query sorts compact unions, not every intersecting cell pair.
    cells = _conflict_cells(route, other, radius)
    groups = cells.interval_groups
    blocks = cells.block_unions
    if blocks is not None and last-first+1 >= 2*_BLOCK:
        head_end = -(-first//_BLOCK)*_BLOCK      # first index of the first whole block
        tail_start = (last+1)//_BLOCK*_BLOCK     # first index after the last whole block
        if tail_start > head_end:
            parts = (*groups[first:head_end], *blocks[head_end//_BLOCK:tail_start//_BLOCK],
                     *groups[tail_start:last+1])
            return _merge(interval for data in parts for interval in _INTERVAL.iter_unpack(data))
    return _merge(interval for data in groups[first:last+1]
                  for interval in _INTERVAL.iter_unpack(data))


@lru_cache(maxsize=1024)
def same_route_geometry(route, other):
    """Recognize the same physical centreline despite reversed/dense samples."""
    if route.points == other.points or route.points == tuple(reversed(other.points)):
        return True
    tolerance = 1e-5
    forward = (math.dist(route.points[0], other.points[0]) <= tolerance and
               math.dist(route.points[-1], other.points[-1]) <= tolerance)
    reverse = (math.dist(route.points[0], other.points[-1]) <= tolerance and
               math.dist(route.points[-1], other.points[0]) <= tolerance)
    if not (forward or reverse) or abs(route.length_m-other.length_m) > tolerance:
        return False
    for a, b in ((route, other), (other, route)):
        # Centreline identity is an exact tolerance check, not a traffic
        # reservation: do not widen it with the operational cache envelope.
        covered = _static_intervals(a, b, tolerance)
        if not covered or covered[0][0] > _EPS or covered[-1][1] < a.length_m-_EPS:
            return False
        if len(covered) != 1:
            return False
    return True

