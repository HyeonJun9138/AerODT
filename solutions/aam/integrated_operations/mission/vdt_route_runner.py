"""Fly a single UAM flight's waypoints with the VDT KP-2A (ADR 20261214_kp2a_dynamics_tiers).

The single-flight engine (`engine.simulation.native_flight_engine.run`) hands the airborne part of a
plan to a runner over a pipe and reads back what the aircraft did. The C++ runner flies FastPhysics with
RoutePilot. This one speaks the same text, line for line, and flies the VDT plant the VehicleTwin and
DroneSim KP-2 rooms fly: `engine.dynamics.resolve_flight("vdt", "kp2a_v04")`, JSBSim with the AeroDT
VDT controller (`VdtSimpleFlight`), 4 ms physics, a velocity command every 40 ms.

    input  (stdin)   step, emit, capture, timeout, initial_yaw, landing_yaw, smooth_flight, weather_v1,
                     waypoint <north_m> <east_m> <down_m> <speed_mps> <fixed_wing 0|1> <capture_m>, run
    output (stdout)  weather_v1 <density>   (when weather is given)
                     state <t> <n> <e> <d> <vn> <ve> <vd> <yaw> <pitch> <roll> <tilt> <blend> <speed>
                           <grounded> <waypoint> <rotor_radps>
                     actuators <json>        (actuator_observation v1 of the same sample)
                     done <reached> <total> <elapsed_s> <step_s>
                     error <reason>

The guidance is the DroneSim KP-2 Seoul route procedure's, reduced to a plan's waypoints: vertical climb,
heading alignment, a run-up on the rotors, wing-borne legs with coordinated turns, reconversion where the
measured stopping-distance table (data/simulation/vehicle_twin/stopping_distances.json) says the aircraft
stops at the approach hover point, a hover approach, a vertical landing on the destination deck.

    python -m solutions.aam.integrated_operations.mission.vdt_route_runner < flight.txt
"""
import json
import math
import sys
from math import atan2, cos, degrees, hypot, radians, remainder, sin, sqrt

CONTROL_S = 0.04
FT = 0.3048
VDT_MODEL = "kp2a_v04"
SPIN_UP_S = 2.0
# Between the decks the ground is put this far below the lowest point of the route.
CLEAR_BELOW_ROUTE_M = 50.0
# A turn left before the approach point sharper than this is passed on the wing before braking.
SHARP_TURN_DEG = 60.0
# Hover approach speed: the rotor-supported turn speed of the AeroDT front-tilt aircraft (DroneSim pad approach: 7).
APPROACH_MPS = 15.0
# The wing-borne descent path toward the approach height (VDT KP-2A normal handling: 6 deg).
DESCENT_SLOPE = math.tan(math.radians(6.0))
STEADY_HOVER_S = 1.5
ON_PAD_S = 3.0
PARKED_S = 2.0


def clamp(value, low, high):
    return max(low, min(high, value))


def read_options(stream):
    options = dict(emit=0.0, capture=40.0, timeout=1800.0, initial_yaw=0.0, landing_yaw=None, weather=None,
                   waypoints=[])
    for number, line in enumerate(stream):
        if number == 0:
            line = line.lstrip("﻿")
        fields = line.split()
        if not fields or fields[0].startswith("#"):
            continue
        keyword, values = fields[0], fields[1:]
        if keyword == "run":
            break
        try:
            numbers = [float(v) for v in values]
        except ValueError:
            raise ValueError(f"{keyword} needs numbers") from None
        if not all(math.isfinite(v) for v in numbers):
            raise ValueError(f"{keyword} must be finite")
        if keyword in ("step", "smooth_flight"):
            continue  # the VDT plant keeps its own 4 ms step and always flies bounded guidance
        if keyword in ("emit", "capture", "timeout", "initial_yaw", "landing_yaw") and len(numbers) == 1:
            options[keyword] = numbers[0]
        elif keyword == "weather_v1" and len(numbers) == 6:
            options["weather"] = dict(zip(("temperature_c", "pressure_hpa", "wind_north_mps", "wind_east_mps",
                                           "rain_mm_h", "snow_water_mm_h"), numbers))
        elif keyword == "waypoint" and len(numbers) == 6:
            n, e, d, speed, wing, capture = numbers
            if speed <= 0 or capture <= 0 or wing not in (0.0, 1.0):
                raise ValueError("waypoint speed, capture and fixed_wing must be valid")
            options["waypoints"].append(dict(north_m=n, east_m=e, down_m=d, speed_mps=speed,
                                             fixed_wing=bool(wing), capture_m=capture))
        else:
            raise ValueError(f"unexpected input: {keyword}")
    if not options["waypoints"]:
        raise ValueError("no waypoints")
    return options


