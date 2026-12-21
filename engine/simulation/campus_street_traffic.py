"""Clock-driven civilian street actors for the simulator's two camera renderers."""

from bisect import bisect_right
from itertools import accumulate, pairwise
from math import atan2, cos, degrees, dist, hypot, pi, sin
from .street_actor_motion import StreetMotion


class CampusLandingTraffic:
    """Independent crossings timed from the departure survey and takeoff."""

    # ID, appearance, start/end time and start/end offset (north, east, height).
    departure_passes = (("departure-walker", "person", 0., 5.74, (-2.5, 1.1, 0.), (4.5, 1.1, 0.)),)
    passes = (
        ("walker-a", "person", 1.5, 23., (-13.5, 0., 0.), (12.5, 0., 0.)),
        ("walker-b", "person", 5.5, 25., (12.5, 3.2, 0.), (-12., 1.8, 0.)),
        ("gull-a", "gull", 5.5, 17.5, (-14., -3., 4.5), (14., -3., 4.9)),
        ("pigeon", "pigeon", 7.8, 14.5, (.8, 17., 5.7), (-3.9, -14., 6.3)),
        ("crow", "crow", 11.8, 18.6, (17., 11.8, 2.6), (-16., -6.2, 2.3)),
        ("gull-b", "gull", 15.6, 22., (-14., 9., 6.9), (4., -15., 5.3)),
    )

    def __init__(self, area):
        self.north = area["north_m"]
        self.east = area["east_m"]

    def sample(self, landing_s, *, departure_s=None, time_s=0.):
        return (self._crossings(self.departure_passes, departure_s, 0., 0.)
                + self._crossings(self.passes, landing_s, self.north, self.east))

    @staticmethod
    def _crossings(passes, time_s, north, east):
        actors = []
        if time_s is None:
            return actors
        for key, appearance, begin, end, start, finish in passes:
            if not begin <= time_s <= end:
                continue
            elapsed = time_s - begin
            fraction = elapsed / (end - begin)
            dn, de, dh = (b - a for a, b in zip(start, finish))
            actor = dict(id=f"landing-{key}", north_m=north + start[0] + dn * fraction,
                         east_m=east + start[1] + de * fraction, height_m=start[2] + dh * fraction,
                         heading_deg=degrees(atan2(de, dn)) % 360)
            if appearance == "person":
                actors.append(dict(actor, kind="person", travel_m=dist(start, finish) * fraction))
            else:
                actors.append(dict(actor, kind="bird", species=appearance, phase_rad=(elapsed * 27) % (2 * pi)))
        return actors


def cut_corners(points, sharp=pi / 4, reach=6.):
    """A street's line with each sharp corner (a bend of more than `sharp`) cut into two gentler ones, `reach` metres
    (at most a third of each side) before and after it. A long vehicle turning at one point swept the other lane."""
    cut = list(points[:1])
    for i in range(1, len(points) - 1):
        a, p, b = points[i - 1], points[i], points[i + 1]
        into, out = atan2(p[1] - a[1], p[0] - a[0]), atan2(b[1] - p[1], b[0] - p[0])
        bend = (out - into + pi) % (2 * pi) - pi
        if abs(bend) <= sharp:
            cut.append(p)
            continue
        before, after = min(reach, dist(a, p) / 3), min(reach, dist(p, b) / 3)
        cut.append((p[0] - before * cos(into), p[1] - before * sin(into)))
        cut.append((p[0] + after * cos(out), p[1] + after * sin(out)))
    cut.extend(points[-1:] if len(points) > 1 else ())
    return cut


def mark_ends(points, reach):
    """A street's line with a vertex `reach` metres along it from each end, where its lanes begin to open into the
    turn at that end (StreetCircuit turn_lane), unless one is already within a metre of there."""
    along = list(accumulate((dist(a, b) for a, b in pairwise(points)), initial=0.))
    marked = list(points)
    if along[-1] <= 2 * reach + 2:
        return marked
    # The far mark first, so the index of the near one is still that of the line as given.
    for at in (along[-1] - reach, reach):
        i = min(bisect_right(along, at) - 1, len(points) - 2)
        if min(at - along[i], along[i + 1] - at) < 1.:
            continue
        (n1, e1), (n2, e2) = points[i], points[i + 1]
        f = (at - along[i]) / (along[i + 1] - along[i])
        marked.insert(i + 1, (n1 + f * (n2 - n1), e1 + f * (e2 - e1)))
    return marked


