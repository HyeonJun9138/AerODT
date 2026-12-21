"""Existing manual controller: vertical lift, hover, cruise, AP, reverse and land."""
import argparse
import json
import math
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from kp2a import ManualFlight, manual_state
from kp2a.run_logger import RunLogger

BUNDLE = Path(__file__).resolve().parents[1]


def run(speed=40, workspace=None):
    logger = RunLogger(workspace or BUNDLE / "data/workspace", "portable_manual",
                       {"operating_speed_mps": speed, "model": "front_tiltrotor_uam/0.2.0"})
    rows = []
    with ManualFlight(operating_speed_mps=speed) as flight:
        def fly(stage, seconds, **command):
            phase = []
            for i in range(round(seconds * 10)):
                state = manual_state(flight.step(steps=25, **command))
                if not all(math.isfinite(v) for v in state.values()):
                    raise RuntimeError("non-finite manual state")
                phase.append(state)
                if i % 5 == 0:
                    row = {"state": state, "stage": stage, "command": command,
                           "actuator_observation": flight.actuator_observation()}
                    rows.append(row)
                    logger.log("observation", "native manual flight", data=row)
            return phase
        try:
            fly("ground", 3, throttle=.1)
            lifted = fly("lift", 45, throttle=.13)[-1]
            held = fly("hover", 20, throttle=.1)
            cruise = fly("cruise", 200, throttle=1, wing=True)
            last = cruise[-1]
            flight.guidance(True, heading=last["yaw_deg"], down=last["down_m"], speed=speed)
            assisted = fly("autopilot", 25, throttle=1, wing=True)
            flight.guidance(False)
            reverse = fly("reverse", 110, throttle=.1)
            returned = reverse[-1]
            landed = fly("land", 65, throttle=.07)[-1]
            fly("cutoff", 8, throttle=0)
            result = {
                "operating_speed_mps": speed,
                "hover_max_altitude_error_m": max(abs(s["down_m"] - lifted["down_m"]) for s in held),
                "cruise_last_20s_max_speed_error_mps": max(
                    abs(math.hypot(s["vn_mps"], s["ve_mps"]) - speed) for s in cruise[-200:]),
                "transition_max_altitude_error_m": max(abs(s["down_m"] - held[-1]["down_m"]) for s in cruise),
                "cruise_tilt_deg": last["tilt_mean_deg"],
                "ap_max_altitude_error_m": max(abs(s["down_m"] - last["down_m"]) for s in assisted),
                "returned_speed_mps": math.hypot(returned["vn_mps"], returned["ve_mps"]),
                "returned_tilt_deg": returned["tilt_mean_deg"],
                "return_altitude_error_m": abs(returned["down_m"] - assisted[-1]["down_m"]),
                "reverse_max_altitude_error_m": max(abs(s["down_m"] - assisted[-1]["down_m"]) for s in reverse),
                "reverse_min_altitude_m": min(-s["down_m"] for s in reverse),
                "reverse_max_descent_mps": max(s["vd_mps"] for s in reverse),
                "landed": bool(landed["grounded"]),
                "final_collective": flight.collective(),
            }
            checks = {
                "hover": result["hover_max_altitude_error_m"] < 1,
                "speed": result["cruise_last_20s_max_speed_error_mps"] <= .25,
                "full_tilt": result["cruise_tilt_deg"] > 85,
                "transition_altitude": result["transition_max_altitude_error_m"] <= 5,
                "reverse_transition_altitude_5m": result["reverse_max_altitude_error_m"] <= 5,
                "autopilot_altitude": result["ap_max_altitude_error_m"] < 1,
                "reverse": result["returned_speed_mps"] < .25 and result["returned_tilt_deg"] < 1,
                "return_altitude": result["return_altitude_error_m"] < 1,
                "landing_and_cutoff": result["landed"] and result["final_collective"] == 0,
            }
            result["checks"] = checks
            result["acceptance_passed"] = all(checks.values())
            (logger.run_dir / "result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
            passed = all(checks.values())
            logger.finish("passed" if passed else "failed",
                          None if passed else "Flight acceptance criteria failed: " +
                          ", ".join(k for k, v in checks.items() if not v))
            # Return evidence even for failed acceptance; callers must inspect it.
            # Do not turn a recovered final altitude into a transient-altitude pass.
            return result, rows, logger.run_dir
        except BaseException as exc:
            logger.finish("failed", str(exc))
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--speed-mps", type=float, default=40)
    args = parser.parse_args()
    result, _, directory = run(args.speed_mps)
    print(json.dumps(result, indent=2))
    print("Raw log:", directory)
    raise SystemExit(0 if result["acceptance_passed"] else 2)
