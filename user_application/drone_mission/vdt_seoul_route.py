"""Point-to-point civil VDT procedure from Gwangnaru to the simulated Jamsil pad."""

from math import asin, atan2, cos, degrees, expm1, hypot, radians, remainder, sin

from digital_twin.simulation.control.simple_flight.vdt_transition import smooth_progress

from .flight import clamp
from .vdt_turn_course import turn_leg


def pad_error(flight, state):
    pad = flight.scenario["waypoints"][-1]
    return pad["north_m"] - state["north_m"], pad["east_m"] - state["east_m"]


def flare_velocity(north, east, wind, height, trim):
    """Ease in an upwind velocity to oppose rollout drift on unbraked wheels."""
    wn, we, _ = wind
    start = trim["start_height_m"]
    blend = clamp((start - height) / (start - trim["full_height_m"]), 0., 1.)
    offset = trim["upwind_mps"] * blend / max(.1, hypot(wn, we))
    return north - offset * wn, east - offset * we


def flare_yaw_rate(yaw, speed, bearing, reference, trim):
    """Keep the mean heading in a lull. Ease toward a strong cross-gust on final."""
    assist = trim.get("yaw_assist")
    if not assist:
        return yaw
    error = remainder(bearing - reference, 360.)
    start, full = assist["wind_mps"]
    near, far = assist["error_deg"]
    blend = (smooth_progress((speed - start) / (full - start))
             * smooth_progress((abs(error) - near) / (far - near)))
    limit = assist["limit_deg_s"]
    return yaw + blend * (clamp(assist["gain_per_s"] * error, -limit, limit) - yaw)


def _turn(state, heading, rate, *, gain_per_s=.55):
    reference = state["vdt"]["control"]["heading_ref_deg"]
    return clamp(gain_per_s * remainder(heading - reference, 360), -rate, rate)


def _route_turn(flight, state, heading, speed, feedforward):
    now = state["time_s"]
    last_t, rate = flight.route_turn
    elapsed = min(.2, max(0., now - last_t))
    # The turn course's bank allowance as a lateral acceleration (a plant's profile may set its own: the new VDT
    # delivery's KP-2A holds its approach speed exactly and needs more to follow the last bend in a following wind).
    accel = flight.runtime.model.profile.get("route_turn_accel_mps2", 3.2)
    limit = degrees(accel / max(10., state["airspeed_mps"])) if flight.turn_course else degrees(1.4 / max(10., speed))
    error = remainder(heading - state["vdt"]["control"]["heading_ref_deg"], 360)
    target = clamp(.22 * error + feedforward, -limit, limit)
    rate += -expm1(-elapsed / .9) * (target - rate)
    flight.route_turn = (now, rate)
    return rate


def runup_speed(profile):
    """Ground speed to build on the vertical rotors before accelerating on the wing."""
    return min(10., .38 * profile["speed_mps"])


def _hover_heading(flight, heading):
    """Keep the wing facing the air during hover and the beginning of the run-up."""
    profile = flight.runtime.model.profile
    limit = profile.get("hover_wind_off_nose_limit_deg")
    wn, we, _ = flight.runtime.base_wind
    wind = hypot(wn, we)
    if wind < profile["landing_alignment_wind_mps"]:
        return heading
    if limit is None:
        # Turning past the beam in hover would expose the tail to a gust
        # stronger than the run-up. A plant may specify a tighter envelope.
        if wind <= runup_speed(flight.profile):
            return heading
        limit = 90.
    into = degrees(atan2(-we, -wn))
    return into if abs(remainder(into - heading, 360)) > limit else heading


def _to_height(height, state, limit):
    return clamp(0.45 * (height - state["altitude_m"]), -limit, limit)


def _hover_velocity(north, east, limit):
    gain = min(0.45, limit / max(0.1, hypot(north, east)))
    return north * gain, east * gain


def _slew_velocity(flight, state, north, east, acceleration):
    now = state["time_s"]
    last_t, last_n, last_e = flight.route_velocity
    elapsed = min(.2, max(0., now - last_t))
    dn, de = north - last_n, east - last_e
    scale = min(1., acceleration * elapsed / max(.00001, hypot(dn, de)))
    result = (last_n + dn * scale, last_e + de * scale)
    flight.route_velocity = (now, *result)
    return result


