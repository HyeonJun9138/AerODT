"""Where the river buses sail: smooth tracks from pier to pier, how fast, and when.

Metres on a plane that touches the earth at ORIGIN, east and north. The lanes are the ways OpenStreetMap has for the
ships (they use the real spans of the bridges), moved to the right of them; between a lane and a pier the ship follows
the shortest way it can turn, smoothed so that neither its place nor its turning ever jumps. A track is a uniform cubic
B-spline of place and heading: at a pier the ship is pushed sideways by its thrusters and does not point where it goes.
"""
import json
import math
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ORIGIN = (126.98, 37.54)
STEP = 24.                  # metres between two points of a track
LANE = 15.                  # metres to the right of the mapped way
LENGTH, BEAM = 35., 9.5
SPEED = 6.7                 # metres a second under way, 13 knots
HEADWAY = 1728.             # seconds between two ships of a line: fifty of them make a day
LINES = {                   # ships of the line, stops of one round trip
    'west': (3, ['magok', 'mangwon', 'yeouido', 'mangwon']),
    'east': (5, ['yeouido', 'apgujeong', 'seoulsup', 'ttukseom', 'jamsil', 'ttukseom', 'seoulsup', 'apgujeong',
                 'yeouido', 'oksu', 'seoulsup', 'ttukseom', 'jamsil', 'ttukseom', 'seoulsup', 'oksu']),
}
# Traced from the aerial photograph: middle of the building (east, north), its length and breadth, the way its long
# side runs (degrees from east, left hand), and which side of that the river is on.
PIERS = {
    'magok': (-12018.5, 3893.2, 31., 9.6, 143.0, -1), 'mangwon': (-7544.1, 1621.4, 40.6, 15., 138.5, 1),
    'yeouido': (-4023.7, -1234.6, 40.6, 15., 135.0, -1), 'apgujeong': (3223.2, -1481.6, 40.6, 15., 46.2, 1),
    'oksu': (3355.5, -132.8, 31., 9.6, 56.0, -1), 'seoulsup': (5376.1, -232.6, 31., 9.6, 158.2, 1),
    'ttukseom': (7642.7, -1241.8, 40.6, 15., 158.2, 1), 'jamsil': (9261.7, -2355.2, 40.6, 15., 7.0, 1),
}
WEST_END, EAST_END = 'magok', 'jamsil'
# Where the photographed bridges have a pier too near to the lane: a point of the lane under the bridge (east, north),
# the way it goes there (degrees from east, left hand) and how far to the right the ship keeps, to pass amid two piers.
GATES = [
    (-6643, 459, -44, 8), (-4900, -394, -24, 14), (-8364, 1820, 158, -12), (6745, -1276, 152, -9), (4879, -277, -172, 6),
    (3041, -1568, -156, -25), (203, -3093, -180, -13), (-2548, -2409, 141, -6), (-2620, -2389, -39, -14), (-2044, -2767, -26, -12),
    (3013, -1593, 29, -6), (2947, -1494, 46, -4), (4855, -288, 10, -6), (6728, -1301, -28, -17), (2950, -1448, -134, 8), (-2006, -2752, 155, -3),
    (1366, -2576, -156, 14), (1374, -2606, 24, 20),   # Banpo and, seven metres over the water below it, Jamsu
]
GATE_FLAT, GATE_EASE = 45., 210.    # metres on either side of a bridge that keep straight, and over which it comes back


def plane():
    k, a, e2 = math.pi / 180, 6378137., 6.69437999014e-3
    w = math.sqrt(1 - e2 * math.sin(ORIGIN[1] * k) ** 2)
    return a / w * math.cos(ORIGIN[1] * k) * k, a * (1 - e2) / w ** 3 * k


def metres(points):
    p, (mx, my) = np.asarray(points, float), plane()
    return np.c_[(p[:, 0] - ORIGIN[0]) * mx, (p[:, 1] - ORIGIN[1]) * my]


