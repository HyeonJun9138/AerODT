"""Portable physics/SDK validation; preserve every run, including failures."""
import argparse
import json
import math
from pathlib import Path
import sys
ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "examples"), str(ROOT / "python")]
from fly_route import run as route
from manual_flight import run as manual
from kp2a import ManualFlight, create_pilot


def identity(rows):
    count = 0
    for row in rows:
        o = row["actuator_observation"]
        assert (o["package_id"], o["package_version"], o["controller_id"], o["mass_kg"]) == (
            "front_tiltrotor_uam", "0.2.0", "front-tiltrotor-wrench-v3", 1600)
        assert len(o["rotors"]) == 4 and len(o["tilts"]) == 2
        for key in ("Prop_RL_actuator", "Prop_RR_actuator"):
            assert o["rotors"][key]["tilt_actual_rad"] == 0
        if row["state"]["tilt_mean_deg"] > 85:
            # Rear vertical rotors remain active in cruise.
            assert all(o["rotors"][k]["thrust_n"] > 0 for k in ("Prop_RL_actuator", "Prop_RR_actuator"))
            count += 1
    assert count > 10, "full-tilt observations required"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--include-operator-speed", action="store_true")
    args = parser.parse_args()
    out = ROOT / "validation"
    out.mkdir(exist_ok=True)
    result = {"status": "running", "environment": sys.platform, "model": "front_tiltrotor_uam/0.2.0"}
    try:
        result["automatic_route"], route_rows, route_dir = route()
        identity(route_rows)
        result["manual"], rows, manual_dir = manual()
        identity(rows)
        result["raw_logs"] = [route_dir.relative_to(ROOT).as_posix(), manual_dir.relative_to(ROOT).as_posix()]
        if args.include_operator_speed:
            result["operator_130kt"], high_rows, high_dir = manual(130 * .514444)
            identity(high_rows)
            result["raw_logs"].append(high_dir.relative_to(ROOT).as_posix())
        # Input is passed through to the established controller; 90 is not a demonstrated envelope.
        with ManualFlight(operating_speed_mps=90) as m:
            m.step(.1)
            assert m.actuator_observation()["manual_operating_speed_mps"] == 90
        result["operator_90mps_passthrough_only"] = True
        points = [(0, 0, -30, 2, 0, 2), (200, 0, -30, 8, 0, 8), (200, 0, 0, 2, 0, 2)]
        a, b = create_pilot(points), create_pilot(points)
        try:
            for _ in range(20):
                av = a.advance(.5)
                b.advance(.25)
                bv = b.advance(.25)
                assert max(abs(x-y) for x, y in zip(av, bv)) < 1e-9
        finally:
            a.close()
            b.close()
        result["independent_handles_and_step_partition"] = True
        # Native observations drive the visual sample; no artificial tilt animation.
        (out / "replay.json").write_text(json.dumps(rows, separators=(",", ":")), encoding="utf-8")
        result["flight_failures"] = [
            {"case": case, "criterion": name, "passed": False,
             "reverse_max_altitude_error_m": result[case]["reverse_max_altitude_error_m"],
             "limit_m": 5 if name == "reverse_transition_altitude_5m" else None}
            for case in ("manual", "operator_130kt") if case in result
            for name, passed in result[case]["checks"].items() if not passed]
        result["portability_execution_passed"] = True
        result["flight_acceptance_passed"] = not result["flight_failures"]
        result["status"] = "completed_with_flight_failures" if result["flight_failures"] else "passed"
    except BaseException as exc:
        result.update(status="failed", error=str(exc))
        raise
    finally:
        (out / "result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(json.dumps(result, indent=2), flush=True)
    return 0 if result["flight_acceptance_passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