class StreetCircuit:
    """Two offset lanes joined by semicircular turns at the ends of an open way."""

    # Metres before each end over which a lane with a turn of its own (turn_lane) opens into it.
    OPENING_M = 16.

    def __init__(self, way, launch, lane, *, turn_lane=None):
        center = []
        for n, e in way["points"]:
            point = (n - launch[0], e - launch[1])
            if not center or point != center[-1]:
                center.append(point)
        center = cut_corners(center)
        if turn_lane is not None:
            center = mark_ends(center, self.OPENING_M)
        along = list(accumulate((dist(a, b) for a, b in pairwise(center)), initial=0.))
        normals, miters = [], []
        for i, point in enumerate(center):
            a, b = center[max(0, i - 1)], center[min(len(center) - 1, i + 1)]
            angle = atan2(b[1] - a[1], b[0] - a[0]) + pi / 2
            normals.append(angle)
            # At a corner the lane keeps its distance from both sides of the road (a mitred offset, at most twice):
            # offset along the bisector alone, the two lanes of a sharp corner closed to 0.9 m and a bus turning
            # there swept the other lane (the lakeside road's 105 degree bend, 2026-12-12).
            if 0 < i < len(center) - 1:
                bend = (atan2(b[1] - point[1], b[0] - point[0]) - atan2(point[1] - a[1], point[0] - a[0]) + pi) % (2 * pi) - pi
                miters.append(min(2., 1 / max(.5, cos(bend / 2))))
            else:
                miters.append(1.)
        def offset(i, angle):
            n, e = center[i]
            width = lane * miters[i]
            if turn_lane is not None:
                # The lane opens into its turn over the last OPENING_M only. Opened along the whole last stretch of
                # the way (80 m at the lakeside road's start), the vehicles' lane crossed the cycleway and the
                # pavement on the way to its wider turn (2026-12-12).
                to_end = min(along[i], along[-1] - along[i])
                if to_end < self.OPENING_M:
                    width += (turn_lane - width) * (1 - to_end / self.OPENING_M)
            return n + width * cos(angle), e + width * sin(angle)
        line = [offset(i, a) for i, a in enumerate(normals)]
        line.extend(offset(-1, normals[-1] - pi * step / 8) for step in range(1, 9))
        line.extend(offset(i, normals[i] - pi) for i in range(len(center) - 2, -1, -1))
        line.extend(offset(0, normals[0] - pi * (1 + step / 8)) for step in range(1, 8))
        line.append(line[0])
        self.points = line
        self.chainage = list(accumulate((dist(a, b) for a, b in pairwise(line)), initial=0.))
        self.vertices = len(center)

    def at_vertex(self, index, returning):
        return self.chainage[2 * self.vertices + 6 - index if returning else index]

    def pose(self, distance):
        s = distance % self.chainage[-1]
        i = bisect_right(self.chainage, s) - 1
        a, b = self.points[i:i + 2]
        f = (s - self.chainage[i]) / (self.chainage[i + 1] - self.chainage[i])
        dn, de = b[0] - a[0], b[1] - a[1]
        return a[0] + f * dn, a[1] + f * de, degrees(atan2(de, dn)) % 360


