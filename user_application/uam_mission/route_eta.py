"""Cheap, nominal route timing for PSU sequencing, never a flight controller.

No runtime is created here. Distances, concurrent climb, speed changes, turns
and actuator transition time estimate an unimpeded flight. Live calls replace
the unflown first leg with the observed pose and velocity. Traffic clearance
and feasibility still belong to the existing PSU and actual native flight.
"""
import math
from functools import lru_cache
from itertools import chain, islice

from digital_twin.model_library import vehicle_flight_models

GROUND = ('gate_out', 'gate_in', 'charge', 'parked')


def travel_time(distance, initial_speed, target_speed, acceleration):
    """Constant-acceleration timing, then travel at the requested leg speed."""
    if distance <= 0:
        return 0., initial_speed
    target_speed = max(.1, target_speed)
    initial_speed = max(0., initial_speed)
    if initial_speed == target_speed:
        return distance / target_speed, target_speed
    sign = 1 if target_speed >= initial_speed else -1
    ramp_distance = abs(target_speed**2-initial_speed**2)/(2*acceleration)
    if distance < ramp_distance:
        final = math.sqrt(max(0., initial_speed**2+sign*2*acceleration*distance))
        return abs(final-initial_speed)/acceleration, final
    return (abs(target_speed-initial_speed)/acceleration +
            (distance-ramp_distance)/target_speed), target_speed


def _leg_geometry(a, b):
    north = (b[0]-a[0])*111320.
    east = (b[1]-a[1])*111320.*math.cos(math.radians((a[0]+b[0])*.5))
    distance = math.hypot(north, east)
    bearing = math.degrees(math.atan2(east, north)) if distance > .1 else None
    return distance, b[2]-a[2], bearing


@lru_cache(maxsize=512)
def _planned_legs(points):
    """Immutable waypoint values keep edited routes and mutable point lists distinct."""
    return tuple(_leg_geometry(a, b) for a, b in zip(points, points[1:]))


@lru_cache(maxsize=128)
def _level_taxi_times(points, speed, lateral):
    """Individual time increments once rolling at the planned speed and bearing."""
    legs = _planned_legs(points)
    if any(height != 0. or bearing is None for _, height, bearing in legs):
        return None
    starts, times = [], []
    previous = None
    for distance, _, bearing in legs:
        starts.append(len(times))
        if previous is not None:
            angle = abs((bearing-previous+180.) % 360.-180.)
            if angle > 5.:
                times.append(math.radians(angle)*max(1., speed)/lateral)
        times.append(distance / speed)
        previous = bearing
    return tuple(starts), tuple(times)


def _leg_times(leg, speed, bearing, target, acceleration, turn_limit, lateral, rate):
    """Return separate increments so cached and live paths sum in the same order."""
    distance, height, heading = leg
    turn = 0.
    if heading is not None:
        angle = abs((heading-bearing+180.) % 360.-180.)
        if angle > 5.:
            turn_speed = min(max(speed, target), turn_limit)
            turn = math.radians(angle)*max(1., turn_speed)/lateral
            speed = min(speed, turn_speed)
        bearing = heading
        horizontal, speed = travel_time(distance, speed, target, acceleration)
    else:
        horizontal = speed = 0.
    return turn, horizontal, abs(height)/max(.1, rate), speed, bearing


# A flight's first leg depends on its live pose. Only the immutable geometry and
# numerical inputs of later legs can be shared by simultaneous estimates.
# 4,096 entries overflowed on a busy operating day (2026-12-14, 1,836 flights with
# 40 to 49 airborne): every aircraft waiting at a stand re-times its whole taxi
# path, and 20 times as many legs were re-timed. 65,536 small tuples are a few
# tens of MB (runs/20261214-seat-classes/measure).
_planned_leg_times = lru_cache(maxsize=65536)(_leg_times)


