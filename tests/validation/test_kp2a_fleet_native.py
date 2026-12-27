"""KP-2A in the operating day: the FastPhysics extract of the VDT airframe (ADR 20261214_kp2a_dynamics_tiers).

Native: needs the deployed `kp2a_tiltrotor` pilot, manual and flight runner (or AERODT_NATIVE_MODEL_DIRECTORY).
"""
import math
import subprocess
import sys
import time
from pathlib import Path

import pytest

from communication.python.native_model_artifacts import artifact_path
from models import flight_schedule, vehicle_flight_models
from models.vdt_kp2 import definition
from engine.simulation import native_flight_engine as engine
from engine.simulation.scenario_engine import ScenarioEngine
from tests.validation.test_seat_class_dynamics_native import FLOWN, mini_day
from tests.web_live.test_scenario_engine import schedule_of
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.scenario_pilots import HEAVY_VARIANTS, ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators

ROOT = Path(__file__).resolve().parents[2]
MODEL = "kp2a_tilt"
# Routes: up 30 m, a climbing wing-borne leg, cruise at the operating day's 130 kt, descent, landing on the point;
# one straight, one with a 90 degree corner at cruise height.
STRAIGHT = [(0, 0, -30, 2.5, 0, 1.8), (-1500, 0, -300, 47, 1, 150), (-7000, 0, -300, 66.9, 1, 150),
            (-9000, 0, -30, 47, 0, 150), (-9000, 0, 0, 1.5, 0, 8)]
ROUTE = [(0, 0, -30, 2.5, 0, 1.8), (-1200, 0, -300, 47, 1, 150), (-3600, 0, -300, 66.9, 1, 150),
         (-3600, 2600, -300, 66.9, 1, 150), (-3600, 4200, -30, 47, 0, 150), (-3600, 4200, 0, 1.5, 0, 8)]
STALL_MPS = 42.54


# Seongsu F3 to Yongsan F2, FPL000061. The corridor climbs over terrain,
# then descends through consecutive bends before the terminal approach.
DESCENDING_BENDS = [
    (0, 0, -109.916, 2.54, 0, 6.595),
    (-152.781, -296.373, -155.875, 47.33, 1, 150),
    (-305.562, -592.747, -281.75, 47.33, 1, 150),
    (-223.563, -890.899, -281.744, 66.88, 1, 150),
    (-201.123, -1849.555, -281.723, 66.88, 1, 150),
    (653.409, -2985.521, -426.124, 66.88, 1, 150),
    (848.512, -3897.543, -465.671, 66.88, 1, 150),
    (1216.325, -4803.759, -479.469, 66.88, 1, 150),
    (1490.438, -5483.864, -359.658, 66.88, 1, 150),
    (1455.397, -6361.128, -303.976, 66.88, 1, 150),
    (608.435, -6305.072, -297.559, 66.88, 1, 150),
    (-253.792, -6295.611, -291.969, 66.88, 1, 150),
    (-573.184, -6489.106, -291.213, 66.88, 1, 150),
    (-868.63, -6580.408, -290.638, 66.88, 1, 150),
    (-962.545, -6921.494, -165.344, 47.33, 0, 150),
    (-1056.46, -7262.581, -163.434, 47.33, 0, 150),
    (-1056.46, -7262.581, 8.301, 1.52, 0, 8),
]


