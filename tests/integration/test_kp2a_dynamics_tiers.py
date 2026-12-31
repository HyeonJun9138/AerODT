"""KP-2A flies one airframe in two tiers (ADR 20261214_kp2a_dynamics_tiers).

A single flight uses the VDT plant (JSBSim, AeroDT VDT controller). A day of many flights uses the
FastPhysics package written from the same VDT database by tools/build_kp2a_fleet_package.py.
"""
import json
import math
import subprocess
import sys
from pathlib import Path

import pytest

from engine.dynamics import catalog, resolve_flight, uses
from models import vehicle_flight_models
from models.vdt_kp2 import definition

ROOT = Path(__file__).resolve().parents[2]
TOOL = ROOT / "tools/build_kp2a_fleet_package.py"
PYTHON = sys.executable


def test_the_fleet_package_is_the_vdt_database_as_the_tool_writes_it():
    done = subprocess.run([PYTHON, str(TOOL), "--check"], capture_output=True, text=True, cwd=str(ROOT), timeout=120)
    assert done.returncode == 0, done.stdout + done.stderr
    # JSBSim prints its banner on the same stream; the tool's answer is its one JSON line.
    answer = next(line.strip() for line in done.stdout.splitlines() if line.strip().startswith('{"stale"'))
    assert json.loads(answer) == {"stale": []}


def test_single_and_fleet_tiers_fly_the_same_airframe_at_the_same_mass():
    single = resolve_flight("aam", "kp2a", use="single")
    fleet = resolve_flight("aam", "kp2a", use="fleet")
    vdt = definition(single.model)
    assert (single.engine, single.controller, single.model, single.step_s) == ("vdt_jsbsim", "aerodt_vdt", "kp2a_v04", .004)
    assert (fleet.engine, fleet.model) == ("native_rigid_body", "kp2a_tilt")
    assert fleet.package.mass_kg == vdt.mass == 2192.76
    assert (single.rotor_count, single.tilt_count) == (fleet.rotor_count, fleet.tilt_count) == (4, 2)
    assert vdt.span == 10.0
    record = json.loads((ROOT / "models/packages/vehicles/air/kp2a_tiltrotor_uam/0.1.0/"
                         "vdt_extraction.json").read_text(encoding="utf-8"))
    assert record["values"]["wing_area_m2"] == vdt.area and record["values"]["rotor_diameter_m"] == vdt.diameter
    # The extract must lift the VDT airframe with the reserve the VDT drive has (power-limited, full charge).
    assert 1.3 < record["checks"]["thrust_to_weight"] < 1.4


def test_every_catalogued_aircraft_resolves_each_use_to_what_is_installed():
    table = catalog()
    for asset in table["aircraft"]:
        resolved = uses(asset)
        assert set(resolved) == set(table["uses"])
    assert {use: ref["engine"] for use, ref in uses("kp2a").items()} == {
        "single": "vdt_jsbsim", "manual": "native_rigid_body", "fleet": "native_rigid_body",
        "estimate": "native_rigid_body"}
    assert uses("kp2a_skid") == uses("kp2a")
    # Aircraft without a VDT database keep their package in every use.
    for asset in ("projectairsim_airtaxi", "joby_s4", "amvlab_evtol"):
        assert len({ref["model"] for ref in uses(asset).values()}) == 1


def test_a_saved_kp2a_plan_keeps_the_1600_kg_model_it_recorded():
    old = vehicle_flight_models.model("front_tilt1600")
    saved = {"aircraft": {"asset_id": "kp2a", "flight_model": old.reference()}}
    assert vehicle_flight_models.for_plan(saved) is old
    assert vehicle_flight_models.for_plan({"aircraft": {"asset_id": "kp2a"}}).id == "kp2a_tilt"
    with pytest.raises(ValueError):
        vehicle_flight_models.for_plan({"aircraft": {"asset_id": "kp2a",
                                                     "flight_model": dict(old.reference(), mass_kg=1700.0)}})


@pytest.mark.parametrize("departure", [0.0, 52.99])
def test_the_vdt_runner_speaks_the_single_flight_protocol_and_lands_on_the_point(departure):
    from engine.simulation import native_flight_engine as engine
    points = [dict(north_m=0, east_m=0, down_m=-30, speed_mps=2.5, fixed_wing=False, capture_m=1.8),
              dict(north_m=150, east_m=0, down_m=-30, speed_mps=8, fixed_wing=False, capture_m=8),
              dict(north_m=150, east_m=0, down_m=0, speed_mps=1.5, fixed_wing=False, capture_m=8)]
    stdin = engine.render_input(points, emit_s=1.0, timeout_s=400, initial_yaw_deg=departure, landing_yaw_deg=0)
    done = subprocess.run([PYTHON, "-m", engine.VDT_RUNNER_MODULE], input=stdin, capture_output=True, text=True,
                          cwd=str(ROOT), timeout=300)
    assert done.stdout.startswith("state "), done.stdout[:250]
    rows, ending, problem = engine.parse_output(done.stdout)
    assert problem is None and ending["reached"] == ending["total"] == 3, done.stdout[-500:]
    # At the ground/VDT handoff the aircraft must retain the taxiway heading.
    assert abs(math.remainder(rows[0]["yaw_deg"] - departure, 360)) < .1
    last = rows[-1]
    assert last["grounded"] and math.hypot(last["north_m"] - 150, last["east_m"]) < 1.0 and abs(last["down_m"]) < .2
    observation = next(row["actuator_observation"] for row in rows if "actuator_observation" in row)
    assert observation["package_id"] == engine.VDT_PACKAGE_ID and observation["mass_kg"] == 2192.76
    assert max(-row["down_m"] for row in rows) > 29.0