class CampusAirTraffic:
    """Civilian aircraft on independent paths along the mapped course."""

    # Initial chainage, signed speed, height above launch and lateral offset.
    profiles = ((-23., 3.5, 15., .8), (12., 3.2, 9., -.9), (74., -3.7, 17.5, .6),
                (192., -3.9, 10.5, -.6), (415., 4.2, 19.5, 1.), (638., -3.4, 13.5, -1.))

    def __init__(self, points, chainage, *, lakeside=False, profiles=None):
        if points[0] != points[-1] or chainage[-1] <= 0:
            raise ValueError("Air traffic requires a closed campus course")
        self.chainage = chainage
        if profiles is not None:
            self.profiles = profiles
        elif lakeside:
            self.profiles = tuple(((i + .2) * chainage[-1] / 12,
                                   (3.1 + .27 * (i % 5)) * (1 if i % 2 == 0 else -1),
                                   8.8 + .72 * ((5*i) % 12), (-1 if i % 2 else 1) * (3.4 + i % 4))
                                  for i in range(12))
        count = len(points) - 1
        normals = []
        for i in range(count):
            before, after = points[(i - 1) % count], points[(i + 1) % count]
            span = dist(before, after)
            normals.append(((before[1]-after[1])/span, (after[0]-before[0])/span) if span else (0., 0.))
        normals.append(normals[0])
        self.paths = [[(n + offset*dn, e + offset*de) for (n,e),(dn,de) in zip(points,normals)]
                      for _,_,_,offset in self.profiles]

    def sample(self, time_s):
        samples = []
        for number, ((start, speed, height, _), path) in enumerate(zip(self.profiles, self.paths), 1):
            s = (start + speed * time_s) % self.chainage[-1]
            i = bisect_right(self.chainage, s) - 1
            a, b = path[i:i + 2]
            length = self.chainage[i + 1] - self.chainage[i]
            dn, de = (b[0] - a[0]) / length, (b[1] - a[1]) / length
            f = (s - self.chainage[i]) / length
            n, e = a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])
            heading = degrees(atan2(de * speed, dn * speed)) % 360
            samples.append(dict(id=f"air-{number}", kind="drone", marker_id=number,
                                north_m=n, east_m=e, height_m=height, heading_deg=heading,
                                phase_rad=(time_s * 51 + number) % (2 * pi)))
        return samples