@pytest.mark.parametrize("east_wind", [0., 8.])
def test_kp2a_brakes_through_descending_bends_without_missing_the_turn(east_wind):
    weather = {"version": 1, "temperature_c": 15., "pressure_hpa": 1013.25, "wind_north_mps": 0.,
               "wind_east_mps": east_wind, "rain_mm_h": 0., "snow_water_mm_h": 0.}
    pilot = VehiclePilotLibraries(ROOT).for_model(MODEL).create(
        DESCENDING_BENDS, 205., 0., flight_weather=weather if east_wind else None)
    try:
        samples = []
        for _ in range(4500):
            s = pilot.advance(.2)
            samples.append(s)
            if s[16]:
                break
    finally:
        pilot.close()
    assert s[16] and s[13], "complete and grounded"
    assert math.dist(s[1:3], DESCENDING_BENDS[-1][:2]) < 1.
    # It speeds up wherever a leg is long enough, and brakes for the next bend early: it does not come to the steep leg on its wing.
    assert max(math.hypot(*s[4:6]) for s in samples) > 50. and s[0] < 820., "use the span between the bends"
    assert {int(s[14]) for s in samples} >= set(range(len(DESCENDING_BENDS)))
    # The original controller froze near 30 degrees and accelerated into the bend. It is slow by now, and stays so.
    before_turn = [s for s in samples if s[14] == 8]
    assert max(s[12] for s in before_turn) < 28. and before_turn[-1][12] < before_turn[0][12] + 1.
    corner = [s for s in samples if int(s[14]) == 9]
    assert corner and math.dist(corner[-1][1:3], DESCENDING_BENDS[9][:2]) < DESCENDING_BENDS[9][5]
    assert math.hypot(*corner[-1][4:6]) < 20., "slow before the right-angle bend"
    assert corner[-1][0] - corner[0][0] < 90., "no missed-turn loop"
    assert max(math.dist(s[1:3], DESCENDING_BENDS[9][:2]) for s in corner) < 950., "stay near the bend"
    assert max(abs(s[9]) for s in samples) < 35 and max(abs(s[8]) for s in samples) < 25


def kp2a_seats():
    for item in flight_schedule.SEAT_CLASSES:
        if item["asset_id"] == "kp2a":
            return item["seats"]
    pytest.skip("No seat class flies KP-2A in this schedule table")


def fly(points, *, weather=None, landing_yaw=0.0):
    wire = [dict(zip(("north_m", "east_m", "down_m", "speed_mps", "fixed_wing", "capture_m"), p)) for p in points]
    runner = artifact_path("flight_runner", vehicle_flight_models.model(MODEL).native_variant)
    stdin = engine.render_input(wire, emit_s=.2, timeout_s=1800, initial_yaw_deg=0, landing_yaw_deg=landing_yaw,
                                flight_weather=weather)
    done = subprocess.run([str(runner)], input=stdin, capture_output=True, text=True, timeout=300)
    rows, ending, problem = engine.parse_output(done.stdout)
    assert problem is None and ending["reached"] == ending["total"], done.stdout[-400:]
    return rows


def test_the_fleet_model_is_the_vdt_airframe_and_a_heavy_lane_aircraft():
    selected = vehicle_flight_models.for_aircraft("kp2a")
    assert selected.id == MODEL and selected.mass_kg == definition("kp2a_v04").mass == 2192.76
    assert selected.native_variant in HEAVY_VARIANTS
    pilot = VehiclePilotLibraries(ROOT).for_model(MODEL).create([(0, 0, -30, 2, 0, 1.5)], 0., 0.)
    try:
        for _ in range(120):
            pilot.advance(.2)
        observation = pilot.actuator_observation()
        assert observation["mass_kg"] == 2192.76 and observation["package_id"] == "kp2a_tiltrotor_uam"
        thrust = sum(r["thrust_n"] for r in observation["rotors"].values())
        # Hovering on four VDT-sized rotors: the weight, with the drive's power-limited reserve left.
        assert abs(thrust / (2192.76 * 9.80665) - 1) < .05
    finally:
        pilot.close()


def lands_on(rows, route, within):
    last = rows[-1]
    return last["grounded"] and math.hypot(last["north_m"] - route[-1][0], last["east_m"] - route[-1][1]) < within


def test_transition_cruise_descent_and_landing_hold_their_limits():
    rows = fly(STRAIGHT)
    assert lands_on(rows, STRAIGHT, 1.0)
    wing = [r for r in rows if r["tilt_deg"] > 85]
    assert wing, "converts to wing-borne flight"
    assert abs(max(r["speed_mps"] for r in wing) / 66.9 - 1) < .05, "cruises at the planned 130 kt"
    assert min(r["speed_mps"] for r in wing) > .95 * STALL_MPS, "wing-borne only above the VDT 1 g stall speed"
    assert max(abs(r["roll_deg"]) for r in rows) < 35 and max(abs(r["pitch_deg"]) for r in rows) < 25
    assert max(-r["down_m"] for r in rows) < 330


