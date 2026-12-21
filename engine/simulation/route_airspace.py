"""Time reservations for shared pads, bidirectional corridors and at-grade crossings."""

import bisect


class Calendar:
    def __init__(self):
        self.runs = []
        self.max_span = 0.0

    def earliest(self, at, duration, direction=0, gap=0.0):
        # A preceding flight can only constrain a candidate inside this bound.
        i = bisect.bisect_left(self.runs, (at - self.max_span - gap,))
        while i < len(self.runs):
            enter, leave, ahead, headway = self.runs[i]
            sep = max(gap, headway)
            if direction and direction == ahead:
                # Check both ends: the follower cannot catch or overtake a
                # slower leader between them at constant segment speeds.
                before = min(enter - sep, leave - duration - sep)
                after = max(enter + sep, leave - duration + sep)
            else:
                before, after = enter - duration - sep, leave + sep
            if at <= before + 1e-7:
                # Later bookings may have a larger headway.
                if enter > at + duration + gap + self.max_span:
                    break
            elif at < after - 1e-7:
                at = after
            i += 1
        return at

    def add(self, at, duration, direction, gap):
        run = (at, at + duration, direction, gap)
        bisect.insort(self.runs, run)
        self.max_span = max(self.max_span, duration + gap)
        return run

    def busy(self, start, end):
        total, accounted = 0.0, start
        for begin, finish, _, _ in self.runs:
            if begin >= end:
                break
            stop = min(end, finish)
            total += max(0, stop - max(begin, accounted))
            accounted = max(accounted, stop)
        return total


def _crossing(a, b, c, d):
    """Fractions on each segment occupied by their intersection, including overlap."""
    x, y = b[0] - a[0], b[1] - a[1]
    u, v = d[0] - c[0], d[1] - c[1]
    h, k = c[0] - a[0], c[1] - a[1]
    det = x * v - y * u
    if abs(det) > 1e-14:
        t, w = (h * v - k * u) / det, (h * y - k * x) / det
        if -1e-8 <= t <= 1 + 1e-8 and -1e-8 <= w <= 1 + 1e-8:
            return (t, t), (w, w)
        return None
    if abs(h * y - k * x) > 1e-12 or x * x + y * y < 1e-18 or u * u + v * v < 1e-18:
        return None
    t0, t1 = sorted(((h * x + k * y) / (x * x + y * y), ((d[0] - a[0]) * x + (d[1] - a[1]) * y) / (x * x + y * y)))
    w0, w1 = sorted(((-h * u - k * v) / (u * u + v * v), ((b[0] - c[0]) * u + (b[1] - c[1]) * v) / (u * u + v * v)))
    if t1 < -1e-8 or t0 > 1 + 1e-8:
        return None
    return (max(0, t0), min(1, t1)), (max(0, w0), min(1, w1))


