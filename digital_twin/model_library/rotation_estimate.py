"""Fast pre-dispatch estimates from native phases, never a flight clearance.

See ADR 20261217_resource_timetable for calibration and held-out errors.
No access to past flights, terrain, live aircraft or files during search.
"""
import math
from functools import lru_cache

from . import flight_plan, flight_schedule, planning_energy
from .uam_energy import energy_profile

CALIBRATION_ID = 'native_terminal_20261217'

# (deck centre to 0.0001 deg, takeoff and landing heights in m) ->
# (vertical s, terminal intercept s) for departure and arrival. These are
# medians, not per-route or per-flight lookups. Changed sites use the pooled fit.
_TERMINALS = {
    (37.5248, 126.9204, 30.0, 30.0): ((116, 165), (254, 411)),
    (37.5122, 127.0718, 30.0, 30.0): ((38, 92), (65, 126)),
    (37.5619, 126.8908, 70.0, 70.0): ((47, 115), (77, 123)),
    (37.53, 126.96, 30.0, 30.0): ((70, 105), (127, 220)),
    (37.5194, 126.8808, 30.0, 30.0): ((83, 130), (160, 227)),
    (37.6281, 127.0269, 30.0, 30.0): ((91, 144), (155, 316)),
    (37.4836, 126.94, 30.0, 30.0): ((82, 120), (119, 207)),
    (37.4753, 126.9834, 30.0, 30.0): ((87, 153), (152, 235)),
    (37.5396, 127.0422, 30.0, 30.0): ((108, 149), (177, 237)),
    (37.6192, 126.9037, 30.0, 30.0): ((108, 138), (146, 232)),
    (37.5474, 127.1193, 30.0, 30.0): ((36, 74), (57, 144)),
    (37.5583, 126.9701, 50.0, 50.0): ((85, 139), (147, 227)),
    (37.4898, 127.0225, 70.0, 70.0): ((81, 144), (133, 247)),
    (37.4901, 126.8735, 30.0, 30.0): ((62, 110), (102, 180)),
    (37.5643, 126.7909, 30.0, 30.0): ((38, 98), (59, 131)),
    (37.6006, 127.0807, 30.0, 30.0): ((50, 76), (80, 130)),
    (37.4969, 127.0997, 30.0, 30.0): ((52, 108), (91, 161)),
    (37.4789, 126.4654, 30.0, 30.0): (None, (49, 111)),
    (35.539, 129.3564, 80.0, 80.0): ((52, 104), (79, 127)),
    (35.5556, 129.1316, 80.0, 80.0): ((52, 121), (93, 138)),
    (35.6066, 129.0793, 80.0, 80.0): ((60, 119), (87, 153)),
    (35.563, 129.3095, 50.0, 50.0): ((64, 120), (112, 220)),
    (35.5708, 129.3626, 80.0, 80.0): ((52, 111), (93, 135)),
    (35.5034, 129.4305, 100.0, 100.0): ((77, 105), (129, 255)),
    (35.4945, 129.302, 30.0, 30.0): ((40, 101), (67, 130)),
    (35.5299, 129.3076, 80.0, 80.0): ((89, 148), (154, 220)),
    (35.6365, 129.4323, 30.0, 30.0): ((102, 135), (104, 291)),
    (35.4183, 129.2842, 30.0, 30.0): ((79, 122), (133, 251)),
}

# Per pack: cruise intercept, s/km, s per effective intermediate link,
# s/quarter-turn, positive residual allowance. Cabin sizes can change.
_CRUISE = {
    110: (15, 19, 12, 42, 22),
    150: (38, 12, 27, 32, 40),
    200: (18, 16, 0, 50, 22),
}

# Effective SOC points/s, cruise relief per km, ground and residual margin.
_DRAW = {110: (.085, .38, .8), 150: (.083, .325, 3.3), 200: (.086, .51, 2.8)}


def _terminal(layout, inbound):
    frame = layout.get('frame', {})
    key = (round(frame.get('latitude', 0), 4), round(frame.get('longitude', 0), 4),
           layout.get('takeoff_height_m'), layout.get('landing_height_m'))
    local = _TERMINALS.get(key, (None, None))[inbound]
    return local or ((120, 215) if inbound else (80, 125))


def geometry(path, points):
    """Lengths in km, effective links and total absolute heading change."""
    if len(path) < 3 or any(key not in points for key in path):
        return None
    places = [points[key] for key in path]
    distances, bearings = [], []
    for a, b in zip(places, places[1:]):
        distances.append(flight_plan.haversine_m(a, b) / 1000)
        east = (b[1] - a[1]) * math.cos(math.radians(a[0]))
        bearings.append(math.atan2(east, b[0] - a[0]))
    turns = sum(abs(math.remainder(b - a, math.tau)) for a, b in zip(bearings, bearings[1:]))
    middle = distances[1:-1]
    return distances[0], distances[-1], sum(middle), sum(min(1., d) for d in middle), turns / (math.pi/2)


@lru_cache(maxsize=16)
def _pack(seats):
    profile = energy_profile(seats)
    return profile['capacity_kwh'], profile['low_pct'], profile['charge_target_pct']