def test_corner_at_cruise_height_still_lands_on_the_point():
    rows = fly(ROUTE)
    assert lands_on(rows, ROUTE, 1.0)
    assert max(abs(r["roll_deg"]) for r in rows) < 35 and max(-r["down_m"] for r in rows) < 330


@pytest.mark.parametrize("wind", [(0., 8.), (6., -6.)])
def test_crosswind_flight_still_lands_on_the_point(wind):
    weather = {"version": 1, "temperature_c": 15., "pressure_hpa": 1013.25, "wind_north_mps": wind[0],
               "wind_east_mps": wind[1], "rain_mm_h": 0., "snow_water_mm_h": 0.}
    rows = fly(STRAIGHT, weather=weather)
    assert lands_on(rows, STRAIGHT, 1.5)
    assert max(abs(r["roll_deg"]) for r in rows) < 40


def test_a_kp2a_mini_day_flies_out_and_back_on_the_extract():
    seats = kp2a_seats()
    ports, network, rows = mini_day((seats, seats))
    day = ScenarioEngine(schedule_of(*rows, vertiports=ports), vertiports=ports, network=network,
                         pilots=ScenarioPilots(VehiclePilotLibraries(ROOT), workers=2),
                         ground_control=VertiportGroundControl(), vertiport_operators=VertiportOperators(ports))
    try:
        assert {day.route(f).flight_model for f in day.flights.values()} == {MODEL}
        phases, deadline = {}, time.perf_counter() + 600
        while day.summary()["flights_completed"] < len(rows):
            assert time.perf_counter() < deadline, "bounded native test wall deadline exceeded"
            assert day.time_s < day.opens_s + 5400, "the mini-day finishes inside ninety minutes"
            day.advance(day.time_s + 1)
            for state in day.states():
                seen = phases.setdefault(state["aircraft_id"], [])
                if not seen or seen[-1] != state["phase"]:
                    seen.append(state["phase"])
        assert not day.summary().get("pilot_failures")
        for aircraft, seen in phases.items():
            assert seen == FLOWN + FLOWN, (aircraft, seen)
    finally:
        day.close()


def test_vdt_and_fleet_tiers_agree_on_the_same_route():
    rows_fleet = fly(STRAIGHT)
    wire = [dict(zip(("north_m", "east_m", "down_m", "speed_mps", "fixed_wing", "capture_m"), p)) for p in STRAIGHT]
    stdin = engine.render_input(wire, emit_s=.2, timeout_s=1800, initial_yaw_deg=0, landing_yaw_deg=0.0)
    done = subprocess.run([sys.executable, "-m", engine.VDT_RUNNER_MODULE], input=stdin, capture_output=True,
                          text=True, cwd=str(ROOT), timeout=600)
    rows_vdt, ending, problem = engine.parse_output(done.stdout)
    assert problem is None and ending["reached"] == ending["total"] and lands_on(rows_vdt, STRAIGHT, 1.0)

    def wing_borne(rows):
        return [r for r in rows if r["tilt_deg"] > 85]

    # Tolerances of ADR 20261214_kp2a_dynamics_tiers on what the dynamics decide: wing-borne 15 s apart at most,
    # both cruising within 5 % of the planned speed. The total time differs with the arrival guidance (the
    # operating day's pilot descends rotor-borne), so it is tabled, not bounded.
    assert abs(wing_borne(rows_fleet)[0]["t"] - wing_borne(rows_vdt)[0]["t"]) < 15
    for rows in (rows_fleet, rows_vdt):
        assert abs(max(r["speed_mps"] for r in wing_borne(rows)) / 66.9 - 1) < .05
