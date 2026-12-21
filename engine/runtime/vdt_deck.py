"""Kinematic ground handling for the manual KP-2 flight, in the existing flight's N/E frame."""

from math import atan2, ceil, cos, degrees, hypot, radians, sin

from models import ground_motion


class DeckFrame:
    """Pilot steers on the deck. The plant still owns gear, power, wind and the clock.

    At liftoff the solver keeps its settled state. A rigid horizontal transform carries
    positions, velocities, headings and wind between solver axes and the site axes.
    """

    def __init__(self, stand, metres_per_degree):
        self.stand = stand
        self.scales = metres_per_degree
        self.offset = (0., 0.)
        self.motion = None
        self.angle = self.sine = 0.
        self.cosine = 1.

    def drive(self, line, heading, limit, *, dock_radius_m=2.):
        if len(line) < 2:
            raise ValueError("게이트와 FATO 사이의 유도로를 확인하세요.")
        self.line = line
        self.stand = (*line[0], heading)
        self.limit = limit
        self.dock_radius_m = dock_radius_m
        self.speed = self.travel = 0.
        self.blocked = self.turning = False
        self.yaw_rate = 0.
        self.motion = "drive"

    def _nearest(self, n, e):
        # Distance to the connected taxiway, including the round ends of each leg.
        best = float("inf")
        for i, ((a, b), (x, y)) in enumerate(zip(self.line, self.line[1:])):
            u, v = x-a, y-b
            t = max(0., min(1., ((n-a)*u+(e-b)*v) / max(1e-9, u*u+v*v)))
            gap = hypot(n-a-u*t, e-b-v*t)
            if gap <= best:
                best, index = gap, i+1
        return best, index

    def guidance(self):
        n, e, yaw = self.stand
        _, index = self._nearest(n, e)
        if index < len(self.line)-1 and hypot(self.line[index][0]-n, self.line[index][1]-e) < 1.5:
            index += 1
        x, y = self.line[index]
        distance = hypot(self.line[-1][0]-n, self.line[-1][1]-e)
        return dict(north_m=x, east_m=y, bearing_deg=degrees(atan2(y-e,x-n)) % 360,
                    next_m=hypot(x-n,y-e), remaining_m=distance, speed_mps=self.speed,
                    blocked=self.blocked, dock_radius_m=self.dock_radius_m,
                    can_dock=distance <= self.dock_radius_m and self.speed == 0. and not self.turning)

    def advance(self, dt, drive, steer):
        # One frame can cover several pilot ticks at high playback speed.
        # Releasing both sticks brakes. A carrier can turn on the spot.
        n, e, yaw = self.stand
        self.turning = abs(steer) > .001
        self.yaw_rate = max(-1., min(1., steer))*ground_motion.YAW_RATE_DPS
        count = max(1, ceil(dt/.04))
        h = dt/count
        for _ in range(count):
            target = max(-1., min(1., drive))*self.limit
            rate = 1.8 if self.speed*(target-self.speed) < 0 else .95
            speed = self.speed + max(-rate*h, min(rate*h, target-self.speed))
            turn = self.yaw_rate*h
            direction = radians(yaw + turn*.5)
            yaw = (yaw + turn) % 360
            step = (self.speed+speed)*.5*h
            x, y = n+step*cos(direction), e+step*sin(direction)
            self.blocked = self._nearest(x, y)[0] > 3.
            if self.blocked:
                self.speed = 0.
            else:
                n, e, self.speed = x, y, speed
                self.travel += step
        self.stand = n, e, yaw

    def park(self):
        if self.motion != "drive" or not self.guidance()["can_dock"]:
            raise ValueError("목표 구역 안에서 이동과 회전을 멈추세요.")
        self.motion = None
        self.speed = self.yaw_rate = 0.

    def to_native(self, north, east, *rest):
        return (north*self.cosine + east*self.sine, east*self.cosine - north*self.sine, *rest)

    def to_site(self, north, east, *rest):
        return (north*self.cosine - east*self.sine, east*self.cosine + north*self.sine, *rest)

    def release(self, native):
        north, east, heading = self.stand
        self.angle = ground_motion.turn_delta(native["heading_deg"], heading)
        self.cosine, self.sine = cos(radians(self.angle)), sin(radians(self.angle))
        x, y = self.to_site(native["north_m"], native["east_m"])
        self.offset = north - x, east - y
        self.stand = None

    def pose(self, state):
        """Common kinematics for full telemetry and the lighter practice report."""
        if self.stand is not None:
            north, east, yaw = self.stand
            speed = self.speed if self.motion else 0.
            vn, ve = speed*cos(radians(yaw)), speed*sin(radians(yaw))
        else:
            n, e = state["north_m"], state["east_m"]
            x, y = self.to_site(n, e)
            north, east = x + self.offset[0], y + self.offset[1]
            yaw = (state["heading_deg"] + self.angle) % 360
            vn, ve = self.to_site(state["north_mps"], state["east_mps"])
        return north, east, yaw, vn, ve

    def locate(self, state):
        """Project a fresh observation, including its GPS, into the site coordinates."""
        n, e = state["north_m"], state["east_m"]
        sensors, vdt = state["sensors"], state["vdt"]
        gps, compass = sensors["gps"], sensors["magnetometer"]
        control, wind = vdt["control"], vdt["wind"]
        north, east, yaw, vn, ve = self.pose(state)
        if self.stand is not None:
            gps["velocity_ned_mps"] = [vn, ve, gps["velocity_ned_mps"][2]]
            control["heading_ref_deg"] = yaw
            rate = self.yaw_rate if self.motion else 0.
            vdt["rates_deg_s"][2] = rate
            sensors["imu"]["angular_velocity_radps"][2] = radians(rate)
        else:
            gps["velocity_ned_mps"] = list(self.to_site(*gps["velocity_ned_mps"]))
            control["heading_ref_deg"] = (control["heading_ref_deg"] + self.angle) % 360
        if self.angle:
            wind["ned_mps"] = self.to_site(*wind["ned_mps"])
            if wind["speed_mps"]:
                wind["from_deg"] = (wind["from_deg"] + self.angle) % 360
        compass["heading_deg"] = yaw
        state.update(north_m=north, east_m=east, north_mps=vn, east_mps=ve, heading_deg=yaw)
        gps["latitude_deg"] += (north - n) / self.scales[0]
        gps["longitude_deg"] += (east - e) / self.scales[1]
        return state
