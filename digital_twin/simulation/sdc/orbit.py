"""Orbit geometry for the SDC twin's stand-in satellite model and for orbit design.

Design level only: circular orbits, two-body motion with the J2 drift of the node, a
low-precision Sun and a spherical Earth for visibility. It lays out a constellation and
counts contacts; it is not an orbit determination tool, and nothing here is fitted to a
tracked object (the live satellite view keeps using SGP4 on published elements).
"""
import math
from dataclasses import dataclass

MU_M3_S2 = 3.986004418e14
EARTH_RADIUS_M = 6378137.0
J2 = 1.08262668e-3
EARTH_RATE_RAD_S = 7.2921150e-5
LIGHT_M_S = 299792458.0
# Rays that graze the atmosphere are not links: a line of sight must clear this height.
GRAZING_HEIGHT_M = 80e3


@dataclass(frozen=True)
class Orbit:
    """A circular orbit and where on it the satellite is at the epoch."""
    altitude_m: float
    inclination_rad: float
    raan_rad: float
    phase_rad: float  # argument of latitude at the epoch

    @property
    def radius_m(self):
        return EARTH_RADIUS_M + self.altitude_m

    @property
    def mean_motion_rad_s(self):
        return math.sqrt(MU_M3_S2 / self.radius_m ** 3)

    @property
    def period_s(self):
        return 2 * math.pi / self.mean_motion_rad_s

    @property
    def node_rate_rad_s(self):
        """Secular drift of the ascending node from the Earth's oblateness."""
        return -1.5 * J2 * (EARTH_RADIUS_M / self.radius_m) ** 2 * self.mean_motion_rad_s * math.cos(self.inclination_rad)


def satellite_id(index):
    return f'SAT-{index + 1:02d}'


def walker(altitude_km, inclination_deg, planes, per_plane, phasing=1, raan_spread_deg=360.0, raan_offset_deg=0.0):
    """A Walker constellation as (id, plane, slot, Orbit), numbered plane by plane.

    `phasing` is Walker's F: satellites in the next plane are advanced by F/(planes*per_plane)
    of a revolution. A spread of 360 degrees is the delta pattern, 180 the star pattern.
    `raan_offset_deg` is where the first plane's ascending node lies.
    """
    total, members = planes * per_plane, []
    for plane in range(planes):
        raan = math.radians(raan_offset_deg) + math.radians(raan_spread_deg) * plane / planes
        for slot in range(per_plane):
            phase = 2 * math.pi * (slot / per_plane + phasing * plane / total)
            members.append((satellite_id(plane * per_plane + slot), plane, slot,
                            Orbit(altitude_km * 1000.0, math.radians(inclination_deg), raan % (2 * math.pi), phase % (2 * math.pi))))
    return members


def explicit(orbits):
    """Satellites placed one by one as a configuration lists them, as (id, plane, slot, Orbit).

    A configuration counts its planes from 1, as they are shown; here they count from 0, as
    walker() numbers them. The slot is the satellite's place among those of its plane, in
    the order listed, which is what the inter-satellite link rule goes by.
    """
    members, taken = [], {}
    for item in orbits:
        plane = int(item['plane']) - 1
        slot = taken.get(plane, 0)
        taken[plane] = slot + 1
        members.append((item['id'], plane, slot,
                        Orbit(item['altitude_km'] * 1000.0, math.radians(item['inclination_deg']),
                              math.radians(item['raan_deg']) % (2 * math.pi), math.radians(item['phase_deg']) % (2 * math.pi))))
    return members


def members_of(shell):
    """The satellites a configuration's constellation describes: a Walker pattern, or orbits
    given one by one (a close cluster, which no Walker pattern can draw)."""
    if shell.get('layout') == 'orbits':
        return explicit(shell['orbits'])
    return walker(shell['altitude_km'], shell['inclination_deg'], shell['planes'], shell['per_plane'],
                  shell['phasing'], shell['raan_spread_deg'], shell['raan_offset_deg'])


def greenwich_angle(unix_s):
    """Earth rotation angle (GMST, mean) in radians; visualization grade."""
    days = unix_s / 86400.0 + 2440587.5 - 2451545.0
    return math.radians((280.46061837 + 360.98564736629 * days) % 360.0)


def sun_direction_eci(unix_s):
    """Unit vector to the Sun in the inertial frame, good to about a hundredth of a radian."""
    days = unix_s / 86400.0 + 2440587.5 - 2451545.0
    anomaly = math.radians((357.528 + 0.9856003 * days) % 360.0)
    longitude = math.radians((280.460 + 0.9856474 * days) % 360.0) + math.radians(1.915) * math.sin(anomaly) \
        + math.radians(0.020) * math.sin(2 * anomaly)
    tilt = math.radians(23.439 - 0.0000004 * days)
    return (math.cos(longitude), math.cos(tilt) * math.sin(longitude), math.sin(tilt) * math.sin(longitude))