class VdtRoutePilot:
    """Velocity, climb and yaw-rate commands for the VDT controller, from a plan's waypoints."""

    def __init__(self, runtime, waypoints, *, initial_yaw, landing_yaw, stopping):
        self.runtime, self.points = runtime, waypoints
        self.profile = runtime.model.profile
        self.initial_yaw, self.landing_yaw = initial_yaw, landing_yaw
        self.stopping = stopping
        self.index, self.stage, self.stage_s = 0, "spin_up", 0.0
        self.steady_since = None
        self.velocity = (0.0, 0.0)
        self.turn_rate = 0.0
        self.cruise_speed = None
        self.leg_start = (0.0, 0.0)
        # The approach hover point: the last waypoint before the closing vertical leg.
        self.final = len(waypoints) - 1
        self.approach = self.final - 1 if self.final >= 1 and self._vertical(self.final) else self.final
        self.deck_down = waypoints[-1]["down_m"]
        self.on_deck = False
        self.hold_up = 0.0

    # ------------------------------------------------------------------ helpers
    def _vertical(self, index):
        if index <= 0:
            return True
        a, b = self.points[index - 1], self.points[index]
        return hypot(b["north_m"] - a["north_m"], b["east_m"] - a["east_m"]) < max(2.0, b["capture_m"])

    def _stage(self, name, now):
        self.stage, self.stage_s, self.steady_since = name, now, None

    def _steady(self, condition, now, seconds):
        if not condition:
            self.steady_since = None
            return False
        if self.steady_since is None:
            self.steady_since = now
        return now - self.steady_since >= seconds

    def _slew(self, north, east, acceleration):
        dn, de = north - self.velocity[0], east - self.velocity[1]
        scale = min(1.0, acceleration * CONTROL_S / max(1e-6, hypot(dn, de)))
        self.velocity = (self.velocity[0] + dn * scale, self.velocity[1] + de * scale)
        return self.velocity

    def _hover_velocity(self, dn, de, limit):
        gain = min(0.45, limit / max(0.1, hypot(dn, de)))
        return dn * gain, de * gain

    def _to_height(self, target_up, up, limit_up, limit_down):
        return clamp(0.45 * (target_up - up), -limit_down, limit_up)

    def _heading_rate(self, s, heading, limit):
        reference = s["vdt"]["control"]["heading_ref_deg"]
        return clamp(0.55 * remainder(heading - reference, 360.0), -limit, limit)

    def _course(self, s, target):
        """Heading to a point six seconds ahead on the current leg (DroneSim `_course`), and the distance left."""
        n0, e0 = self.leg_start
        dn, de = target["north_m"] - n0, target["east_m"] - e0
        length = max(1e-6, hypot(dn, de))
        speed = max(10.0, hypot(s["north_mps"], s["east_mps"]))
        along = ((s["north_m"] - n0) * dn + (s["east_m"] - e0) * de) / length
        ahead = clamp(along + 6.0 * speed, 0.0, length) / length
        bearing = atan2(e0 + de * ahead - s["east_m"], n0 + dn * ahead - s["north_m"])
        wn, we, _ = self.runtime.base_wind
        across = -wn * sin(bearing) + we * cos(bearing)
        heading = degrees(bearing - math.asin(clamp(across / speed, -0.85, 0.85)))
        return heading, hypot(target["north_m"] - s["north_m"], target["east_m"] - s["east_m"]), along >= length

    def _route_turn(self, s, heading):
        accel = self.profile.get("route_turn_accel_mps2", 3.2)
        limit = degrees(accel / max(10.0, s["airspeed_mps"]))
        error = remainder(heading - s["vdt"]["control"]["heading_ref_deg"], 360.0)
        target = clamp(0.22 * error, -limit, limit)
        self.turn_rate += -math.expm1(-CONTROL_S / 0.9) * (target - self.turn_rate)
        return self.turn_rate

    def _set_cruise_speed(self, speed):
        """Fly the leg's planned speed, but never below where the wing holds the weight."""
        floor = 1.05 * self.profile["full_tilt_mps"]
        wanted = round(max(floor, speed), 1)
        if self.cruise_speed is None or abs(wanted - self.cruise_speed) > 0.5:
            self.runtime.controller.apply_tuning("route", {"profile": {"cruise_mps": wanted}})
            self.cruise_speed = wanted

    def _path_left(self, s):
        """Horizontal distance along the remaining waypoints to the approach hover point."""
        total, n, e = 0.0, s["north_m"], s["east_m"]
        for point in self.points[self.index:self.approach + 1]:
            total += hypot(point["north_m"] - n, point["east_m"] - e)
            n, e = point["north_m"], point["east_m"]
        return total

    def _sharp_corner_ahead(self, s):
        """Whether the path left to the approach point still turns by more than SHARP_TURN_DEG somewhere."""
        path = [(s["north_m"], s["east_m"])] + [(p["north_m"], p["east_m"]) for p in self.points[self.index:self.approach + 1]]
        for a, b, c in zip(path, path[1:], path[2:]):
            first, second = atan2(b[1] - a[1], b[0] - a[0]), atan2(c[1] - b[1], c[0] - b[0])
            if hypot(b[0] - a[0], b[1] - a[1]) > 1 and hypot(c[0] - b[0], c[1] - b[1]) > 1 \
                    and abs(degrees(remainder(second - first, 2 * math.pi))) > SHARP_TURN_DEG:
                return True
        return False

    def _final_leg(self):
        if self.approach < 1:
            return 0.0
        a, b = self.points[self.approach - 1], self.points[self.approach]
        return hypot(b["north_m"] - a["north_m"], b["east_m"] - a["east_m"])

    def _stopping_speed(self, distance):
        """The highest air speed whose reconversion stops inside `distance` (bisection on the braking rule)."""
        low, high = 0.0, 120.0
        for _ in range(30):
            middle = 0.5 * (low + high)
            if self._braking_distance(middle) <= distance:
                low = middle
            else:
                high = middle
        return low

    def _braking_distance(self, airspeed):
        if self.stopping is None:
            deceleration = self.profile.get("transition_tuning", {}).get("route_max_deceleration_mps2", 1.1)
            return airspeed * airspeed / (2 * deceleration) + 2 * airspeed
        from solutions.aam.aircraft_analysis.vehicle_twin.stopping import ENTRY_S, STOP_SHARE, STOP_SHORT_M
        # As VehicleTwin brakes (flight_profile.py): the measured stop, the seconds the nacelles take to stand up.
        distance, _ = self.stopping.at(airspeed)
        return (distance + ENTRY_S * airspeed) / STOP_SHARE + STOP_SHORT_M

    # ------------------------------------------------------------------ the procedure
    def complete(self):
        return self.stage == "complete"

    def reached(self):
        return len(self.points) if self.complete() else self.index

    def command(self, s, up):
        now, stage = s["time_s"], self.stage
        speed = hypot(s["north_mps"], s["east_mps"])
        stop = (0.0, 0.0, 0.0, 0.0)
        p = self.profile
        if stage == "spin_up":
            if now >= SPIN_UP_S:
                self._stage("climb", now)
            return stop
        target = self.points[min(self.index, self.final)]
        target_up = -target["down_m"]
        if stage == "climb":
            # Straight up over the deck to the first waypoint, holding the departure heading.
            north, east = self._hover_velocity(target["north_m"] - s["north_m"], target["east_m"] - s["east_m"], 2.0)
            climb = self._to_height(target_up, up, p["climb_mps"], p["descent_mps"])
            if abs(target_up - up) < max(0.55, min(target["capture_m"], 1.0)) and abs(s["climb_mps"]) < 0.5:
                self.leg_start = (target["north_m"], target["east_m"])
                self.index += 1
                # Off the departure deck the flat ground has no meaning: the route may go below it (a
                # destination deck lower than the origin). As the C++ runner, touch nothing until arrival.
                lowest = max(p_["down_m"] for p_ in self.points)
                self.runtime.fdm["position/terrain-elevation-asl-ft"] = (
                    self.runtime.start_sl_m - self.runtime.datum - lowest - CLEAR_BELOW_ROUTE_M) / FT
                self._stage("align", now)
            return north, east, climb, self._heading_rate(s, self.initial_yaw, 5.0)
        if stage == "align":
            heading, _, _ = self._course(s, target)
            hold = self.points[self.index - 1]
            north, east = self._hover_velocity(hold["north_m"] - s["north_m"], hold["east_m"] - s["east_m"], 2.0)
            aligned = abs(remainder(heading - s["heading_deg"], 360.0)) < 3.0 and speed < 0.6
            if self._steady(aligned, now, 2.0):
                self.velocity = (s["north_mps"], s["east_mps"])
                self._stage("runup", now)
            return north, east, self._to_height(-hold["down_m"], up, p["climb_mps"], p["descent_mps"]), \
                self._heading_rate(s, heading, 5.0)
        if stage == "runup":
            # Speed on the vertical rotors first; a step from a stationary hover pitches sharply.
            heading, _, _ = self._course(s, target)
            runup = min(10.0, 0.38 * max(p["cruise_mps"], target["speed_mps"]))
            north, east = self._slew(runup * cos(radians(heading)), runup * sin(radians(heading)), 0.7)
            if speed >= 0.9 * runup:
                self._set_cruise_speed(target["speed_mps"])
                self.runtime.set_cruise(True)
                self.turn_rate = 0.0
                self._stage("wing", now)
            hold = self.points[self.index - 1]
            return north, east, self._to_height(-hold["down_m"], up, 1.2, 1.2), self._heading_rate(s, heading, 2.0)
        if stage == "wing":
            heading, distance, passed = self._course(s, target)
            if self.index < self.approach and (distance <= target["capture_m"] or passed):
                self.leg_start = (target["north_m"], target["east_m"])
                self.index += 1
                target = self.points[self.index]
                target_up = -target["down_m"]
                heading, distance, passed = self._course(s, target)
            # Brake only on the leg into the approach point, never before its corner: braking on the leg before
            # a reversal carried the aircraft kilometres the wrong way. Arrive at that corner no faster than
            # the final leg can stop.
            final_leg = self._final_leg()
            wanted = target["speed_mps"] if target["fixed_wing"] else self.cruise_speed or target["speed_mps"]
            sharp = self._sharp_corner_ahead(s)
            if sharp:
                corner = self._path_left(s) - final_leg
                cap = self._stopping_speed(final_leg)
                if corner <= self._braking_distance(s["airspeed_mps"]) - self._braking_distance(cap):
                    wanted = min(wanted, cap)
            self._set_cruise_speed(wanted)
            left, braking = self._path_left(s), self._braking_distance(s["airspeed_mps"])
            if not sharp and left <= braking:
                # Reconvert level: a descent while braking turns height into speed and runs past the pad.
                self.runtime.set_cruise(False)
                self.hold_up = up
                self._stage("recover", now)
                return 0.0, 0.0, 0.0, 0.0
            approach_up = -self.points[self.approach]["down_m"]
            if left <= braking + max(0.0, up - approach_up) / DESCENT_SLOPE:
                # Top of descent: down to the approach height on the wing before the braking point.
                target_up = min(target_up, approach_up)
            # The wing climbs and descends within the controller's own path angles.
            return 0.0, 0.0, self._to_height(target_up, up, 8.0, 6.0), self._route_turn(s, heading)
        approach = self.points[self.approach]
        dn, de = approach["north_m"] - s["north_m"], approach["east_m"] - s["east_m"]
        distance = hypot(dn, de)
        approach_up = -approach["down_m"]
        yaw = 0.0
        if self.landing_yaw is not None and speed < 9.0:
            yaw = self._heading_rate(s, self.landing_yaw, 6.0) * clamp((9.0 - speed) / 4.0, 0.0, 1.0)
        if stage == "recover":
            self.index = self.approach
            level = s["front_tilt_deg"] > 89.0 and speed < 0.5 and abs(s["climb_mps"]) < 0.5
            if self._steady(level, now, STEADY_HOVER_S):
                self.velocity = (0.0, 0.0)
                self._stage("approach", now)
            return 0.0, 0.0, self._to_height(self.hold_up, up, 1.0, 1.0), yaw
        if stage == "approach":
            north, east = self._hover_velocity(dn, de, min(APPROACH_MPS, sqrt(0.9 * distance)))
            north, east = self._slew(north, east, 0.65)
            on_station = distance < 0.85 and speed < 0.35 and abs(up - approach_up) < 0.6 and abs(s["climb_mps"]) < 0.3
            lined_up = self.landing_yaw is None or abs(remainder(self.landing_yaw - s["heading_deg"], 360.0)) < 5.0
            if self._steady(on_station and lined_up, now, ON_PAD_S):
                self.index = self.final
                self._stage("land", now)
            target_up = max(approach_up, min(up, approach_up + 0.12 * distance))
            return north, east, self._to_height(target_up, up, 1.0, p["descent_mps"]), yaw
        pad = self.points[self.final]
        dn, de = pad["north_m"] - s["north_m"], pad["east_m"] - s["east_m"]
        if stage == "land":
            if not self.on_deck:
                # The destination deck is the ground from here on (the C++ runner swaps its contact plane too).
                self.runtime.fdm["position/terrain-elevation-asl-ft"] = (self.runtime.start_sl_m - pad["down_m"]
                                                                       - self.runtime.datum) / FT
                self.on_deck = True
            north, east = self._hover_velocity(dn, de, 2.0)
            if s["grounded"]:
                self._stage("parked", now)
                return stop
            height = s["altitude_m"]
            sink = clamp(0.55 * height, 0.20, 1.25)
            return north, east, -sink if hypot(dn, de) < 1.0 else 0.0, yaw
        if stage == "parked":
            if self._steady(s["grounded"] and speed < 0.25, now, PARKED_S):
                self.index = len(self.points)
                self._stage("complete", now)
            return stop
        return stop