class CampusStreetTraffic:
    # The lakeside course begins on the shore lane itself (0.5 m from the lane's middle) and the aircraft lifts off
    # there, once its cameras are connected (2.4 s after the start in one recorded flight, 4.2 s in another), and
    # takes 2.7 s from the ground to a bus's roof. The column on that lane therefore stands with the launch point in
    # the widest gap between two of its vehicles while a flight reports its aircraft still under `CLEAR_M` over the
    # launch point (`follow`), at least `HOLD_S` from the start (all that a flight that reports nothing gets), then
    # comes up to speed in `RAMP_S` (a bus's 1.1 m/s² from 4.5 m/s). Without it the busy column ran a car over the
    # aircraft on the ground and another through it at 1.3 m (2026-12-12).
    HOLD_S, RAMP_S, CLEAR_M = 5.0, 4.0, 4.0
    # Half the length of each vehicle of the column [m] (the drawn models), for the gap at the launch point.
    HALF_LENGTH_M = {"car": 2.3, "van": 2.7, "bus": 6.1}
    HALF_WIDTH_M = {"car": .95, "van": 1.05, "bus": 1.3}
    # How far a bus's corners reach outside its lane on the lakeside vehicles' 8 m turn [m]: a 12.2 m by 2.55 m body
    # on that circle reaches sqrt(9.275^2 + 6.1^2) = 11.1 m from its centre, 1.83 m past its outer side.
    SWING_M = 2.0

    def __init__(self, site, launch, air_traffic=None, *, crossings=False, lakeside=False, parking_pass=False,
                 landing_route=False):
        self.air_traffic = air_traffic
        self.travellers = []
        self.pavement_offsets = {}
        self.motion = {}
        self.held = set()
        self.release_s = self.HOLD_S
        self.crossing_times = {}
        self.flocks = []
        self.lakeside_flocks = []
        self.dog_walkers = set()
        if lakeside or landing_route:
            self.add_lakeside(site, launch, crossings, landing_route=landing_route)
            if parking_pass:
                shuttle = site["parking_shuttle"]
                aisle = StreetCircuit(shuttle, launch, shuttle["lane_offset_m"])
                motion = StreetMotion(aisle, "bus", shuttle["speed_mps"])
                self.travellers.append(("parking-shuttle", "bus", aisle, shuttle["speed_mps"], 0.))
                self.motion["parking-shuttle"] = (motion, shuttle["initial_time_s"], 0.)
            return
        for way in site["paths"]:
            kind = way["kind"]
            if kind not in ("road", "avenue", "walk") or len(way["points"]) < 2:
                continue
            length = sum(dist(a, b) for a, b in pairwise(way["points"]))
            if length < 45:
                continue
            way_id = int(way["osm"].split("/")[-1])
            street = kind != "walk"
            lane = way["width_m"] * (.23 if street else .16)
            path = StreetCircuit(way, launch, lane)
            staged = crossings and way["osm"] in ("way/367251080", "way/367553840")
            if staged:
                # The camera rounds the lakeside bend and then the west junction.
                # Time several independent lane and pavement users through each field of view.
                vertex, arrival = (4, 35.) if way_id == 367251080 else (1, 73.)
                self.add_crossing(way, launch, vertex, arrival)
            n = max(1, min(5, int(length / (85 if street else 60))))
            types = ("car", "van", "bus", "bicycle") if street else ("person",)
            actors = [types[(way_id + i) % len(types)] for i in range(n)]
            # One lane, one pace: a campus road has no room to pass, so the users of a lane go at the slowest one's
            # speed and keep their spacing (at their own speeds a car drove through the bus ahead of it, 2026-12-12).
            # Where a crossing is staged its own lane users take the lane.
            pace = min(dict(car=5.4, van=4.8, bus=4.1, bicycle=2.8, person=1.22)[actor] for actor in actors)
            for i, actor in enumerate(actors):
                if staged and street:
                    continue
                self.travellers.append((f"{way_id}-{i}", actor, path, pace, length * i / n + way_id % 29))
            if street and length>=80:
                sidewalk=StreetCircuit(way,launch,way["width_m"]*.5+1.15)
                for i in range(1+int(length>=190)):
                    self.travellers.append((f"walk-{way_id}-{i}","person",sidewalk,
                                            1.05+.08*(way_id%4),length*(.27+.48*i)))
            if len(self.flocks) < 12:
                n0, e0 = way["points"][len(way["points"]) // 2]
                self.flocks.append((way_id, n0 - launch[0], e0 - launch[1]))
        if crossings:
            profiles = {}
            for key, kind, path, speed, offset in self.travellers:
                arrival = self.crossing_times.get(key, 0.)
                crossing = offset + arrival*speed
                stop = crossing + {"bus":18., "person":9., "car":-20., "van":-20., "bicycle":9.}[kind] if arrival else None
                spec = (path,kind,speed,stop)
                if spec not in profiles:
                    profiles[spec] = StreetMotion(path,kind,speed,stop)
                model = profiles[spec]
                self.motion[key] = (model,model.time_at(crossing)-arrival,0.)
            # Four people travel in each group, staggered along and across the same pavement.
            for key, kind, path, speed, phase in tuple(self.travellers):
                if kind != "person":
                    continue
                for i, (lag, side) in enumerate(((1.45, .42), (3.15, -.34), (4.65, .18)), 1):
                    member = f"crowd-{key}-{i}"
                    self.travellers.append((member, kind, path, speed, phase-lag))
                    self.pavement_offsets[member] = side
                    model,clock,_ = self.motion[key]
                    self.motion[member] = (model,clock,-lag)
            # A dog walks on the pavement beside an independent pedestrian at
            # each junction and beside two walkers elsewhere on the block.
            walkers = [key for key, kind, *_ in self.travellers if kind == "person"]
            self.dog_walkers.update(key for key in walkers if key.startswith("junction-") and key.endswith(("-4", "-6")))
            self.dog_walkers.update([key for key in walkers if key.startswith("walk-")][:2])

    def add_lakeside(self, site, launch, busy, *, landing_route=False):
        if landing_route:
            shore = next(w for w in site["paths"] if w["osm"] == "way/367251080")
            # Return outside the two building envelopes, where the full bus can swing clear.
            street = {"points": [(-81., -183.69), *shore["points"][1:6], (26.13, -123.21)]}
        else:
            shore = next(w for w in site["paths"] if w["osm"] == "way/367251088")
            street = {"points": shore["points"][2:13]}
        lane, cycle, walk = shore["width_m"]*.28, shore["width_m"]/2 + .50, shore["width_m"]/2+2.2
        turn = 4.2 if landing_route else 8.
        road = StreetCircuit(street, launch, lane, turn_lane=turn)
        # On the lakeside course the cycleway and the pavement turn round outside the vehicles' wide turn, as far
        # out as they run beside the road and as far again as a bus's corners swing out on that turn, so no lane
        # crosses another as they open into their turns. Inside it (cycleway 6.2 m, pavement 4.8 m) the vehicles
        # crossed both (2026-12-12). The landing route's narrow turns, between two buildings, keep their own.
        swing = self.SWING_M
        cycle_turn, walk_turn = (4.6, None) if landing_route else (turn + swing + cycle - lane, turn + swing + walk - lane)
        pavement = StreetCircuit(street, launch, walk, turn_lane=walk_turn)
        # All vehicles on a lane follow the lead bus's speed profile with a time
        # headway. Each slows at its own turn.
        convoy = StreetMotion(road, "bus", 4.5)
        kinds = ("bus", "car", "car", "van") if busy else ("car", "van", "bus", "car", "car")
        vehicles = 10 if landing_route else 56 if busy else 20
        for i in range(vehicles):
            key = f"shore-vehicle-{i+1}"
            self.travellers.append((key, kinds[i % len(kinds)], road, 4.5, 0.))
            self.motion[key] = (convoy, (i+.25)*convoy.times[-1]/vehicles, 0.)
        if not landing_route:
            self.hold_at_launch(road, convoy, [(f"shore-vehicle-{i+1}", kinds[i % len(kinds)]) for i in range(vehicles)])
        groups, members = (10, 2) if landing_route else (38, 4) if busy else (16, 2)
        for group in range(groups):
            speed = 1.03+.09*(group % 4)
            start = (group+.3)*pavement.chainage[-1]/groups
            for j in range(members):
                key = f"crowd-shore-{group+1}-{j+1}"
                self.travellers.append((key, "person", pavement, speed, start-1.7*j))
                self.pavement_offsets[key] = (.4, -.5, .16, -.25)[j]
            if group % 2 == 0:
                child = f"child-shore-{group+1}"
                self.travellers.append((child, "child", pavement, speed, start + 1.6))
                self.pavement_offsets[child] = .53
        cycleway = StreetCircuit(street, launch, cycle, turn_lane=cycle_turn)
        riders = 24 if busy else 8
        # One cycleway, one pace, as on the campus roads' lanes: at their own speeds (4.7 and 3.15 m/s) the
        # bicycles rode through the scooters ahead of them (2026-12-12).
        riding = StreetMotion(cycleway, "scooter", 3.6)
        for i in range(riders):
            kind = "bicycle" if i % 2 == 0 else "scooter"
            key = f"{kind}-shore-{i+1}"
            self.travellers.append((key, kind, cycleway, 0., 0.))
            self.motion[key] = (riding, (i+.51)*riding.times[-1]/riders, 0.)
        # Neighbouring birds bank across the road as a flock. Flock centres are
        # spread along the road, independent of the camera and its clock.
        flocks = 12 if busy else 6
        for i in range(flocks):
            n, e, heading = road.pose((i+.5)*road.chainage[-1]/flocks)
            self.lakeside_flocks.append((i, n, e, heading*pi/180, 4 if busy else 2))

    def hold_at_launch(self, road, convoy, column):
        """Stand the column with the launch point (0, 0) in its widest gap, in both of its lanes there, while the
        aircraft lifts off its lane."""
        step = .25
        near = [dist((0., 0.), road.pose(i * step)[:2]) for i in range(int(road.chainage[-1] / step))]
        if min(near) > 2.5:
            return
        # Where the circuit passes the launch point, and how far to the side: on the aircraft's own lane (0.5 m)
        # and the other way (2.4 m).
        passes = [(i * step, d) for i, d in enumerate(near) if d < 4. and d <= near[i - 1] and d <= near[(i + 1) % len(near)]]
        length, headway = road.chainage[-1], convoy.times[-1] / len(column)

        def clearance(shift):
            """The least room between the launch point and a vehicle's outline, ahead or behind and to the side."""
            worst = float("inf")
            for key, kind in column:
                travel = convoy.distance_at(self.motion[key][1] + shift)
                for launch, side in passes:
                    apart = (travel - launch) % length
                    ahead = max(0., min(apart, length - apart) - self.HALF_LENGTH_M[kind])
                    worst = min(worst, hypot(ahead, max(0., side - self.HALF_WIDTH_M[kind])))
            return worst

        # Over six headways, so the launch point may stand between any two kinds of the column's repeating order
        # (four or five long): within one headway the gap at hand could be a bus's.
        shift = max((headway * j / 60 for j in range(360)), key=clearance)
        for key, _ in column:
            model, clock, gap = self.motion[key]
            self.motion[key] = (model, clock + shift, gap)
            self.held.add(key)

    def follow(self, state):
        """A flight's state, before the road users of its moment are asked for: while its aircraft is low over the
        launch point the held column keeps standing."""
        if (self.held and state["altitude_m"] < self.CLEAR_M
                and (state["north_m"] ** 2 + state["east_m"] ** 2) ** .5 < self.CLEAR_M):
            self.release_s = max(self.release_s, state["time_s"])

    def column_time(self, t):
        """The held column's own clock: standing until it is released, then up to speed over RAMP_S."""
        start = self.release_s
        if t <= start:
            return 0.
        if t <= start + self.RAMP_S:
            return (t - start) ** 2 / (2 * self.RAMP_S)
        return t - start - self.RAMP_S / 2

    def add_crossing(self, way, launch, vertex, arrival):
        lane = way["width_m"] / 4
        pavement = way["width_m"] / 2 + 1.
        participants = (
            ("bus", lane, False, 3.8, 0.),
            ("car", lane, True, 4.6, 0.8),
            ("van", lane, False, 3.8, -14.),
            ("bicycle", pavement - .65, True, 2.4, -4.),
            ("person", pavement + .25, False, 1.2, 1.6),
            ("person", pavement + 1.15, False, 1.05, 3.0),
            ("person", -pavement, True, 1.35, 2.2),
        )
        for i, (kind, offset, returning, speed, spacing) in enumerate(participants):
            circuit = StreetCircuit(way, launch, offset)
            phase = circuit.at_vertex(vertex, returning) + spacing - arrival * speed
            key=f"junction-{way['osm'].split('/')[-1]}-{i}"
            self.travellers.append((key, kind, circuit, speed, phase))
            self.crossing_times[key]=arrival

    def sample(self, t):
        samples = []
        for key, kind, path, speed, offset in self.travellers:
            if key in self.motion:
                model,clock,gap = self.motion[key]
                travel = model.distance_at((self.column_time(t) if key in self.held else t)+clock)+gap
                n,e,heading = model.pose(travel)
            else:
                travel = speed * t + offset
                n,e,heading = path.pose(travel)
            if key in self.pavement_offsets:
                side = self.pavement_offsets[key]
                yaw = heading * pi / 180
                n, e = n - side * sin(yaw), e + side * cos(yaw)
            samples.append(dict(id=key, kind=kind, north_m=n, east_m=e, height_m=0.,
                                heading_deg=heading, phase_rad=travel % (2 * pi), travel_m=travel))
            if key in self.dog_walkers:
                yaw = heading * pi / 180
                lateral = 1.45 + .18 * sin(travel * .7)
                lead = .65 + .22 * cos(travel * .9)
                samples.append(dict(id=f"dog-{key}", kind="dog", north_m=n+lead*cos(yaw)-lateral*sin(yaw),
                                    east_m=e+lead*sin(yaw)+lateral*cos(yaw), height_m=0.,
                                    heading_deg=heading, phase_rad=travel % (2*pi), travel_m=travel))
        for key, n, e in self.flocks:
            a = .47 * t + key % 19
            dn, de = -5 * sin(a), 3.2 * cos(a)
            # Four wingbeats followed by a glide, with a different phase for each bird.
            burst = ((t + .093 * (key % 17)) % 1.15) / .52
            samples.append(dict(id=f"bird-{key}", kind="bird", north_m=n + 5 * cos(a), east_m=e + 3.2 * sin(a),
                                height_m=7.5 + 1.3 * sin(2 * a), heading_deg=degrees(atan2(de, dn)) % 360,
                                phase_rad=(8 * pi * min(1., burst)) % (2 * pi)))
        for group, n, e, bearing, count in self.lakeside_flocks:
            c, s = cos(bearing), sin(bearing)
            for j in range(count):
                a = (.29 + .018*(group % 4))*t + group*2.4 - j*.14
                ahead, side = 14*cos(a)-.8*j, 9*sin(a)+1.15*(j % 2)
                vn, ve = -14*sin(a)*c-9*cos(a)*s, -14*sin(a)*s+9*cos(a)*c
                beat = (t + .18*j + .21*group) % 1.12
                samples.append(dict(id=f"bird-shore-{group+1}-{j+1}", kind="bird",
                                    species=("gull", "sparrow", "pigeon", "crow")[group % 4],
                                    north_m=n+ahead*c-side*s, east_m=e+ahead*s+side*c,
                                    height_m=6.4+.7*(group % 4)+.32*j+1.2*sin(2*a),
                                    heading_deg=degrees(atan2(ve, vn)) % 360,
                                    phase_rad=(8*pi*min(1., beat/.55)) % (2*pi)))
        if self.air_traffic is not None:
            samples.extend(self.air_traffic.sample(t))
        return samples


class CampusLandingRouteTraffic(CampusLandingTraffic):
    """Independent shore traffic and staged conflicts in the Engineering forecourt."""

    passes = (
        ("walker-a", "person", 1.5, 17., (-6.2, 0., 0.), (11.5, 0., 0.)),
        ("walker-b", "person", 3.5, 25., (-5.4, -17., 0.), (-5.4, 13., 0.)),
        ("gull-a", "gull", .5, 13.5, (-18., -7., 8.7), (17., -4., 8.4)),
        ("pigeon", "pigeon", 2., 10., (.8, 17., 10.2), (-3.9, -14., 10.9)),
        ("crow", "crow", 5., 14., (17., 11.8, 4.6), (-16., -6.2, 4.3)),
        ("gull-b", "gull", 8.25, 15.5, (-14., 9., 7.2), (6., -15., 6.3)),
    )

    def __init__(self, area, site, launch):
        super().__init__(area)
        # A separate circuit over the lake gives the transit several layers of moving traffic.
        lake_loop = ((-122., -229.), (-83., -225.), (-49., -211.), (-14., -189.), (14., -170.),
                     (21., -190.), (5., -225.), (-55., -247.), (-108., -253.), (-122., -229.))
        points = tuple((n - launch[0], e - launch[1]) for n, e in lake_loop)
        chainage = tuple(accumulate((dist(a, b) for a, b in pairwise(points)), initial=0.))
        profiles = ((12., 4.1, 27., 2.5), (104., -4.6, 42., -2.5),
                    (185., 4.1, 33., 2.5), (267., -3.7, 23., -2.5))
        air = CampusAirTraffic(points, chainage, profiles=profiles)
        self.transit = CampusStreetTraffic(site, launch, air, landing_route=True)

    def sample(self, landing_s, *, departure_s=None, time_s=0.):
        return super().sample(landing_s, departure_s=departure_s) + self.transit.sample(time_s)