def along(p):
    return np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]


def resample(p, step):
    s = along(p)
    keep = np.r_[True, np.diff(s) > 1e-6]
    p, s = p[keep], s[keep]
    t = np.linspace(0, s[-1], max(2, round(s[-1] / step) + 1))
    return np.c_[[np.interp(t, s, p[:, i]) for i in range(p.shape[1])]].T


def soften(p, sigma, step):
    """A Gaussian along the line; its ends stay where they are and keep their direction."""
    n = int(3 * sigma / step)
    if n < 1:
        return p
    kernel = np.exp(-.5 * (np.arange(-n, n + 1) * step / sigma) ** 2)
    kernel /= kernel.sum()
    n2 = min(n, len(p) - 1)
    head, tail = 2 * p[0] - p[n2:0:-1], 2 * p[-1] - p[-2:-n2 - 2:-1]
    if n2 < n:
        head = np.vstack([np.repeat(head[:1], n - n2, 0), head])
        tail = np.vstack([tail, np.repeat(tail[-1:], n - n2, 0)])
    q = np.vstack([head, p, tail])
    return np.c_[[np.convolve(q[:, i], kernel, 'valid') for i in range(p.shape[1])]].T


def turned(p):
    d = np.gradient(p, axis=0)
    return np.unwrap(np.arctan2(d[:, 1], d[:, 0]))


def shortest(a, b, radius, step=2.):
    """Dubins: the shortest way from pose to pose (east, north, heading) that never turns sharper than `radius`."""
    best = None
    for first in (1, -1):
        for last in (1, -1):
            ca = np.array(a[:2]) + radius * first * np.array([-math.sin(a[2]), math.cos(a[2])])
            cb = np.array(b[:2]) + radius * last * np.array([-math.sin(b[2]), math.cos(b[2])])
            d = cb - ca
            far, way = math.hypot(*d), math.atan2(d[1], d[0])
            if first == last:
                heading, straight = way, far
            else:
                if far < 2 * radius:
                    continue
                straight = math.sqrt(far * far - 4 * radius * radius)
                heading = way + first * math.asin(2 * radius / far)
            one = (first * (heading - a[2])) % (2 * math.pi)
            two = (last * (b[2] - heading)) % (2 * math.pi)
            one, two = (0 if x > 2 * math.pi - 1e-3 else x for x in (one, two))
            total = radius * (one + two) + straight
            if best is None or total < best[0]:
                best = (total, first, last, ca, cb, heading, one, two, straight)
    _, first, last, ca, cb, heading, one, two, straight = best
    points = []
    for f in np.linspace(0, 1, max(2, int(radius * one / step) + 1)):
        t = a[2] + first * one * f
        points.append(ca + radius * first * np.array([math.sin(t), -math.cos(t)]))
    leave = np.array([math.cos(heading), math.sin(heading)])
    start = points[-1]
    for f in np.arange(step, straight, step):
        points.append(start + leave * f)
    for f in np.linspace(0, 1, max(2, int(radius * two / step) + 1)):
        t = heading + last * two * f
        points.append(cb + radius * last * np.array([math.sin(t), -math.cos(t)]))
    return np.array(points)


def berth(name, heading):
    """Middle of the ship beside the pontoon, and the way it lies there: along the pier, whichever end is nearer `heading`."""
    x, y, _, wide, turn, side = PIERS[name]
    a = math.radians(turn)
    axis, river = np.array([math.cos(a), math.sin(a)]), side * np.array([-math.sin(a), math.cos(a)])
    out = wide / 2 + (3. if wide > 12 else 2.4) + .9 + BEAM / 2
    lies = axis if axis @ heading > 0 else -axis
    return np.array([x, y]) + river * out, lies, river


