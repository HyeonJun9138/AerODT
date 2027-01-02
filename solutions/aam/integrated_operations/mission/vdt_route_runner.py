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

The text, the guidance and its state are C++ (include/aerodt/solutions/aam/mission/vdt_route_runner.hpp). The process, the pipe
and the plant stay here: JSBSim exists only as a Python package.
"""
import json
import os
import sys

from foundation.native import load

_native = load("vdt_route_runner")
CONTROL_S = _native.CONTROL_S
FT = 0.3048
VDT_MODEL = "kp2a_v04"
state_line = _native.state_line


def read_options(stream):
    """The request, up to the line `run`: nothing after it is waited for."""
    reader = _native.RouteOptionsReader()
    for line in stream:
        if not reader.take(line):
            break
    return reader.finish()


class PlantVehicle(_native.RouteVehicle):
    """What the pilot does to the runtime of the plant besides giving it a velocity."""

    def __init__(self, runtime):
        super().__init__()
        self.runtime = runtime

    def set_cruise(self, on_the_wing):
        self.runtime.set_cruise(on_the_wing)

    def set_cruise_speed(self, air_speed_mps):
        self.runtime.controller.apply_tuning("route", {"profile": {"cruise_mps": air_speed_mps}})

    def set_ground_height(self, above_sea_m):
        self.runtime.fdm["position/terrain-elevation-asl-ft"] = above_sea_m / FT


class VdtRoutePilot(_native.VdtRoutePilot):
    """Velocity, climb and yaw-rate commands for the VDT controller, from a plan's waypoints."""

    def __init__(self, runtime, waypoints, *, initial_yaw, landing_yaw, stopping):
        super().__init__(PlantVehicle(runtime), waypoints, runtime.model.profile, start_sl_m=runtime.start_sl_m, datum=runtime.datum,
                         wind_ned_mps=runtime.base_wind, initial_yaw=initial_yaw, landing_yaw=landing_yaw, stopping=stopping)


def open_runtime(weather, initial_yaw, wind_profile="steady", wind_wire=None):
    """The VDT KP-2A the single-flight tier names, with the station's wind."""
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.dynamics import resolve_flight
    from engine.runtime.vdt_kp2 import Kp2Runtime, WindProgram

    selected = resolve_flight("vdt", VDT_MODEL)
    if selected.engine != "vdt_jsbsim" or selected.controller != "aerodt_vdt":
        raise ValueError("the single-flight KP-2A tier is not the VDT JSBSim plant")
    wind = (0.0, 0.0, 0.0)
    if weather is not None:
        wind = (weather["wind_north_mps"], weather["wind_east_mps"], 0.0)
    field = WindProgram.field(wind_wire) if wind_wire else None
    runtime = Kp2Runtime(VDT_MODEL, VdtSimpleFlight, heading_deg=initial_yaw, wind_ned_mps=wind, wind_profile=wind_profile,
                         wind_field=field)
    if weather is not None:
        runtime.fdm["atmosphere/delta-T"] = (weather["temperature_c"] - 15.0) * 1.8
        runtime.fdm["atmosphere/P-sl-psf"] = weather["pressure_hpa"] * 100.0 / 47.880258889
    return runtime, selected


def fly(options, out):
    from engine.dynamics.kp2_observation import actuator_observation
    from solutions.aam.aircraft_analysis.vehicle_twin.stopping import stopping_table

    profile = options.get("wind_profile", "steady")
    wire = options.get("wind_wire")
    runtime, selected = open_runtime(options["weather"], options["initial_yaw"], profile, wire)
    try:
        if options["weather"] is not None:
            out.write(f"weather_v1 {runtime.fdm['atmosphere/rho-slugs_ft3'] * 515.3788184:.14g}\n")
            if profile != "steady":
                out.write(f"wind_profile {profile}\n")
        if wire:
            out.write("wind_changes_v1\n")
        runtime.start_sl_m = runtime.fdm["position/h-sl-ft"] * FT
        pilot = VdtRoutePilot(runtime, options["waypoints"], initial_yaw=options["initial_yaw"],
                              landing_yaw=options["landing_yaw"], stopping=stopping_table(VDT_MODEL, "auto"))
        if wire:
            pilot.set_wind_program(wire)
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
    # This child owns stdout as a protocol stream. Suppress JSBSim's startup banner
    # before loading the plant so weather_v1 is the first line when wind is requested.
    os.environ["JSBSIM_DEBUG"] = "0"
    try:
        options = read_options(sys.stdin)
        args = sys.argv[1:]
        if args[:1] == ["--wind-profile"]:
            if len(args) < 2 or options["weather"] is None:
                raise ValueError("--wind-profile needs departure weather and a profile name")
            options["wind_profile"] = args[1]
            args = args[2:]
        if args:
            if len(args) != 2 or args[0] != "--wind-changes":
                raise ValueError("unknown flight option")
            options["wind_wire"] = args[1]
        return fly(options, sys.stdout)
    except Exception as error:  # the engine reads a single error line, as from the C++ runner
        sys.stdout.write(f"error {type(error).__name__}: {error}\n")
        sys.stdout.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
