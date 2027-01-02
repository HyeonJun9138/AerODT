"""The native engine: FastPhysics and SimpleFlight actually flying the plan.

`flight_simulation` integrates a plan kinematically: it walks the path at the
speeds the plan asked for. This runs the airborne part of the same plan through
a program with the aircraft's rigid-body dynamics and its controller. What comes
back is the same `{states, summary}` every other layer already reads, so storage,
the wire and the display do not change when the engine does.

Which program flies, starting it and what is said when it cannot fly are here.
What it is asked, reading its answer and the states put back on the plan are
calculated in C++: include/aerodt/engine/simulation/native_flight_engine.hpp says
what this does and does not do.
"""
import os
import subprocess
import sys
from pathlib import Path

from engine.contracts import flight_weather as station
from engine.simulation import flight_simulation
from foundation.native import load
from models.flight_plan import HOVER_CAPTURE_M, ROUTE_CAPTURE_M
from engine.dynamics.civil import aam_for_plan
from communication.python.native_model_artifacts import artifact_path

_native = load('native_flight_engine')
ENGINE = _native.ENGINE
VDT_ENGINE = "vdt-jsbsim-aerodt"
VDT_ENGINES = ("vdt_jsbsim",)
VDT_PACKAGE_ID = "vdt_kp2"
# Same text in and out as the C++ runner (solutions/aam/integrated_operations/mission/vdt_route_runner.py).
VDT_RUNNER_MODULE = "solutions.aam.integrated_operations.mission.vdt_route_runner"
ROOT = Path(__file__).resolve().parents[2]
GROUND_ENGINE = flight_simulation.ENGINE
RUNNER_ENV = "AERODT_UAM_FLIGHT_RUNNER"
METRES_PER_DEGREE = _native.METRES_PER_DEGREE
DEFAULT_STEP_S = _native.DEFAULT_STEP_S
TIMEOUT_MARGIN = _native.TIMEOUT_MARGIN
MINIMUM_TIMEOUT_S = _native.MINIMUM_TIMEOUT_S
DEFAULT_RATE_HZ = flight_simulation.DEFAULT_RATE_HZ
RATE_RANGE_HZ = flight_simulation.RATE_RANGE_HZ

air_block = _native.air_block
waypoints_of = _native.waypoints_of
departure_heading = _native.departure_heading
arrival_heading_of = _native.arrival_heading_of
render_input = _native.render_input
parse_output = _native.parse_output
retime = _native.retime
_segment = _native._segment
_ground_motor_lifecycle = _native._ground_motor_lifecycle


# ---------------------------------------------------------------- the binary

def _single_flight(plan):
    """The catalogue's single-flight dynamics for this plan's aircraft when they are a VDT plant, else None."""
    from engine.dynamics import resolve_flight
    asset = (plan.get('aircraft') or {}).get('asset_id')
    if not asset:
        return None
    selected = resolve_flight("aam", asset, use="single")
    return selected if selected.engine in VDT_ENGINES else None


def single_mass_kg(selected):
    """The mass the VDT airframe of a single flight flies at."""
    from models.vdt_kp2 import definition
    return definition(selected.model).mass


def runner_path(root=None, explicit=None):
    """The runner of the aircraft without a package: asked for explicitly, named in the environment for a build that lives
    somewhere else, or built below `root`. None when it is not there."""
    named = explicit or os.environ.get(RUNNER_ENV)
    if named:
        found = Path(named)
        return found if found.exists() else None
    try:
        return artifact_path('flight_runner', 'v2', root)
    except ValueError:
        return None


# ---------------------------------------------------------------- the run

def run(plan, rate_hz=DEFAULT_RATE_HZ, *, root=None, runner=None, step_s=DEFAULT_STEP_S, wind_wire=None):
    """Fly `plan` with the native stack.

    Returns `{schema_version, states, summary, plan}` — the plan re-timed to
    the flight, because it is the one the states belong to. Raises
    ValueError('field: reason') for anything it cannot fly."""
    flight = _native.SingleFlight(plan, rate_hz)
    flight_model = (plan.get('aircraft') or {}).get('flight_model')
    if runner is None and not flight_model:
        raise ValueError('flight_model: 이전 계획에는 동역학과 제어기 정보가 없습니다. 계획을 다시 생성하세요.')
    selected_model = aam_for_plan(plan) if flight_model else None
    request = plan.get("request") or {}
    weather = station.normalize(request.get("flight_weather"))
    variation = station.profile_fields(request)
    # One aircraft flown alone uses the catalogue's single-flight dynamics: the VDT plant for KP-2A
    # (ADR 20261214_kp2a_dynamics_tiers), the aircraft's own package for the rest.
    single = _single_flight(plan) if selected_model and runner is None else None
    if single is not None:
        command = [sys.executable, "-m", VDT_RUNNER_MODULE]
    else:
        binary = (artifact_path('flight_runner', selected_model.package.native_variant, root)
                  if selected_model and runner is None else runner_path(root, runner))
        if binary is None:
            raise ValueError("engine: the native flight runner is not built")
        command = [str(binary)]

    if variation:
        command.extend(["--wind-profile", variation["wind_profile"]])
    if wind_wire is not None:
        command.extend(["--wind-changes", wind_wire])
    stdin, timeout_s = flight.request(step_s, weather)
    try:
        finished = subprocess.run(command, input=stdin, capture_output=True, text=True,
                                  timeout=max(120.0, timeout_s), cwd=str(ROOT) if single is not None else None)
    except subprocess.TimeoutExpired:
        raise ValueError("engine: the native flight runner did not finish in time") from None
    except OSError as error:
        raise ValueError(f"engine: the native flight runner could not be started ({error.strerror})") from None
    first_observation = flight.read(finished.stdout, weather is not None)
    if wind_wire is not None and "wind_changes_v1" not in finished.stdout.split("\n", 4)[:3]:
        raise ValueError("wind_changes: 비행 중 바람 변경을 지원하는 비행 엔진이 필요합니다.")
    # Older executables can ignore arguments. Never report a gust they did not acknowledge.
    if variation and not finished.stdout.startswith("wind_profile " + variation["wind_profile"] + "\n",
                                                  finished.stdout.find("\n") + 1):
        raise ValueError("wind_profile: 돌풍을 지원하는 비행 엔진을 다시 빌드하세요.")
    if single is not None:
        # The VDT runner reports the VDT airframe it flew, never the fleet package's identity.
        if (not isinstance(first_observation, dict) or first_observation.get("package_id") != VDT_PACKAGE_ID
                or first_observation.get("mass_kg") != single_mass_kg(single)):
            raise ValueError(f"flight_model: {single.model} VDT 비행 기록이 선택한 기체와 다릅니다.")
    elif selected_model and runner is None:
        # The launch pose precedes integration. Only subsequent samples carry measurements.
        selected_model.check_observation(first_observation)

    record = flight.record(VDT_ENGINE if single is not None else ENGINE, single.step_s if single is not None else step_s)
    if single is not None:
        record["summary"]["dynamics"] = single.reference()
    if weather is not None:
        record["summary"].update(flight_weather=weather, departure_density_kgpm3=flight.departure_density_kgpm3, **variation)
    return record
