"""Reproduce the civil KP-2 automatic route matrix with the dashboard's flight worker.

python project_support/tools/verify_vehicle_twin_dynamics.py --powertrain python --workers 4
python project_support/tools/verify_vehicle_twin_dynamics.py --powertrain kfds --model kp2c_v21 --case veer_w15
python project_support/tools/verify_vehicle_twin_dynamics.py --suite handling --powertrain vdt_dynamic
python project_support/tools/verify_vehicle_twin_dynamics.py --case severe_w9 --seed 0 --seed 2 --seed 4
python project_support/tools/verify_vehicle_twin_dynamics.py --case severe_w9 --model kp2c_v21 --uniform-turbulence
python project_support/tools/verify_vehicle_twin_dynamics.py --model kp2c_v21 --case steady_w15 --destination VP017 --destination VP004

The 97 flights include a second KP-2A flight to its default destination VP004.
Their recorded rows must be identical even when they run on separate workers.
"""

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
from hashlib import sha256
import json
from math import isfinite
from multiprocessing import get_context
from pathlib import Path
import sys
from time import perf_counter

ROOT = Path(__file__).resolve().parents[2]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.model_library.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
from user_application.drone_mission.catalog import select_flight, wind_ned
from user_application.drone_mission.vdt_flight import VdtFlight, open_kp2, vdt_catalog, vdt_start_heading
from user_application.vehicle_twin.flight_profile import MAX_FLIGHT_S, check_plan
from user_application.vehicle_twin.flight_record import FlightRecord
from user_application.vehicle_twin.flight_worker import STEP_S, Workshop, case_summary, relabel_power_limit
from user_application.vehicle_twin.flights import POWERTRAINS
from user_application.vehicle_twin.route_obstacles import CLEARANCE_M
from user_application.vehicle_twin.seoul_site import TEST_DESTINATIONS
from user_application.vehicle_twin.wind_field import check_wind

WORKSPACE = ROOT / "data/workspace"
SHOP = Workshop()


def _conditions(seed):
    yield "default", {}, {}, None
    for height in (30, 100, 150, 300):
        yield f"transition_{height}", dict(transition_altitude_m=height), {}, None
    for method in ("nacelle", "pitch", "attitude", "staged"):
        yield "method_" + method, dict(method=method), {}, None
    for method in TRANSITION_MODES:
        if method != "auto":
            yield "return_" + method, dict(return_method=method), {}, None
    for procedure in ("T1", "T2", "T3", "T4", "T5"):
        yield procedure, dict(departure_procedure=procedure), {}, None
    for pace in ("slow", "fast"):
        yield "pace_" + pace, dict(pace=pace), {}, None
    for shape in ("climb", "descend", "bump", "dip"):
        yield "shape_" + shape, dict(height_shape=shape, height_change_m=20), {}, None
    for height in (50, 100):
        yield f"arrival_{height}", dict(arrival_altitude_m=height), {}, None
    for bearing in (270, 90, 0, 180, 45, 135, 225, 315, 110, 160):
        yield f"steady_{bearing}_6", {}, dict(speed_mps=6, from_deg=bearing), None
    for label, speed, bearing, kind in (
        ("gust_w9", 9, 270, "gust"), ("veer_s6", 6, 180, "veer"),
        ("steady_e9", 9, 90, "steady"), ("steady_w15", 15, 270, "steady"), ("veer_w15", 15, 270, "veer"),
    ):
        yield label, {}, dict(speed_mps=speed, from_deg=bearing, kind=kind), None
    for label, speed, bearing, intensity in (
        ("turbulence_w6", 6, 270, "moderate"), ("turbulence_e6", 6, 90, "moderate"),
        ("severe_w9", 9, 270, "severe"),
    ):
        yield label, {}, dict(speed_mps=speed, from_deg=bearing, kind="turbulence", intensity=intensity, seed=seed), None
    for destination in ("VP017", "VP004"):
        yield destination, {}, {}, destination


def flight_cases(powertrain, seed=0, *, extra_seeds=(), destinations=()):
    seeds = tuple(dict.fromkeys((seed, *extra_seeds)))
    requested = tuple(dict.fromkeys(destinations))
    for model, offered in TEST_DESTINATIONS.items():
        routes = [d for d in requested if d in offered]
        for label, raw, wind, destination in _conditions(seed):
            # Named destination cases repeat the calm defaults only in the standard suite.
            if destination is not None and (requested or destination not in offered):
                continue
            targets = routes if requested else (destination or offered[0],)
            winds = (dict(wind, seed=s) for s in seeds) if wind.get("kind") == "turbulence" else (wind,)
            for condition in winds:
                for target in targets:
                    yield dict(model=model, powertrain=powertrain, label=label, destination=target,
                               plan=check_plan(PROFILES[model], TRANSITION_MODES, raw), wind=check_wind(condition))