def _course(flight, state):
    points, index = flight.scenario["waypoints"], flight.mission_index
    target = points[index]
    n0, e0 = (points[index-1]["north_m"], points[index-1]["east_m"]) if index else (0., 0.)
    dn, de = target["north_m"] - n0, target["east_m"] - e0
    length = hypot(dn, de)
    along = ((state["north_m"] - n0) * dn + (state["east_m"] - e0) * de) / length
    speed = flight.cruise_mps()
    lookahead = clamp(along + 6.0 * speed, 0., length) / length
    bearing = atan2(e0 + de * lookahead - state["east_m"], n0 + dn * lookahead - state["north_m"])
    # Crab into the prevailing wind. The cross-track feedback corrects the path
    # through short gusts without reversing the yaw demand on each gust front.
    wn, we, _ = flight.runtime.base_wind
    wind_across = -wn * sin(bearing) + we * cos(bearing)
    heading = degrees(bearing - asin(clamp(wind_across / speed, -.85, .85)))
    distance = hypot(target["north_m"] - state["north_m"], target["east_m"] - state["east_m"])
    return heading, distance


def _route_leg(flight, state, speed):
    if flight.turn_course:
        return turn_leg(flight.scenario["waypoints"], flight.mission_index, state,
                        flight.cruise_mps(), flight.runtime.base_wind)
    heading, distance = _course(flight, state)
    return heading, distance, distance <= max(32., 1.8 * speed), 0., 0.