def remaining_seconds(route, policy, *, first_index=0, segment_index=0,
                      position=None, velocity=None, heading=0., tilt_deg=None,
                      end_index=None):
    """Seconds to an exclusive phase boundary, from plan or observed state.

    Aircraft estimation coefficients are package data, not control limits.
    Requested cruise speed is used directly, including values above the
    package's historical test speed. This is an ETA, not a trim/flight test.
    """
    performance = vehicle_flight_models.eta_performance(getattr(route, 'flight_model', None))
    acceleration = min(performance['acceleration_mps2'],
                       max(.1, float(policy.get('approach_brake_mps2', .7))))
    lateral = performance['turn_acceleration_mps2']
    turn_limit = performance['turn_speed_mps']
    speed = math.hypot(*velocity[:2]) if velocity is not None else 0.
    bearing = (math.degrees(math.atan2(velocity[1], velocity[0]))
               if velocity is not None and speed > 1. else heading or 0.)
    total = 0.
    wing_seen = False
    transition_added = False
    rates = {'landing_rate_mps': policy.get('landing_rate_mps', 1.2),
             'descent_rate_mps': policy.get('descent_rate_mps', 2.54),
             'climb_rate_mps': policy.get('climb_rate_mps', 8.)}
    end_index = len(route.phases) if end_index is None else end_index
    for index in range(first_index, end_index):
        phase = route.phases[index]
        # Entry estimates exclude taxi; a live touchdown estimate includes taxi-out.
        if phase.stage in GROUND and not (position is not None and phase.stage == 'gate_out'):
            continue
        points = tuple(map(tuple, phase.points))
        planned = legs = _planned_legs(points)
        first_leg = 0
        if points and position is not None and (index == first_index or phase.stage == 'gate_out'):
            start = slice(min(segment_index + 1, len(points) - 1), None).indices(len(points))[0]
            first_leg = start - 1
            legs = chain((_leg_geometry(position, points[start]),), legs[start:])
        requested = max(.1, float(phase.speed_mps))
        target = (min(requested, float(policy.get('approach_horizontal_speed_mps', 10.)))
                  if phase.stage == 'descent' else requested)
        # A turn below the model's turn speed preserves an already-settled taxi speed.
        # Bound the cache to ordinary densified paths; short or very long paths use the same calculation below.
        taxi = (_level_taxi_times(points, target, lateral) if phase.stage == 'gate_out'
                and 12 <= len(planned) <= 2048 and target <= performance['turn_speed_mps'] else None)
        for leg_index, leg in enumerate(legs):
            if taxi and leg_index and speed == target:
                planned_index = first_leg + leg_index
                if planned_index > 0 and bearing == planned[planned_index-1][2]:
                    starts, times = taxi
                    for increment in islice(times, starts[planned_index], None):
                        total += increment
                    bearing = planned[-1][2]
                    break
            distance, height, _ = leg
            rate_key = ('landing_rate_mps' if phase.stage == 'landing' else
                        'descent_rate_mps' if height < 0 else 'climb_rate_mps')
            rate = float(rates[rate_key])
            if distance < .1:
                rate = min(rate, requested)
            first = index == first_index and leg_index == 0
            timing = _leg_times if first else _planned_leg_times
            turn, horizontal_s, vertical_s, speed, bearing = timing(
                leg, speed, bearing, target, acceleration, turn_limit, lateral, rate)
            if turn:
                total += turn
            if first and velocity is not None and abs(height) > .1:
                initial_climb = -velocity[2] if height > 0 else velocity[2]
                vertical_s, _ = travel_time(abs(height), max(0., initial_climb), rate, acceleration)
                if initial_climb < 0:
                    vertical_s += abs(initial_climb)/acceleration
            total += max(horizontal_s, vertical_s)
            if phase.stage in ('climb', 'cruise') and target > turn_limit:
                wing_seen = True
                if not transition_added:
                    fraction = 1. if tilt_deg is None else max(0., min(1., 1.-tilt_deg/90.))
                    total += performance['transition_s']*fraction
                    transition_added = True
    # The entry fix follows reverse transition. Charge its remaining nominal
    # duration once, including when starting an observation already in cruise.
    if wing_seen:
        total += max(performance['transition_s'], float(policy.get('reverse_transition_s', 20.)))
    return max(0., float(total))