def lanes():
    ways = {name: metres(p) for name, p in json.loads((HERE / 'river_bus_sites.json').read_text(encoding='utf-8')).items()
            if name not in PIERS}
    fork = ways['yeouido_fork'][::-1]                       # from Yeouido upstream to where the two ways part
    rest = ways['fork_jamsil'][::-1]
    return {'west': ways['magok_yeouido'][::-1],            # all of them upstream, west to east
            'oksu': np.vstack([fork, ways['by_oksu'][::-1][1:], rest[1:]]),
            'apgujeong': np.vstack([fork, ways['by_apgujeong'][::-1][1:], rest[1:]])}


def nearest(line, point):
    return int(np.argmin(np.hypot(*(line - point).T)))


# How far the thrusters push a ship off its pier, over which length ahead, and how sharp it turns afterwards.
PUSH = {'leave': (11., 62.), 'arrive': (12., 70.)}
GENTLE, TIGHT = 230., 80.
YEOUIDO_LIES = 135.         # heads downstream: the vertiport beside it leaves no other way in


def joined(lane, here, way, pose, radius, leaving, most=1500):
    """From a pose to the lane, or from the lane to it: where they meet is where the least turning is needed."""
    best, fine = None, 2.
    t = turned(lane)
    for cut in range(280, int(most), 40):
        i = here + way * int(cut / fine)
        if not 0 <= i < len(lane):
            break
        on = (*lane[i], t[i])
        path = shortest(pose, on, radius) if leaving else shortest(on, pose, radius)
        turning = np.abs(np.diff(turned(path))).sum()
        cost = turning * 420 + cut * .35
        if best is None or cost < best[0]:
            best = (cost, i, path)
    return best[1:]


def leg(line, start, stop, ahead):
    """One passage: `line` runs the way the ship goes. Returns points (east, north, heading) STEP metres apart."""
    fine = 2.
    lane = soften(resample(line, fine), 55., fine)
    t = turned(lane)
    lane = lane + LANE * np.c_[np.sin(t), -np.cos(t)]
    downstream = np.array([math.cos(math.radians(YEOUIDO_LIES)), math.sin(math.radians(YEOUIDO_LIES))])
    ends = []
    for name, which in ((start, 'leave'), (stop, 'arrive')):
        here = nearest(lane, np.array(PIERS[name][:2]))
        flow = lane[min(here + 300, len(lane) - 1)] - lane[max(here - 300, 0)]
        if name == 'yeouido':
            flow = downstream
        elif name in (WEST_END, EAST_END) and which == 'leave':
            flow = -flow                                    # it lies as it came
        ends.append((here, *berth(name, flow), *PUSH[which]))
    (i0, p0, h0, r0, out, over), (i1, p1, h1, r1, off, under) = ends
    if start == 'yeouido':
        out, over = 30., 66.                                # clear of the vertiport's platform
    lean, most = .16, min(1500., (i1 - i0) * fine * .48)
    leaving, coming = h0 + lean * r0, h1 - lean * r1
    away, on = p0 + h0 * over + r0 * out, p1 - h1 * under + r1 * off
    back = start in (WEST_END, EAST_END) or start == 'yeouido' and ahead > 0
    first, head = joined(lane, i0, 1, (*away, math.atan2(leaving[1], leaving[0])), TIGHT if back else GENTLE, True, most)
    pose = (*on, math.atan2(coming[1], coming[0]))
    if stop == 'yeouido' and ahead > 0:                     # upstream: past the pier, then round to the right
        beyond = (*(p1 - h1 * 130 + r1 * (2 * TIGHT + 26)), math.atan2(-h1[1], -h1[0]))
        last, tail = joined(lane, i1, -1, beyond, GENTLE, False, most)
        tail = np.vstack([tail, shortest(beyond, pose, TIGHT)[1:]])
    else:
        last, tail = joined(lane, i1, -1, pose, GENTLE, False, most)
    if last <= first:
        raise ValueError(f'{start} and {stop} lie too close together')
    push = np.linspace(0, 1, 12)[:, None]
    ease = push ** 2 * (3 - 2 * push)
    begin = p0 + h0 * over * push + r0 * out * ease
    end = p1 - h1 * under * push[::-1] + r1 * off * ease[::-1]
    path = resample(np.vstack([begin[:-1], head, lane[first + 1:last], tail, end[1:]]), fine)
    path = soften(resample(soften(path, 16., fine), fine), 10., fine)
    path = through_gates(path)
    s = along(path)
    # Beside a pier the ship keeps lying along it while the thrusters push; further off it points where it goes.
    heading = soften(turned(path)[:, None], 22., fine)[:, 0]
    for lies, d in ((h0, s), (h1, s[-1] - s)):
        x = np.clip((d - 26) / 84, 0, 1)
        near = 1 - x * x * (3 - 2 * x)
        a, now = math.atan2(lies[1], lies[0]), heading[int(np.argmin(d))]
        heading = heading * (1 - near) + (a + 2 * math.pi * round((now - a) / (2 * math.pi))) * near
    heading = soften(heading[:, None], 10., fine)[:, 0]
    return thin(np.c_[path, heading], s)


