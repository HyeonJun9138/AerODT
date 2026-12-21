"""Conservative protected volumes for configured terminal flight paths.

This is planning geometry, not predicted aircraft motion. Intersecting or close
terminal routes require an operational sequencing gate; en-route traffic still
uses the existing observed-state traffic awareness.
"""
import math


def segments(route, operation):
    stages = {'takeoff', 'climb'} if operation == 'departure' else {'descent', 'landing'}
    return [(a, b, phase.stage) for phase in route.phases if phase.stage in stages
            for a, b in zip(phase.points, phase.points[1:])]


def _point_distance(p, a, b):
    dx, dy = b[0]-a[0], b[1]-a[1]
    length = dx*dx+dy*dy
    t = max(0.0, min(1.0, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)) if length else 0.0
    return math.hypot(p[0]-a[0]-t*dx, p[1]-a[1]-t*dy)


def segment_distance(a, b, c, d):
    def cross(p, q, r):return (q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0])
    bounds = all(max(min(a[i], b[i]), min(c[i], d[i])) <= min(max(a[i], b[i]), max(c[i], d[i])) for i in (0, 1))
    if bounds and cross(a,b,c)*cross(a,b,d) <= 0 and cross(c,d,a)*cross(c,d,b) <= 0:
        return 0.0
    return min(_point_distance(a,c,d), _point_distance(b,c,d), _point_distance(c,a,b), _point_distance(d,a,b))


def _distance_with_vertical_limit(a, b, c, d, z_a, z_b, z_c, z_d, vertical_m):
    """Minimum horizontal separation among point pairs within the vertical limit.

    A point on each segment has parameters (t, u) in the unit square. The
    altitude constraint clips that square to a convex polygon; its affine
    image in horizontal-difference space contains every feasible separation.
    """
    polygon = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    altitude_offset = z_a - z_c
    altitude_t = z_b - z_a
    altitude_u = z_c - z_d
    for sign in (1.0, -1.0):
        clipped = []
        previous = polygon[-1]
        previous_value = sign * (altitude_offset + altitude_t * previous[0]
                                 + altitude_u * previous[1]) - vertical_m
        for current in polygon:
            current_value = sign * (altitude_offset + altitude_t * current[0]
                                    + altitude_u * current[1]) - vertical_m
            if (previous_value <= 0.0) != (current_value <= 0.0):
                fraction = previous_value / (previous_value - current_value)
                clipped.append((previous[0] + fraction * (current[0] - previous[0]),
                                previous[1] + fraction * (current[1] - previous[1])))
            if current_value <= 0.0:
                clipped.append(current)
            previous, previous_value = current, current_value
        polygon = clipped
        if not polygon:
            return None

    differences = [(a[0] - c[0] + t * (b[0] - a[0]) - u * (d[0] - c[0]),
                    a[1] - c[1] + t * (b[1] - a[1]) - u * (d[1] - c[1]))
                   for t, u in polygon]
    sides = [p[0] * q[1] - p[1] * q[0]
             for p, q in zip(differences, differences[1:] + differences[:1])]
    if (all(side >= 0.0 for side in sides) and any(side > 0.0 for side in sides)
            or all(side <= 0.0 for side in sides) and any(side < 0.0 for side in sides)):
        return 0.0

    closest_squared = math.inf
    for p, q in zip(differences, differences[1:] + differences[:1]):
        dx, dy = q[0] - p[0], q[1] - p[1]
        length_squared = dx * dx + dy * dy
        fraction = max(0.0, min(1.0, -(p[0] * dx + p[1] * dy) / length_squared)) if length_squared else 0.0
        x, y = p[0] + fraction * dx, p[1] + fraction * dy
        closest_squared = min(closest_squared, x * x + y * y)
    return math.sqrt(closest_squared)


def conflict(first, first_kind, second, second_kind, horizontal_m, vertical_m):
    """Check whether one pair of route points meets both separation limits.

    Returned vertical_gap_m remains the altitude-range lower bound; the
    reported horizontal_m is minimized subject to the vertical limit.
    """
    left, right = segments(first, first_kind), segments(second, second_kind)
    if not left or not right:
        return {'reason': 'terminal_geometry_missing'}  # No geometry is not proof of independence.
    origin = left[0][0]
    scale = 111320.0*math.cos(math.radians(origin[0]))
    def xy(p):return ((p[0]-origin[0])*111320.0, (p[1]-origin[1])*scale)
    tolerance_m = 1e-9  # Include floating-point boundary cases rather than under-protecting.
    for a, b, stage_a in left:
        a_xy, b_xy = xy(a), xy(b)
        for c, d, stage_b in right:
            vertical_gap = max(min(a[2],b[2]),min(c[2],d[2]))-min(max(a[2],b[2]),max(c[2],d[2]))
            if vertical_gap > vertical_m + tolerance_m:
                continue
            c_xy, d_xy = xy(c), xy(d)
            distance = segment_distance(a_xy, b_xy, c_xy, d_xy)
            if distance > horizontal_m + tolerance_m:
                continue
            distance = _distance_with_vertical_limit(a_xy, b_xy, c_xy, d_xy,
                                                     a[2], b[2], c[2], d[2],
                                                     vertical_m + tolerance_m)
            if distance is not None and distance <= horizontal_m + tolerance_m:
                return {'reason': 'terminal_paths_overlap', 'horizontal_m': round(distance, 1),
                        'vertical_gap_m': round(max(0.0,vertical_gap), 1),
                        'stages': [stage_a, stage_b]}
    return None


def clear_of(route, kind, position, horizontal_m, vertical_m):
    """A phase change alone does not prove the observed pose left the volume."""
    scale = 111320.0 * math.cos(math.radians(position[0]))
    for a, b, _ in segments(route, kind):
        if min(a[2], b[2]) - vertical_m <= position[2] <= max(a[2], b[2]) + vertical_m:
            left = ((a[0]-position[0])*111320.0, (a[1]-position[1])*scale)
            right = ((b[0]-position[0])*111320.0, (b[1]-position[1])*scale)
            if _point_distance((0, 0), left, right) <= horizontal_m:
                return False
    return True