def handling_cases(powertrain):
    winds = dict(calm={}, west=dict(speed_mps=6, from_deg=270), east=dict(speed_mps=6, from_deg=90),
                 south=dict(speed_mps=6, from_deg=180), gust=dict(speed_mps=9, from_deg=270, profile="gust"),
                 veer=dict(speed_mps=6, from_deg=180, profile="veer"))
    for model in TEST_DESTINATIONS:
        for scenario in ("step", "conversion", "seoul_route", "seoul_turn_90", "seoul_turn_135"):
            for label, wind in winds.items():
                yield dict(model=model, powertrain=powertrain, label=f"{scenario}_{label}",
                           scenario=scenario, wind=wind)


def _handling_flight(job):
    catalog = vdt_catalog(ROOT / "data/simulation/drone/gwangnaru_rotor.json",
                          ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian")
    model, scenario, mode = select_flight(catalog, job)
    wind = wind_ned(job["wind"])
    native, _ = open_kp2(
        model["id"], PACKAGE, origin=catalog["site"]["origin"], powertrain=job["powertrain"],
        heading_for=lambda profile: vdt_start_heading(model, scenario, wind, profile),
        aero_setup="flight_trim", kfds_available=True, receipt=None, wind_ned_mps=wind,
        wind_profile=job["wind"].get("profile", "steady"))
    try:
        return VdtFlight(native, catalog["site"], dict(model, mass_kg=native.model.mass), scenario, mode=mode)
    except Exception:
        native.close()
        raise


def sample_motion(peaks, state):
    """Keep raw extrema, including brief departures from upright flight before recovery."""
    values = state["roll_deg"], state["pitch_deg"], *state["vdt"]["rates_deg_s"]
    for key, value in zip(("roll_deg", "pitch_deg", "p_dps", "q_dps", "r_dps"), values, strict=True):
        if not isfinite(value):
            raise ValueError(f"Non-finite flight sample: {key}")
        peaks[key] = max(peaks.get(key, 0.), abs(value))
    if state.get("mission", {}).get("test_phase") == "depart_wait":
        # Both plants return height above the settled departure gear.
        height = state["altitude_m"]
        if not isfinite(height):
            raise ValueError("Non-finite flight sample: altitude_m")
        peaks["preflight_rise_m"] = max(peaks.get("preflight_rise_m", 0.), height)


def _actuator_limits(flight):
    """Outer envelope across this run's handling and recovery schedules."""
    controller = flight.runtime.controller
    transition = controller.transition
    handling = controller.handling(flight.mode)
    multiplier = max(1., transition.response_factor, controller.handling("sport")["tilt_rate_factor"],
                     handling["tilt_rate_factor"] * max(1., handling.get("return_tilt_rate_factor", 1.)))
    if transition.selected["reverse"] == "short_stop":
        multiplier *= max(1., transition.tuning["short_stop_tilt_factor"])
    return dict(rate_limit=controller.gains["tilt_rate_deg_s"] * multiplier,
                acceleration=controller.nacelles.acceleration,
                surface_rate=controller.profile.get("surface_motion", {}).get("rate_deg_s"))


def sample_actuators(peaks, state, previous, *, rate_limit, acceleration, surface_rate):
    """Check measured motion at publication times, including independent hinge reversals."""
    time, v = state["time_s"], state["vdt"]
    angles, targets, rates = v["tilt_from_vertical_deg"], v["tilt_target_from_vertical_deg"], v["tilt_rate_deg_s"]
    stops, actual, command = v["surface_limit_deg"], v["surface_deg"], v["surface_cmd_deg"]
    if (not len(angles) == len(targets) == len(rates) == 2 or not len(stops) == len(actual) == len(command) == 3
            or not all(map(isfinite, (time, *angles, *targets, *rates, *stops, *actual, *command)))
            or min(stops) <= 0):
        raise ValueError("Invalid actuator sample")

    def peak(key, value):
        peaks[key] = max(peaks.get(key, 0.), value)

    peak("tilt_deg", max(angles))
    peak("tilt_split_deg", abs(angles[0] - angles[1]))
    peak("tilt_rate_deg_s", max(map(abs, rates)))
    peak("tilt_stop_excess_deg", max(-min(angles), -min(targets), max(angles) - 90., max(targets) - 90.))
    peak("tilt_rate_excess_deg_s", peaks["tilt_rate_deg_s"] - rate_limit)
    peak("surface_stop_excess_deg", max(max(abs(a), abs(c)) - stop
                                        for a, c, stop in zip(actual, command, stops)))
    if previous is not None:
        prior_time, old, old_rates, old_surfaces = previous
        dt = time - prior_time
        if dt <= 0.:
            raise ValueError("Non-increasing actuator sample time")
        for angle, last, rate, last_rate in zip(angles, old, rates, old_rates):
            peak("tilt_accel_deg_s2", abs(rate - last_rate) / dt)
            # With right-endpoint integration, going backwards from the
            # measured final rate bounds the swept angle by a*dt²/2.
            peak("tilt_motion_excess_deg", abs(angle - last - rate * dt) - .5 * acceleration * dt * dt)
        peak("tilt_accel_excess_deg_s2", peaks["tilt_accel_deg_s2"] - acceleration)
        peak("surface_rate_deg_s", max(abs(x - y) for x, y in zip(actual, old_surfaces)) / dt)
        if surface_rate is not None:
            peak("surface_rate_excess_deg_s", peaks["surface_rate_deg_s"] - surface_rate)
    return time, tuple(angles), tuple(rates), tuple(actual)


def sample_voltage(previous, voltage):
    if voltage is None:
        return 0.
    if not isfinite(voltage):
        raise ValueError("Non-finite flight sample: voltage_v")
    return min(previous, voltage)


def verdict(row):
    """Keep the mission outcome in the record, but show the full acceptance result."""
    if row["outcome"] == "passed" and row["violations"]:
        return "failed"
    return row["outcome"]


def violations(metrics, *, parked_s, minimum_v, route=True, pad=True, peaks=None):
    # Compare the unrounded readings, before the report formats them for display.
    checks = {
        "building_clearance_m": lambda x: x >= CLEARANCE_M,
        "pad_overshoot_m": lambda x: 0 <= x < 5,
        "landing_pad_error_m": lambda x: 0 <= x < 1,
        "parked_pad_error_m": lambda x: 0 <= x < 1,
        "parked_s": lambda x: x >= 10. - 1e-6,
        "minimum_v": lambda x: x > 0,
    }
    if not route:
        del checks["building_clearance_m"], checks["pad_overshoot_m"]
    if not pad:
        del checks["parked_s"], checks["landing_pad_error_m"], checks["parked_pad_error_m"]
    readings = dict(metrics, parked_s=parked_s, minimum_v=minimum_v)
    if peaks is not None:
        # All automatic procedures in these suites require upright flight.
        for angle in ("roll_deg", "pitch_deg"):
            checks[angle] = lambda x: 0 <= x < 90.
            readings[angle] = peaks.get(angle)
        if "preflight_rise_m" in peaks:
            checks["preflight_rise_m"] = lambda x: 0 <= x < .2
            readings["preflight_rise_m"] = peaks["preflight_rise_m"]
    issues = [key for key, check in checks.items()
              if readings.get(key) is None or not isfinite(readings[key]) or not check(readings[key])]
    for key, signal in (("tilt_travel", "tilt_stop_excess_deg"), ("tilt_speed", "tilt_rate_excess_deg_s"),
                        ("tilt_acceleration", "tilt_accel_excess_deg_s2"), ("tilt_motion", "tilt_motion_excess_deg"),
                        ("surface_travel", "surface_stop_excess_deg"), ("surface_speed", "surface_rate_excess_deg_s")):
        if (peaks or {}).get(signal, 0.) > 1.e-6:
            issues.append(key)
    return issues


def fly(job):
    started = perf_counter()
    route = "plan" in job
    flight = (SHOP.flight(dict(job, root=str(ROOT), workspace=str(WORKSPACE)), job["plan"])
              if route else _handling_flight(job))
    try:
        if job.get("uniform_turbulence"):
            flight.runtime.wind_field.uniform = True
        record = FlightRecord(flight.profile["mass_kg"])
        flight.step(STEP_S)
        flight.action("takeoff")
        minimum_v = float("inf")
        peaks = {}
        limits = _actuator_limits(flight)
        previous = None
        while True:
            state = flight.step(STEP_S)
            sample_motion(peaks, state)
            previous = sample_actuators(peaks, state, previous, **limits)
            record.sample(state)
            minimum_v = sample_voltage(minimum_v, state["vdt"]["battery"]["voltage_v"])
            if state["mission"]["test_phase"] in ("complete", "failed") or state["time_s"] >= MAX_FLIGHT_S:
                break
        result = record.result(state)
        relabel_power_limit(result)
        parked_s = max((s["end_s"] - s["start_s"] for s in record.stages if s["id"] == "arrive_wait"), default=0.)
        issues = violations(flight.metrics, parked_s=parked_s, minimum_v=minimum_v,
                            route=route, pad=flight.seoul_operation, peaks=peaks)
        if state["vdt"]["powertrain"] != job["powertrain"] or not state["grounded"]:
            issues.append("powertrain_or_ground_contact")
        digest = sha256(json.dumps(record.rows, allow_nan=False, separators=(",", ":")).encode()).hexdigest()
        return dict(case_summary(result, perf_counter() - started), dynamics=flight.dynamics.reference(),
                    minimum_v=minimum_v, parked_s=parked_s, readings=flight.metrics, peaks=peaks, actuator_limits=limits,
                    violations=issues, sha256=digest)
    finally:
        flight.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--powertrain", choices=POWERTRAINS, default="python")
    parser.add_argument("--suite", choices=("route", "handling"), default="route")
    parser.add_argument("--model", choices=TEST_DESTINATIONS)
    destinations = sorted({d for routes in TEST_DESTINATIONS.values() for d in routes})
    parser.add_argument("--destination", action="append", choices=destinations,
                        help="Fly each selected route condition to this destination. Repeat to compare destinations.")
    parser.add_argument("--case", action="append", help="Exact case label within the selected suite. Repeat to combine.")
    parser.add_argument("--seed", type=int, action="append", help="Turbulence seed. Repeat to vary only turbulent flights.")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--uniform-turbulence", action="store_true",
                        help="Apply the same seeded wind down to the pad, without the surface layer")
    options = parser.parse_args()
    seeds = options.seed or [0]
    if options.destination and options.suite != "route":
        parser.error("--destination requires the route suite")
    cases = list(flight_cases(options.powertrain, seeds[0], extra_seeds=seeds[1:], destinations=options.destination or ())
                 if options.suite == "route"
                 else handling_cases(options.powertrain))
    jobs = [job for job in cases
            if (not options.model or job["model"] == options.model) and (not options.case or job["label"] in options.case)]
    if options.uniform_turbulence:
        if any(job["wind"].get("kind") != "turbulence" for job in jobs):
            parser.error("--uniform-turbulence needs turbulent cases only, e.g. --case severe_w9")
        for job in jobs:
            job["uniform_turbulence"] = True
    if options.destination and set(options.destination) - {job["destination"] for job in jobs}:
        parser.error("No selected condition supports every requested destination. Check --model and --case.")
    if not jobs or options.workers < 1 or set(options.case or ()) - {job["label"] for job in jobs}:
        parser.error("Check worker count and case labels. Choose from " + ", ".join(sorted({c["label"] for c in cases})))
    if options.powertrain == "kfds":
        from communication.python.vdt_kfds import available
        if not available():
            parser.error("The local KFDS binding is unavailable.")
    log = RunLogger(WORKSPACE, "verify_vehicle_twin_dynamics", vars(options))
    print(log.run_dir, flush=True)
    results = []
    try:
        with ProcessPoolExecutor(max_workers=min(options.workers, len(jobs)), mp_context=get_context("spawn")) as pool:
            submitted = {pool.submit(fly, job): job for job in jobs}
            for future in as_completed(submitted):
                job = submitted[future]
                try:
                    row = dict(job, **future.result())
                except Exception as error:
                    row = dict(job, outcome="error", failure=str(error), violations=["execution"])
                results.append(row)
                log.log("flight_result", job["label"], data=row)
                detail = f"seed={job['wind']['seed']}" if job["wind"].get("kind") == "turbulence" else ""
                if options.destination:
                    detail = f"{job['destination']} {detail}".rstrip()
                print(job["model"], job["label"], verdict(row), row.get("failure") or "", row["violations"], detail,
                      flush=True)
        results.sort(key=lambda r: (r["model"], r["label"], r.get("destination", ""), r["wind"].get("seed", 0)))
        reference = {r["label"]: r for r in results if r["model"] == "kp2a_v04" and "sha256" in r}
        if ("default" in reference and "VP004" in reference
                and reference["default"]["sha256"] != reference["VP004"]["sha256"]):
            reference["VP004"]["violations"].append("repeatability")
        passed = sum(verdict(row) == "passed" for row in results)
        summary = dict(passed=passed, total=len(jobs), flights=results)
        (log.run_dir / "flight_matrix.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
    except BaseException as error:
        log.finish("failed", str(error))
        raise
    log.finish("completed" if passed == len(jobs) else "failed")
    print(f"{passed}/{len(jobs)} passed. {log.run_dir}", flush=True)
    return int(passed != len(jobs))


if __name__ == "__main__":
    sys.exit(main())