def through_gates(path):
    s, t, moved = along(path), turned(path), np.zeros(len(path))
    for east, north, way, right in GATES:
        i = nearest(path, np.array((east, north)))
        apart = math.cos(t[i] - math.radians(way))
        if math.hypot(*(path[i] - (east, north))) > 12 or apart < .8:
            continue
        # What the ends of the track leave room for: a ship is back on its way before it comes alongside.
        ease = min(GATE_EASE, max(20., s[i] - GATE_FLAT - 60), max(20., s[-1] - s[i] - GATE_FLAT - 60))
        x = np.clip((np.abs(s - s[i]) - GATE_FLAT) / ease, 0, 1)
        moved += right * (1 - x ** 3 * (10 - 15 * x + 6 * x * x))
    return path + moved[:, None] * np.c_[np.sin(t), -np.cos(t)]


def thin(p, s):
    t = np.linspace(0, s[-1], max(8, round(s[-1] / STEP) + 1))
    return np.c_[[np.interp(t, s, p[:, i]) for i in range(3)]].T


def spline(points, u):
    """The curve the browser draws through the same points (river_bus_track.js)."""
    p = np.vstack([2 * points[0] - points[1], points, 2 * points[-1] - points[-2]])
    i = np.clip(np.floor(u).astype(int), 0, len(points) - 2)
    f = (u - i)[:, None]
    w = [(1 - f) ** 3 / 6, (3 * f ** 3 - 6 * f ** 2 + 4) / 6, (-3 * f ** 3 + 3 * f ** 2 + 3 * f + 1) / 6, f ** 3 / 6]
    return sum(w[k] * p[i + k] for k in range(4))


def tracks():
    lane, result = lanes(), {}
    for line, (_, stops) in LINES.items():
        for k, start in enumerate(stops):
            stop = stops[(k + 1) % len(stops)]
            if (start, stop) in result:
                continue
            fork = 'west' if line == 'west' else next((s for s in (start, stop) if s in ('oksu', 'apgujeong')), 'oksu')
            way = lane[fork]
            ahead = 1 if nearest(way, np.array(PIERS[stop][:2])) > nearest(way, np.array(PIERS[start][:2])) else -1
            result[start, stop] = leg(way[::ahead], start, stop, ahead)
    return result


# How long a ship takes to gather way and to lose it again (seconds); more where it has to turn round.
RAMPS = {'leave': 135., 'arrive': 200., 'leave_turning': 210., 'arrive_turning': 300.}
DWELL = 100.                # seconds at a pier on the way
EAST_TURN = 4990.           # seconds after leaving Yeouido that a ship leaves Jamsil again
WEST_TURN = 2550.           # after leaving Yeouido that a ship leaves Magok again
WEST_PHASE = 860.           # the western line leaves Yeouido this much after the eastern one