class Airspace:
    def __init__(self, network, located, traffic):
        self.traffic = traffic
        self.pads = {key: Calendar() for key, node in located.items() if node["kind"] == "fato"}
        self.calendars = {}
        self.links = {link["id"]: link for link in network["links"]}
        self.altitudes = {n["id"]: n["altitude_m"] for n in network["nodes"]}
        self.coordinates = {n: (p["longitude"], p["latitude"]) for n, p in located.items()}
        refs = {n["id"]: n["altitude_reference"] for n in network["nodes"]}
        layers = range(traffic["altitude_layers"])
        self.crossings = {(link, layer): [] for link in self.links for layer in layers}
        self.profiles = {}
        # Sweep longitude bounding boxes, then intersect in the local chart.
        segments = []
        for link in self.links.values():
            a, b = [(located[k]["longitude"], located[k]["latitude"]) for k in (link["from"], link["to"])]
            segments.append((min(a[0], b[0]), max(a[0], b[0]), min(a[1], b[1]), max(a[1], b[1]), link["id"], a, b))
        segments.sort()
        for i, (_, right, bottom, top, key, a, b) in enumerate(segments):
            for j in range(i + 1, len(segments)):
                left, _, low, high, other, c, d = segments[j]
                if left > right:
                    break
                if high < bottom or low > top:
                    continue
                spans = _crossing(a, b, c, d)
                if not spans:
                    continue
                # Physical FATOs share a port's schematic map coordinate. The
                # pad calendars identify them; a common line beyond it is still protected.
                if a in (c, d) or b in (c, d):
                    if abs(spans[0][1] - spans[0][0]) < 1e-8:
                        continue
                shared = ("crossing", key, other)
                left_link, right_link = self.links[key], self.links[other]
                endpoints = [lk[end] for lk in (left_link, right_link) for end in ("from", "to")]
                comparable = all(n in refs for n in endpoints) and len({refs[n] for n in endpoints}) == 1
                if not comparable:
                    cal = self.calendar(shared)
                    for identifier, span in zip((key, other), spans):
                        for layer in layers:
                            self.crossings[identifier, layer].append((cal, span))
                    continue

                def band(link, span, layer):
                    z = self.altitudes[link["from"]]
                    dz = self.altitudes[link["to"]] - z
                    return sorted(z + f * dz + layer * traffic["layer_spacing_m"] for f in span)

                for i_layer in layers:
                    low_a, high_a = band(left_link, spans[0], i_layer)
                    for j_layer in layers:
                        low_b, high_b = band(right_link, spans[1], j_layer)
                        if max(low_b - high_a, low_a - high_b) >= traffic["layer_spacing_m"] - 1e-6:
                            continue
                        cal = self.calendar((shared, i_layer, j_layer))
                        self.crossings[key, i_layer].append((cal, spans[0]))
                        self.crossings[other, j_layer].append((cal, spans[1]))

    def calendar(self, key):
        if key not in self.calendars:
            self.calendars[key] = Calendar()
        return self.calendars[key]

    def profile(self, path, cruise, layer):
        key = id(path), cruise, layer
        if key in self.profiles:
            return self.profiles[key]
        t = self.traffic
        at = t["takeoff_s"]
        dep = max(t["takeoff_s"], t["departure_separation_s"])
        arr = max(t["landing_s"], t["arrival_separation_s"])
        early = [(self.pads[path["nodes"][0]], 0, dep, 0, 0, "departure_fato")]
        last, hold_point = [], []
        times = [at]
        for index, (lk, origin, target, length, seg) in enumerate(path["legs"]):
            speed = cruise if seg == "F" else t["terminal_mps"]
            duration, gap = length / speed, t["link_separation_m"] / speed
            claims = last if index == len(path["legs"]) - 1 else early
            forward = self.links[lk]["from"] == origin
            lane = self.calendar(("link", lk, layer if seg == "F" else 0))
            claims.append((lane, at, duration, 1 if forward else -1, gap, "corridor"))
            for cal, (lo, hi) in self.crossings[lk, layer]:
                if not forward:
                    lo, hi = 1 - hi, 1 - lo
                claims.append((cal, at + lo * duration - gap / 2, (hi - lo) * duration + gap, 0, 0, "corridor"))
                if (index == len(path["legs"]) - 2 and hi >= 1 - 1e-8) or (claims is last and lo <= 1e-8):
                    hold_point.append(cal)
            at += duration
            times.append(at)
            if index < len(path["legs"]) - 1:
                # Unlayered terminal fixes mediate merges into or out of cruise.
                waypoint = self.calendar(("fix", self.coordinates[target]))
                claims.append((waypoint, at - gap / 2, gap, 0, 0, "corridor"))
                if index == len(path["legs"]) - 2:
                    hold_point.append(waypoint)
        last.append((self.pads[path["nodes"][-1]], at, arr, 0, 0, "arrival_fato"))
        result = early, last, times, hold_point
        self.profiles[key] = result
        return result

    @staticmethod
    def settle(start, claims, reasons):
        while True:
            previous = start
            for cal, offset, duration, direction, gap, reason in claims:
                allowed = cal.earliest(start + offset, duration, direction, gap) - offset
                if allowed > start + 1e-6:
                    start = allowed
                    reasons.add(reason)
            if start <= previous + 1e-6:
                return start

    def plan(self, path, aircraft, requested, stand_free, layer, outbound, inbound, single_pad):
        t = self.traffic
        route_early, route_last, times, hold_point = self.profile(path, aircraft.kind["cruise_mps"], layer)
        taxi = outbound["duration"]
        pad_lead = taxi if single_pad else outbound["clear"]
        early = [(cal, offset - taxi, d, way, gap, reason) for cal, offset, d, way, gap, reason in outbound["claims"]]
        early += [
            (route_early[0][0], -pad_lead, route_early[0][2] + pad_lead, 0, 0, "departure_fato"),
            *route_early[1:],
        ]
        arrival_pad = route_last[-1]
        last = [
            *route_last[:-1],
            (arrival_pad[0], times[-1], max(arrival_pad[2], t["landing_s"] + inbound["clear"]), 0, 0, "arrival_fato"),
        ]
        last.extend(
            (cal, times[-1] + t["landing_s"] + offset, d, way, gap, reason)
            for cal, offset, d, way, gap, reason in inbound["claims"]
        )
        reasons = set()
        ready = max(requested, max(aircraft.ready_s, t["start_minutes"] * 60) + taxi)
        if ready > requested + 1e-6:
            reasons.add("aircraft_turnaround" if aircraft.flights else "ground_taxi")
        ground = t["arrival_management"] == "ground_delay"
        if ground and stand_free > ready + times[-1]:
            ready = stand_free - times[-1]
            reasons.add("stand")
        while True:
            lift = self.settle(ready, early + last if ground else early, reasons)
            arrival = max(lift, stand_free - times[-1])
            if arrival > lift + 1e-6:
                reasons.add("stand")
            delayed = lift if ground else self.settle(arrival, last, reasons)
            hold = delayed - lift
            gap = t["link_separation_m"] / t["terminal_mps"]
            protected = (
                [(cal, times[-2] - gap / 2, hold + gap, 0, 0, "corridor") for cal in hold_point] if hold > 1e-6 else []
            )
            ready = self.settle(lift, protected, reasons)
            if ready <= lift + 1e-6:
                break
        touchdown = delayed + times[-1] + t["landing_s"]
        bookings = [(cal, lift + off, d, way, gap) for cal, off, d, way, gap, _ in early]
        bookings.extend((cal, delayed + off, d, way, gap) for cal, off, d, way, gap, _ in last)
        bookings.extend((cal, lift + off, d, way, gap) for cal, off, d, way, gap, _ in protected)
        return {
            "lift_off_s": lift,
            "touchdown_s": touchdown,
            "hold_s": hold,
            "taxi_out_s": lift - taxi,
            "stand_release_s": lift - taxi + outbound["clear"],
            "taxi_in_s": touchdown,
            "at_stand_s": touchdown + inbound["duration"],
            "taxi_in_points_m": inbound["points"],
            "taxi_out_points_m": outbound["points"],
            "times": [lift + value for value in times[:-1]] + [delayed + times[-1]],
            "departure_delay_s": lift - requested,
            "arrival_delay_s": lift - requested + hold,
            "delay_reasons": sorted(reasons),
            "altitude_layer": layer,
            "bookings": bookings,
            "path": path,
        }

    @staticmethod
    def commit(plan):
        return [(cal, cal.add(at, duration, way, gap)) for cal, at, duration, way, gap in plan["bookings"]]

    @staticmethod
    def undo(bookings):
        for cal, run in reversed(bookings):
            cal.runs.pop(bisect.bisect_left(cal.runs, run))