@lru_cache(maxsize=64)
def load_factor(seats, passengers):
    """Match the passenger mass exponent of the scenario's representative draw.

    Only the airborne component is load sensitive. Retain full ground cost
    and a tenth of the airborne demand for load-independent work.
    """
    # A custom TrafficSim cabin still flies the closest real airframe.
    # Do not normalize a 30-passenger manifest to a six-seat calibration.
    cabin = flight_schedule.seat_class(seats)['seats']
    if passengers == cabin:
        return 1.
    p = energy_profile(seats)
    scale = p['capacity_kwh'] / p['reference_capacity_kwh']
    empty = (p['reference_mass_kg'] - p['reference_passengers'] * p['passenger_mass_kg']) * scale
    full = empty + cabin * p['passenger_mass_kg']
    loaded = max(.7 * p['reference_mass_kg'] * scale, empty + passengers * p['passenger_mass_kg'])
    factor = (loaded / full) ** 1.5
    return .1 + .9 * factor if factor < 1. else factor


# P95 (observed minus predicted consumption) on the low-hold calibration
# subset, rounded to SOC points per pack (see timetable ADR).
_CHARGE_BUFFER = {110: 3., 150: 6., 200: 5.}


def _charge_threshold(capacity, nominal, target):
    # Use available charging headroom, never clip the hard reserve.
    # A mandatory 98% remains 98% even when charging ends at 95%.
    return max(nominal, min(target, nominal + _CHARGE_BUFFER.get(capacity, 0.)))


@lru_cache(maxsize=16)
def _mixed_load(seats, hold_s=60):
    """Full-cabin hover draw vs the reference load in simulation.uam_energy."""
    p = energy_profile(seats)
    scale = p['capacity_kwh'] / p['reference_capacity_kwh']
    relative_mass = 1 + p['passenger_mass_kg'] * (
        seats / scale - p['reference_passengers']) / p['reference_mass_kg']
    full = max(.7, relative_mass) ** 1.5
    # Hold a hover allowance in addition to the landing reserve. Do not
    # discount it to make a flight fit the charger's target or a full pack.
    hover = full * p['power_kw']['hold'] / p['reference_capacity_kwh'] * 100 * hold_s / 3600
    return full, max(hover, _CHARGE_BUFFER.get(p['capacity_kwh'], 0.))


def loaded_cost(leg, seats, passengers):
    capacity, reserve, target = _pack(seats)
    factor = load_factor(seats, passengers)
    ground = leg.get('fixed_kwh', leg['energy_kwh'])
    kwh = ground + (leg['energy_kwh'] - ground) * factor
    needed = reserve + 100 * kwh / capacity
    guard = leg.get('contingency_pct', 0.)
    buffered = _charge_threshold(capacity, needed, target) if 'fixed_kwh' in leg else needed
    needed = max(needed + guard, buffered)
    return needed, kwh


def estimate(leg, shape, origin, destination, seats, flight_model=None):
    """Respect longer authored times; never add the old native allowance twice."""
    capacity, reserve, target = _pack(seats)
    # The surveyed plan covers a 90 s terminal wait (one extra 30 s
    # sequencing interval beyond the historical minute). Reserve it once.
    full, contingency = _mixed_load(seats, 90 if leg.get('surveyed') else 60) if flight_model else (1., 0.)
    if shape is None or capacity not in _CRUISE:
        kwh = planning_energy.estimate_kwh(seats, leg['airborne_reference_s'])
        return dict(leg, energy_kwh=kwh, contingency_pct=contingency,
                    required_pct=reserve + 100*kwh/capacity + contingency)
    outbound, inbound, middle, links, turns = shape
    up, departure = _terminal(origin, False)
    down, arrival = _terminal(destination, True)
    takeoff = max(up, leg['takeoff_s'])
    landing = max(down, leg['landing_s'])
    climb = max(leg['climb_s'], departure + 26*outbound - up)
    descent = max(leg['descent_s'], arrival + 100*inbound - down)
    # Several six-seat research bodies actually fly the same native quad
    # controller as the AirTaxi. Use its timing and normalized draw, not
    # the AMVLab controller's. The pack and charger still belong to the cabin.
    quad = flight_model == 'quad_tilt1600'
    # The two uncalibrated winged packages use the winged reference
    # envelope for both cabin sizes, not KP-2A's slower link transitions.
    reference = {'quad_tilt1600': 110, 'front_tilt1600': 200, 'joby_tilt6': 200}.get(flight_model, capacity)
    base, per_km, per_link, per_turn, margin = _CRUISE[reference]
    cruise = base + per_km*middle + per_link*links + per_turn*turns if middle else 0.
    authored = leg['takeoff_s'] + leg['air_s'] + leg['landing_s']
    total = math.ceil(max(authored, takeoff + climb + max(cruise, leg.get('cruise_s', 0.))
                          + descent + landing + margin))
    rate, relief, ground = _DRAW[reference]
    pct = ground + max(.06*total, rate*total - relief*(outbound + middle + inbound)) * (full if quad else 1.)
    return dict(leg, takeoff_s=takeoff, landing_s=landing, climb_s=climb, descent_s=descent,
                air_s=total-takeoff-landing, energy_kwh=capacity*pct/100, fixed_kwh=capacity*ground/100,
                contingency_pct=contingency,
                required_pct=max(reserve + pct + contingency, _charge_threshold(capacity, reserve + pct, target)))