def length(points):
    d = spline(points, np.linspace(0, len(points) - 1, 4 * len(points)))
    return float(np.hypot(*np.diff(d[:, :2], axis=0).T).sum())


def timetable(track):
    """For each line: ships, phase, seconds of a round and its passages in order (from, to, departs, takes, ramps)."""
    lines = []
    for name, (ships, stops) in LINES.items():
        k = stops.index('yeouido')
        stops, rows, now = stops[k:] + stops[:k], [], 0.
        round_, trip = ships * HEADWAY, 0
        for i, start in enumerate(stops):
            stop = stops[(i + 1) % len(stops)]
            if start == 'yeouido':
                now = trip * round_
                trip += 1
            if start in (WEST_END, EAST_END):
                planned = (trip - 1) * round_ + (EAST_TURN if start == EAST_END else WEST_TURN)
                if planned < now:
                    raise ValueError(f'{start}: {now - planned:.0f} s late')
                now = planned
            back = start in (WEST_END, EAST_END) or name == 'east' and start == 'yeouido'
            up = RAMPS['leave_turning' if back else 'leave']
            down = RAMPS['arrive_turning' if name == 'west' and stop == 'yeouido' else 'arrive']
            takes = length(track[start, stop]) / SPEED + (up + down) / 2
            rows.append((start, stop, now, takes, up, down))
            now += takes + DWELL
        lines.append(dict(name=name, ships=ships, phase=0. if name == 'east' else WEST_PHASE, round=trip * round_,
                          # Where the way changes from trip to trip it changes from ship to ship as well.
                          stride=HEADWAY + (trip - 1) * round_, legs=rows))
        if now - DWELL > trip * round_:
            raise ValueError(f'{name}: the round takes {now:.0f} s')
    return lines


def sailed(t, takes, up, down, metres_):
    """Metres made good t seconds after casting off; speed rises and falls as x * x * (3 - 2x)."""
    speed = metres_ / (takes - (up + down) / 2)
    ramp = lambda x: x ** 3 - x ** 4 / 2
    t = np.clip(t, 0, takes)
    x, y = np.clip(t / up, 0, 1), np.clip((t - takes + down) / down, 0, 1)
    return speed * (up * ramp(x) + np.maximum(0, t - up) - down * ramp(y))


def fleet(track, lines, times):
    """Place and heading of every ship at each of `times` (seconds): list of arrays (east, north, heading), one a ship."""
    curves = {}
    for key, points in track.items():
        d = spline(points, np.linspace(0, len(points) - 1, 4 * len(points)))
        curves[key] = (np.r_[0, np.cumsum(np.hypot(*np.diff(d[:, :2], axis=0).T))], d)
    ships = []
    for line in lines:
        for k in range(line['ships']):
            tau = (times - line['phase'] - k * line['stride']) % line['round']
            pose = np.zeros((len(times), 3))
            for i, (start, stop, departs, takes, up, down) in enumerate(line['legs']):
                here = tau >= departs
                s, d = curves[start, stop]
                far = sailed(tau - departs, takes, up, down, s[-1])
                for axis in range(3):
                    pose[here, axis] = np.interp(far[here], s, d[:, axis])
            ships.append(pose)
    return ships


def clearance(a, b):
    """The least room between two ships (metres), each taken as three circles along its middle line."""
    spots = lambda p: [p[:, :2] + f * np.c_[np.cos(p[:, 2]), np.sin(p[:, 2])] for f in (-12., 0., 12.)]
    near = np.hypot(*(a - b)[:, :2].T) < 60
    if not near.any():
        return float(np.hypot(*(a - b)[:, :2].T).min()) - LENGTH
    return min(float(np.hypot(*(p[near] - q[near]).T).min()) for p in spots(a) for q in spots(b)) - 13.