def beside(row, turn):
    """How far an aircraft is beside a way that goes north for 3 km and then turns east by `turn`, round the curve of the maps."""
    reach = 2000 * math.tan(turn / 2)
    n, e = row["north_m"] - 3000, row["east_m"]
    along = n * math.cos(turn) + e * math.sin(turn)
    if n > -reach and along < reach:
        return abs(math.hypot(n + reach, e - 2000) - 2000)
    return abs(e) if n <= -reach else abs(e * math.cos(turn) - n * math.sin(turn))


WINDY = dict(version=1, temperature_c=15.0, pressure_hpa=1013.25, wind_north_mps=-8.0, wind_east_mps=6.0,
             rain_mm_h=0.0, snow_water_mm_h=0.0)


@pytest.mark.parametrize("wind, profile", [(None, None), (WINDY, None), (dict(WINDY, wind_north_mps=0), "veer")])
def test_kp2a_flies_the_way_that_the_maps_draw_and_keeps_its_height(wind, profile):
    from engine.simulation import native_flight_engine as engine
    turn, up = math.radians(60), 300.0
    at = lambda along: (3000 + along * math.cos(turn), along * math.sin(turn))  # noqa: E731
    way = [(0, 0, 30), (800, 0, up), (3000, 0, up), (*at(3200), up), (*at(4000), 30), (*at(4000), 0)]
    points = [dict(north_m=n, east_m=e, down_m=-height, speed_mps=60 if 0 < i < 4 else 1.5, fixed_wing=0 < i < 4,
                   capture_m=150 if 0 < i < 4 else 3) for i, (n, e, height) in enumerate(way)]
    args = ["--wind-profile", profile] if profile else []
    done = subprocess.run([PYTHON, "-m", engine.VDT_RUNNER_MODULE, *args], capture_output=True, text=True, cwd=str(ROOT), timeout=300,
                          input=engine.render_input(points, emit_s=1.0, timeout_s=900, initial_yaw_deg=0, landing_yaw_deg=90,
                                                    flight_weather=wind))
    # SingleFlight.read requires the weather acknowledgement at byte zero. parse_output alone
    # still returns the states if a startup banner hides that acknowledgement.
    if wind is not None:
        assert done.stdout.startswith("weather_v1 "), done.stdout[:250]
        assert float(done.stdout.splitlines()[0].split()[1]) > 0
        if profile:
            assert done.stdout.splitlines()[1] == "wind_profile " + profile
    rows, ending, problem = engine.parse_output(done.stdout)
    assert problem is None and ending["reached"] == ending["total"] == len(points), done.stdout[-500:]
    away = [row for row in rows if row["north_m"] > 100]
    assert max(beside(row, turn) for row in away) < (80 if wind else 25)
    left = [(math.hypot(row["north_m"] - way[-1][0], row["east_m"] - way[-1][1]), -row["down_m"]) for row in rows]
    cruise = [height for row, (metres, height) in zip(rows, left) if row["north_m"] > 1800 and metres > 800]
    assert len(cruise) > 40 and up - 5 < min(cruise) and max(cruise) < up + 2
    # Slowing down with the rotors coming up it neither throws its nose about nor arrives too fast to go down.
    slowing = [row for row, (metres, _) in zip(rows, left) if row["north_m"] > 3000 and metres > 800]
    noses = [row["pitch_deg"] for row in slowing]
    assert sum(abs(b - a) for a, b in zip(noses, noses[1:])) < 40
    a, b = slowing[-2:]
    assert math.dist((a["north_m"], a["east_m"]), (b["north_m"], b["east_m"])) / (b["t"] - a["t"]) < 14
    descent = [height - (30 + 270 * metres / 800) for metres, height in left if 30 < metres < 780]
    assert len(descent) > 40 and -10 < min(descent) and max(descent) < 15


def test_aam_practice_flies_kp2a_on_the_vdt_plant_at_its_own_mass_and_span():
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models
    entry = next(model for model in practice_models(ROOT) if model["id"] == "kp2a")
    assert entry["dynamics"]["engine"] == "vdt_jsbsim" and entry["mass_kg"] == 2192.76
    assert entry["span_m"] == 10.0 and entry["rotor_span_m"] == 10.0
    practice = AamPractice("kp2a", heading_deg=90.0, root=ROOT)
    try:
        report = practice.observe()
        assert report["grounded"] and report["actuator_observation"]["mass_kg"] == 2192.76
        for _ in range(200):
            report = practice.step(0., 0., .8, 0., .04)
        assert not report["grounded"] and report["altitude_m"] > 3.0
        assert abs(report["heading_deg"] - 90.0) < 3.0 and report["flight_regime"] == "hover"
    finally:
        practice.close()
