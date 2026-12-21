"""Civil fixed-wing turn checks between the Gwangnaru and Jamsil simulation pads."""

from math import asin, atan2, ceil, cos, degrees, hypot, pi, radians, sin, sqrt


def turn_waypoints(pad, height, airspeed, sweep_deg, direction=1, lateral_accel=2.4):
    """An outbound reversal, then two tangent opposite turns ending on the line to the pad."""
    radius = airspeed**2 / lateral_accel
    angle = radians(sweep_deg)
    heading = atan2(pad["east_m"], pad["north_m"]) + pi
    north = east = 0.
    points = []

    def waypoint(name, ko, en, **extra):
        points.append(dict(id=name, label=ko, label_en=en, north_m=north, east_m=east, altitude_m=height, **extra))

    def straight(length):
        nonlocal north, east
        north += length * cos(heading)
        east += length * sin(heading)

    def arc(turn_radius, sweep, name, ko, en):
        nonlocal north, east, heading
        side = 1 if sweep > 0 else -1
        cn = north - side * turn_radius * sin(heading)
        ce = east + side * turn_radius * cos(heading)
        heading += radians(sweep)
        north = cn + side * turn_radius * sin(heading)
        east = ce - side * turn_radius * cos(heading)
        waypoint(name, ko, en, arc=dict(north_m=cn, east_m=ce, radius_m=turn_radius, sweep_deg=sweep))

    straight(48 * airspeed)
    waypoint("U_IN", "되돌이 진입", "Reversal entry")
    arc(radius * (1 - cos(angle)), direction * 180, "U_OUT", "180° 되돌이 종료", "180° reversal exit")
    straight(18 * airspeed)
    waypoint("S_IN", "S자 진입", "S-turn entry")
    arc(radius, direction * sweep_deg, "S_MID", "S자 반전", "S-turn reversal")
    arc(radius, -direction * sweep_deg, "S_OUT", "S자 종료", "S-turn exit")
    points.append(dict(pad))
    return points


def plot_path(points, step_deg=5):
    """Ground-track legs for the map, with exact arc endpoints and the arrival above the pad."""
    path = [[0., 0., 0.25], [0., 0., points[0]["altitude_m"]]]
    for point in points:
        arc = point.get("arc")
        if arc:
            cn, ce, radius = arc["north_m"], arc["east_m"], arc["radius_m"]
            start = atan2(path[-1][1] - ce, path[-1][0] - cn)
            steps = ceil(abs(arc["sweep_deg"]) / step_deg)
            for i in range(1, steps):
                angle = start + radians(arc["sweep_deg"]) * i / steps
                path.append([cn + radius * cos(angle), ce + radius * sin(angle), point["altitude_m"]])
        path.append([point["north_m"], point["east_m"], points[0]["altitude_m"]])
    path.append([points[-1]["north_m"], points[-1]["east_m"], .25])
    return path


def turn_leg(points, index, state, airspeed, wind):
    """Track a line or circular arc over the ground and capture its exit cross-section."""
    target = points[index]
    pn, pe = state["north_m"] - target["north_m"], state["east_m"] - target["east_m"]
    distance = hypot(pn, pe)
    arc = target.get("arc")
    if arc:
        cn, ce = arc["north_m"], arc["east_m"]
        rn, re = state["north_m"] - cn, state["east_m"] - ce
        side = 1 if arc["sweep_deg"] > 0 else -1
        curvature = side / arc["radius_m"]
        tangent = atan2(re, rn) + side * pi / 2
        end_tangent = atan2(target["east_m"] - ce, target["north_m"] - cn) + side * pi / 2
        cross = -side * (hypot(rn, re) - arc["radius_m"])
    else:
        start = points[index - 1] if index else {"north_m": 0., "east_m": 0.}
        tangent = end_tangent = atan2(target["east_m"] - start["east_m"], target["north_m"] - start["north_m"])
        cross = -pn * sin(tangent) + pe * cos(tangent)
        curvature = 0.
    course = tangent - atan2(cross, 4. * airspeed)
    wn, we, _ = wind
    speed = hypot(state["north_mps"], state["east_mps"])
    next_arc = points[index+1].get("arc") if index + 1 < len(points) else None
    next_curve = 0.
    if next_arc:
        next_side = 1 if next_arc["sweep_deg"] > 0 else -1
        next_curve = next_side / next_arc["radius_m"]
    # Start rolling toward the next bank before the shared tangent, including an S reversal.
    blend = max(0., 1 - distance / max(1., 2.0 * speed))
    commanded_curve = curvature + blend * (next_curve - curvature)
    wind_across = -wn * sin(course) + we * cos(course)
    true_speed = max(.78 * airspeed, state["airspeed_mps"])
    crab = asin(max(-.85, min(.85, wind_across / true_speed)))
    demand = max(abs(curvature), abs(next_curve) if distance < 7. * speed else 0.)
    offset = 0.
    if demand:
        # Keep some normal-mode bank authority for tracking in a following wind.
        ground_limit = sqrt(2.8 * cos(crab) / demand)
        wind_along = wn * cos(course) + we * sin(course)
        safe_airspeed = hypot(max(0., ground_limit - wind_along), wind_across)
        offset = max(-3., min(0., safe_airspeed - airspeed))
    # In a crosswind the air heading and the ground course rotate at different rates.
    feedforward = degrees(commanded_curve * speed**2 / (true_speed * cos(crab)))
    passed = pn * cos(end_tangent) + pe * sin(end_tangent) >= 0 and distance < 3 * airspeed
    return degrees(course - crab), distance, passed, feedforward, offset
