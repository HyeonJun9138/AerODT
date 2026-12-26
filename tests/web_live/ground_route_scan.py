"""What models.ground_routes answers, put together segment by segment without an index: the tests hold its answers against this."""
from bisect import bisect_right

from models import ground_routes as geometry

EPS = geometry._EPS


def segments(route):
    """(number, start, end, arc length at the start, length). Something that stands still is one segment of no length."""
    if len(route.points) == 1:
        return [(0, route.points[0], route.points[0], 0., 0.)]
    return [(i, a, b, route.distances[i], route.distances[i+1]-route.distances[i])
            for i, (a, b) in enumerate(zip(route.points, route.points[1:]))]


def boxes_apart(a, b, c, d, radius):
    return any(max(a[k], b[k])+radius < min(c[k], d[k]) or
               max(c[k], d[k])+radius < min(a[k], b[k]) for k in (0, 1))


def near_spot(route, point, radius, start, end):
    """Where a disc of exactly `radius` that follows the route between two arc lengths reaches a point."""
    found = []
    for _, a, b, origin, span in segments(route):
        if origin+span < start-EPS or origin > end+EPS or boxes_apart(a, b, point, point, abs(radius)+1.):
            continue
        part = geometry._circle_interval(a, b, point, radius)
        if part is not None:
            low, high = max(start, origin+span*part[0]), min(end, origin+span*part[1])
            if low <= high+EPS:
                found.append((low, high))
    return geometry._merge(found)


def cells(route, other, clearance):
    """Every segment against every one of the other route: (own segment, other segment, from, to)."""
    found = []
    for i, a, b, origin, span in segments(route):
        for j, c, d, _, _ in segments(other):
            part = None if boxes_apart(a, b, c, d, clearance) else geometry.capsule_interval(a, b, c, d, clearance)
            if part is not None:
                found.append((i, j, origin+span*part[0], origin+span*part[1]))
    return found


def near_route(route, other, radius, start=0., end=None, other_start=0., other_end=None, *, touched=None):
    """Where the route comes within the clearance of the other one between two of that one's arc lengths.

    `touched` are the cells of the pair, for a test that asks about many parts of it.
    """
    end = route.length_m if end is None else end
    other_end = other.length_m if other_end is None else other_end
    clearance = geometry._route_cache_clearance(radius)
    touched = cells(route, other, clearance) if touched is None else touched
    first, last = -1, len(other.points)
    if other_start > 0. or other_end < other.length_m:
        first = min(len(other.points)-2, max(0, bisect_right(other.distances, other_start)-1))
        last = min(len(other.points)-2, max(first, bisect_right(other.distances, other_end)-1))
    found = [(low, high) for _, j, low, high in touched if first < j < last]
    own, others = segments(route), segments(other)
    for i, j, low, high in touched:
        if j not in (first, last) or high < start-EPS or low > end+EPS:
            continue
        # A segment at the end of the part is swept only as far as the part goes.
        _, c, d, begin, length = others[j]
        shares = max(0., (other_start-begin)/length), min(1., (other_end-begin)/length)
        cut = [tuple(p+(q-p)*share for p, q in zip(c, d)) for share in shares]
        _, a, b, origin, span = own[i]
        part = geometry.capsule_interval(a, b, *cut, clearance)
        if part is not None:
            found.append((origin+span*part[0], origin+span*part[1]))
    return tuple((max(start, low), min(end, high)) for low, high in geometry._merge(found)
                 if high >= start-EPS and low <= end+EPS)