def route_command(flight, s):
    """Use the same velocity, climb and yaw-rate inputs as the manual VDT controller."""
    stage, now = flight.test_phase, s["time_s"]
    points = flight.scenario["waypoints"]
    height = points[0]["altitude_m"]
    approach = flight.veering_approach
    departure = flight.transition.selected["forward"]
    # Once recovery begins, use the profile planned for this arrival, including
    # through pad approach if the pilot selects a different mode for the next run.
    arrival = flight.arrival_transition if stage in ("recover", "pad_approach", "arrival_hover", "land") else (
        flight.transition.selected["reverse"]
    )
    recovery_height = approach["conversion_height_m"] if approach else height
    path_slope = flight.transition.tuning["path_slope"]
    path_height = flight.transition.tuning["path_height_m"]
    if arrival == "path" and not approach:
        recovery_height = max(flight.profile["takeoff_height_m"], height - path_height)
    if stage == "recover" and flight.arrival_height is not None:
        recovery_height = flight.arrival_height
    speed = hypot(s["north_mps"], s["east_mps"])
    stop = (0., 0., 0., 0.)
    if stage == "depart_wait":
        quiet = s["grounded"] and speed < .35 and max(abs(rate) for rate in s["vdt"]["rates_deg_s"]) < 1.
        if flight._steady(quiet, now, 6.):
            flight._stage("climb", now)
        return stop
    if stage in ("climb", "depart_hover"):
        if departure in ("climb", "path"):
            height -= flight.transition.tuning[f"{departure}_height_m"]
        north, east = _hover_velocity(-s["north_m"], -s["east_m"], 2.)
        heading = _hover_heading(flight, _course(flight, s)[0])
        at_height = abs(s["altitude_m"] - height) < .55 and abs(s["climb_mps"]) < .3
        if stage == "climb" and at_height:
            flight.phase = "flying"
            flight._stage("depart_hover", now)
        if stage == "depart_hover" and flight._steady(
            at_height and speed < .5 and abs(remainder(heading - s["heading_deg"], 360)) < 3., now, 6.
        ):
            flight.route_velocity = (now, s["north_mps"], s["east_mps"])
            flight.route_turn = (now, 0.)
            flight._stage("conversion", now)
        turn_height = flight.runtime.model.profile.get("departure_turn_height_m", height)
        turn_rate = approach["departure_yaw_limit_deg_s"] if approach else 5.
        yaw = _turn(s, heading, turn_rate) if stage == "depart_hover" or s["altitude_m"] >= turn_height else 0.
        return north, east, _to_height(height, s, 2.1), yaw
    if stage in ("conversion", "route_cruise"):
        heading, distance, passed, feedforward, offset = _route_leg(flight, s, speed)
        if stage == "conversion" and not flight.cruise_requested:
            # Build forward speed on vertical rotors before handing over to the
            # wing. A step from a stationary hover demanded a sharp pitch transient.
            target_speed = runup_speed(flight.profile)
            angle = atan2(points[0]["east_m"] - s["east_m"], points[0]["north_m"] - s["north_m"])
            north, east = _slew_velocity(flight, s, target_speed * cos(angle), target_speed * sin(angle), .7)
            if departure == "auto" and _hover_heading(flight, heading) != heading:
                # Departed nose into the wind: keep the nose into the air met while the speed builds along the leg,
                # led to the leg's heading as it comes up, and tilt once aligned (as VehicleTwin's run-up does).
                wn, we, _ = flight.runtime.base_wind
                along = s["north_mps"] * cos(angle) + s["east_mps"] * sin(angle)
                air = degrees(atan2(along * sin(angle) - we, along * cos(angle) - wn))
                led = air + clamp(along / target_speed, 0., 1.) * remainder(heading - air, 360)
                if speed < .9 * target_speed or abs(remainder(led - s["heading_deg"], 360)) >= 3.:
                    return north, east, _to_height(height, s, 1.2), _turn(s, led, 5.)
            elif departure == "auto" and speed < .9 * target_speed:
                return north, east, _to_height(height, s, 1.2), _turn(s, heading, 2.)
            flight.runtime.set_cruise(True)
            flight.cruise_requested = True
        if flight.mission_index < len(points) - 1 and passed:
            flight.mission_index += 1
            flight._event("waypoint", index=flight.mission_index, distance_m=distance, time_s=now)
            heading, distance, _, feedforward, offset = _route_leg(flight, s, speed)
        if stage == "conversion" and s["flight_regime"] == "cruise" and s["airspeed_mps"] > .92 * flight.cruise_mps():
            flight._stage("route_cruise", now)
        if stage == "route_cruise" and flight.mission_index == len(points) - 1:
            tuning = flight.transition.tuning
            deceleration = min(tuning.get("route_max_deceleration_mps2", 2.),
                               flight.braking_mps2() * tuning.get("route_braking_scale", 1.))
            braking_distance = max(75., speed * speed / (2.0 * deceleration) + 2.0 * speed)
            if arrival == "staged":
                # Time in the intermediate hold still uses up approach distance.
                braking_distance += speed * tuning["staged_fraction"] * tuning["staged_dwell_s"]
            if arrival == "path":
                # Use the same approach height on both sides of the handover.
                height = min(height, recovery_height + path_slope * distance)
            elif approach:
                # Descend on the final straight with the wing carrying the load.
                height = min(height, recovery_height + approach["descent_slope"] * max(0., distance - braking_distance))
            if distance <= braking_distance:
                flight.arrival_transition = arrival
                flight.arrival_hover_height = None
                flight.arrival_height = None
                if arrival not in ("auto", "path"):
                    climb_height = flight.transition.tuning["climb_height_m"] if arrival == "climb" else 0.
                    flight.arrival_height = min(flight.ceiling_m, s["altitude_m"] + climb_height)
                if arrival == "path":
                    flight.transition.route_height = height
                flight._request_hover()
                flight._stage("recover", now)
                return stop
        bearing = radians(s["heading_deg"])
        return offset * cos(bearing), offset * sin(bearing), _to_height(height, s, 1.2), _route_turn(flight, s, heading, speed, feedforward)
    dn, de = pad_error(flight, s)
    distance = hypot(dn, de)
    wn, we, _ = flight.runtime.base_wind
    align = hypot(wn, we) >= flight.runtime.model.profile["landing_alignment_wind_mps"]
    if approach:
        wn, we, _ = s["vdt"]["wind"]["ned_mps"]
    arrival_heading = degrees(atan2(-we, -wn))
    if approach:
        heading_error = remainder(arrival_heading - s["vdt"]["control"]["heading_ref_deg"], 360)
        yaw = clamp(approach["heading_gain_per_s"] * heading_error, -approach["yaw_limit_deg_s"], approach["yaw_limit_deg_s"])
    else:
        yaw = _turn(s, arrival_heading, 6.) if align else 0.
    lined_up = not align or abs(remainder(arrival_heading - s["heading_deg"], 360)) < 12.
    if stage == "recover":
        level = s["front_tilt_deg"] > 89 and speed < .38 and abs(s["climb_mps"]) < .35
        if arrival != "auto":
            level = level and abs(s["roll_deg"]) < 8. and abs(s["vdt"]["rates_deg_s"][2]) < 8.
        if flight._steady(level and abs(s["vdt"]["rates_deg_s"][1]) < 2., now, 1.5):
            # Continue the zero reference used while braking. Restarting at
            # measured groundspeed would suddenly release the pitch brake.
            flight.route_velocity = (now, 0., 0.)
            flight._stage("pad_approach", now)
        if arrival == "path":
            recovery_height = min(height, recovery_height + path_slope * distance)
        if arrival != "auto":
            flight.transition.route_height = recovery_height
        # Fade in wind alignment as braking finishes. A sudden heading-rate demand
        # here used to swing the shallow-tilt aircraft while it was still decelerating.
        alignment = clamp((9. - speed) / 4., 0., 1.)
        if arrival != "auto":
            alignment = min(alignment, clamp((s["front_tilt_deg"] - 76.) / 12., 0., 1.))
        alignment *= alignment * (3. - 2. * alignment)
        return 0., 0., _to_height(recovery_height, s, 1.4), yaw * alignment
    if stage in ("pad_approach", "arrival_hover"):
        gust_transition = arrival != "auto" and approach is not None
        hold_height = flight.arrival_hover_height or flight.profile["takeoff_height_m"]
        if gust_transition and stage == "arrival_hover":
            # Capture a lower hover after a downdraft over the pad. Repeatedly
            # climbing to the old height can spend the landing power reserve.
            if (distance < .85 and speed < .35 and s["climb_mps"] < -.20
                    and s["altitude_m"] < hold_height - .35):
                hold_height = max(2., s["altitude_m"] + .25 * s["climb_mps"])
                flight.arrival_hover_height = hold_height
        north, east = _hover_velocity(dn, de, min(7., (.9 * distance) ** .5))
        north, east = _slew_velocity(flight, s, north, east, .65)
        # Intercept the pad at height and descend into the arrival hover.
        target_height = min(height, hold_height + .12 * distance) if lined_up or approach else s["altitude_m"]
        if arrival != "auto" and approach and target_height < s["altitude_m"]:
            quiet = abs(s["roll_deg"]) < 10. and max(map(abs, s["vdt"]["rates_deg_s"])) < 14.
            if not (lined_up and quiet):
                target_height = s["altitude_m"]
        height_window, climb_window = (.65, .4) if gust_transition else (.45, .25)
        on_station = (distance < .85 and speed < .35 and abs(s["altitude_m"] - hold_height) < height_window
                      and abs(s["climb_mps"]) < climb_window)
        if stage == "pad_approach" and lined_up and on_station:
            flight.arrival_hover_height = hold_height
            flight._stage("arrival_hover", now)
        if stage == "arrival_hover" and flight._steady(on_station and (lined_up or gust_transition), now, 8.) and lined_up:
            flight.phase = "landing"
            flight._stage("land", now)
        return north, east, _to_height(target_height, s, 1.8), yaw
    if stage == "land" and not s["grounded"]:
        north, east = _hover_velocity(dn, de, 2.)
        height = s["altitude_m"]
        if approach:
            # Allow for the time needed to arrest the measured sink as a gust fades.
            clearance = max(0., height + approach["flare_lookahead_s"] * min(0., s["climb_mps"]))
            sink = clamp(approach["flare_gain_per_s"] * clearance, .18, 1.25)
            if trim := approach.get("flare_trim"):
                # Let the front rotors carry part of the horizontal demand.
                # This preserves wing incidence in downflow when collective
                # thrust is limited by the remaining battery voltage.
                down = s["vdt"]["wind"]["ned_mps"][2]
                flight.runtime.controller.wind_tilt_deg = trim["max_tilt_deg"] * clamp(
                    down / trim["full_downflow_mps"], 0., 1.)
                north, east = flare_velocity(north, east, flight.runtime.base_wind, height, trim)
        else:
            sink = clamp(.55 * height, .20, 1.25)
        climb = -sink if distance < 1. else 0.
        return north, east, climb, yaw
    return stop