def open_runtime(weather, initial_yaw):
    """The VDT KP-2A the single-flight tier names, with the station's wind."""
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.dynamics import resolve_flight
    from engine.runtime.vdt_kp2 import Kp2Runtime

    selected = resolve_flight("vdt", VDT_MODEL)
    if selected.engine != "vdt_jsbsim" or selected.controller != "aerodt_vdt":
        raise ValueError("the single-flight KP-2A tier is not the VDT JSBSim plant")
    wind = (0.0, 0.0, 0.0)
    if weather is not None:
        wind = (weather["wind_north_mps"], weather["wind_east_mps"], 0.0)
    runtime = Kp2Runtime(VDT_MODEL, VdtSimpleFlight, heading_deg=initial_yaw, wind_ned_mps=wind)
    if weather is not None:
        runtime.fdm["atmosphere/delta-T"] = (weather["temperature_c"] - 15.0) * 1.8
        runtime.fdm["atmosphere/P-sl-psf"] = weather["pressure_hpa"] * 100.0 / 47.880258889
    return runtime, selected


def state_line(s, down, index):
    vd = -s["climb_mps"]
    tilt = sum(s["vdt"]["tilt_from_vertical_deg"]) / 2.0
    speed = sqrt(s["north_mps"] ** 2 + s["east_mps"] ** 2 + vd * vd)
    rotor = sum(s["rotors_rpm"]) / len(s["rotors_rpm"]) * math.pi / 30.0
    yaw = remainder(s["heading_deg"], 360.0)
    values = (s["time_s"], s["north_m"], s["east_m"], down, s["north_mps"], s["east_mps"], vd, yaw,
              s["pitch_deg"], s["roll_deg"], tilt, clamp(tilt / 90.0, 0.0, 1.0), speed)
    return ("state " + " ".join(f"{v:.4f}" for v in values)
            + f" {1 if s['grounded'] else 0} {index} {rotor:.4f}")