def inertial_state(orbit, seconds):
    """Position (m) and velocity (m/s) in the inertial frame `seconds` after the epoch."""
    node = orbit.raan_rad + orbit.node_rate_rad_s * seconds
    along = orbit.phase_rad + orbit.mean_motion_rad_s * seconds
    cn, sn, cu, su = math.cos(node), math.sin(node), math.cos(along), math.sin(along)
    ci, si, a = math.cos(orbit.inclination_rad), math.sin(orbit.inclination_rad), orbit.radius_m
    speed = a * orbit.mean_motion_rad_s
    return ((a * (cn * cu - sn * su * ci), a * (sn * cu + cn * su * ci), a * su * si),
            (speed * (-cn * su - sn * cu * ci), speed * (-sn * su + cn * cu * ci), speed * cu * si))


def ring_points(orbit, epoch_unix_s, seconds, count=73):
    """The whole orbit as it lies at one moment, in the Earth-fixed frame of that moment:
    the ring a drawing shows the satellite on. The last point closes the ring."""
    angle = greenwich_angle(epoch_unix_s + seconds)
    node = orbit.raan_rad + orbit.node_rate_rad_s * seconds
    points = []
    for index in range(count):
        at = Orbit(orbit.altitude_m, orbit.inclination_rad, node, 2 * math.pi * index / (count - 1))
        position, _velocity = inertial_state(at, 0.0)
        points.append([round(value, 1) for value in rotate_to_earth(position, angle)])
    return points


def rotate_to_earth(vector, angle):
    """An inertial vector seen in the Earth-fixed frame turned by `angle`."""
    c, s = math.cos(angle), math.sin(angle)
    return (vector[0] * c + vector[1] * s, -vector[0] * s + vector[1] * c, vector[2])


def earth_fixed_state(orbit, epoch_unix_s, seconds):
    """Earth-fixed position and velocity, and the inertial position for sunlight."""
    position, velocity = inertial_state(orbit, seconds)
    angle = greenwich_angle(epoch_unix_s + seconds)
    fixed, moving = rotate_to_earth(position, angle), rotate_to_earth(velocity, angle)
    # The frame itself turns: subtract omega x r.
    return fixed, (moving[0] + EARTH_RATE_RAD_S * fixed[1], moving[1] - EARTH_RATE_RAD_S * fixed[0], moving[2]), position


def geodetic(position):
    """Latitude and longitude in degrees and height in metres over a spherical Earth."""
    radius = math.sqrt(sum(value * value for value in position))
    return (math.degrees(math.asin(max(-1.0, min(1.0, position[2] / radius)))),
            math.degrees(math.atan2(position[1], position[0])), radius - EARTH_RADIUS_M)


def surface_point(latitude_deg, longitude_deg, height_m=0.0):
    latitude, longitude, radius = math.radians(latitude_deg), math.radians(longitude_deg), EARTH_RADIUS_M + height_m
    return (radius * math.cos(latitude) * math.cos(longitude), radius * math.cos(latitude) * math.sin(longitude),
            radius * math.sin(latitude))


def distance_m(a, b):
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def elevation_deg(ground, satellite):
    """Angle of the satellite above the local horizon of a point on the ground."""
    to = (satellite[0] - ground[0], satellite[1] - ground[1], satellite[2] - ground[2])
    reach = math.sqrt(sum(value * value for value in to))
    height = math.sqrt(sum(value * value for value in ground))
    if reach == 0 or height == 0:
        return 90.0
    return math.degrees(math.asin(max(-1.0, min(1.0, sum(u * v for u, v in zip(to, ground)) / (reach * height)))))


def line_of_sight(a, b, clearance_m=GRAZING_HEIGHT_M):
    """Whether the straight line between two points stays clear of the Earth and its air."""
    along = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
    length2 = sum(value * value for value in along)
    if length2 == 0:
        return True
    at = max(0.0, min(1.0, -sum(u * v for u, v in zip(a, along)) / length2))
    nearest = (a[0] + along[0] * at, a[1] + along[1] * at, a[2] + along[2] * at)
    return math.sqrt(sum(value * value for value in nearest)) >= EARTH_RADIUS_M + clearance_m


def sunlit(position_eci, sun):
    """Outside the Earth's shadow, taken as a cylinder behind the Earth."""
    toward = sum(u * v for u, v in zip(position_eci, sun))
    if toward >= 0:
        return True
    across2 = sum(value * value for value in position_eci) - toward * toward
    return across2 > EARTH_RADIUS_M ** 2


def sun_elevation_deg(latitude_deg, longitude_deg, unix_s):
    """How high the Sun stands over a place on the ground."""
    ground = surface_point(latitude_deg, longitude_deg)
    sun = rotate_to_earth(sun_direction_eci(unix_s), greenwich_angle(unix_s))
    return math.degrees(math.asin(max(-1.0, min(1.0, sum(u * v for u, v in zip(ground, sun)) / EARTH_RADIUS_M))))


def ground_distance_m(latitude_a, longitude_a, latitude_b, longitude_b):
    """Great-circle distance between two places."""
    a, b = math.radians(latitude_a), math.radians(latitude_b)
    half = math.sin((b - a) / 2) ** 2 + math.cos(a) * math.cos(b) * math.sin(math.radians(longitude_b - longitude_a) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(half)))