def fly(options, out):
    from engine.dynamics.kp2_observation import actuator_observation
    from solutions.aam.aircraft_analysis.vehicle_twin.stopping import stopping_table

    runtime, selected = open_runtime(options["weather"], options["initial_yaw"])
    try:
        if options["weather"] is not None:
            out.write(f"weather_v1 {runtime.fdm['atmosphere/rho-slugs_ft3'] * 515.3788184:.14g}\n")
        runtime.start_sl_m = runtime.fdm["position/h-sl-ft"] * FT
        pilot = VdtRoutePilot(runtime, options["waypoints"], initial_yaw=options["initial_yaw"],
                              landing_yaw=options["landing_yaw"], stopping=stopping_table(VDT_MODEL, "auto"))
        mass = runtime.model.mass

        def sample(s):
            down = -(runtime.fdm["position/h-sl-ft"] * FT - runtime.start_sl_m)
            return down, -down

        s = runtime.observe()
        down, up = sample(s)
        out.write(state_line(s, down, pilot.index) + "\n")
        next_report = options["emit"]
        while not pilot.complete() and s["time_s"] < options["timeout"]:
            command = pilot.command(s, up)
            s = runtime.step(*command, CONTROL_S)
            down, up = sample(s)
            if s["time_s"] + 1e-9 >= next_report or pilot.complete():
                out.write(state_line(s, down, pilot.reached() if pilot.complete() else pilot.index) + "\n")
                out.write("actuators " + json.dumps(actuator_observation(s, mass), separators=(",", ":")) + "\n")
                # The VDT pack's own account; the engine's reader skips lines it does not know.
                pack = s["vdt"]["battery"]
                out.write(f"battery {pack['energy_wh']:.3f} {pack['soc_pct']:.4f} {pack['power_w']:.1f}\n")
                next_report = s["time_s"] + options["emit"]
        out.write(f"done {pilot.reached()} {len(options['waypoints'])} {s['time_s']:.4f} {runtime.dt:g}\n")
        out.flush()
        return 0 if pilot.complete() else 2
    finally:
        runtime.close()


def main():
    try:
        options = read_options(sys.stdin)
        return fly(options, sys.stdout)
    except Exception as error:  # the engine reads a single error line, as from the C++ runner
        sys.stdout.write(f"error {type(error).__name__}: {error}\n")
        sys.stdout.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
