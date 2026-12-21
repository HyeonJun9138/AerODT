"""Run a standalone physical mission. No AeroDT server or pip dependencies."""
import argparse
import json
import math
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from kp2a import create_pilot, pilot_state
from kp2a.run_logger import RunLogger

BUNDLE = Path(__file__).resolve().parents[1]


def run(speed=40, timeout=900, workspace=None):
    # A straight demonstration route, not an exported production flight plan.
    points = [(0, 0, -60, 2, 0, 2), (1500, 0, -60, speed, 1, 40),
              (4500, 0, -60, speed, 1, 40), (6000, 0, -60, speed, 1, 40),
              (7000, 0, -60, 15, 0, 15), (7000, 0, 0, 2, 0, 1.5)]
    logger = RunLogger(workspace or BUNDLE / "data/workspace", "portable_route",
                       {"speed_mps": speed, "waypoints": points, "model": "front_tiltrotor_uam/0.2.0"})
    pilot = create_pilot(points)
    rows = []
    try:
        while len(rows) * .5 < timeout:
            state = pilot_state(pilot.advance(.5))
            observation = pilot.actuator_observation()
            if not all(math.isfinite(v) for v in state.values()):
                raise RuntimeError("non-finite state")
            row = {"state": state, "actuator_observation": observation,
                   "guidance": pilot.guidance_status(), "command_speed_mps": speed}
            logger.log("observation", "native route flight", data=row)
            rows.append(row)
            if state["complete"]:
                break
        result = {"completed": bool(state["complete"]), "grounded": bool(state["grounded"]),
                  "elapsed_s": state["time_s"],
                  "destination_horizontal_error_m": math.hypot(state["north_m"] - 7000, state["east_m"]),
                  "max_tilt_deg": max(r["state"]["tilt_mean_deg"] for r in rows),
                  "max_speed_mps": max(r["state"]["speed_mps"] for r in rows)}
        passed = result["completed"] and result["grounded"] and result["destination_horizontal_error_m"] < 2
        (logger.run_dir / "result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        logger.finish("passed" if passed else "failed")
        if not passed:
            raise RuntimeError(f"Mission incomplete: {result}")
        return result, rows, logger.run_dir
    except BaseException as exc:
        logger.finish("failed", str(exc))
        raise
    finally:
        pilot.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--speed-mps", type=float, default=40,
                        help="operator cruise demand, not clipped to the demonstration speed")
    parser.add_argument("--timeout", type=float, default=900)
    args = parser.parse_args()
    result, _, directory = run(args.speed_mps, args.timeout)
    print(json.dumps(result, indent=2))
    print("Raw log:", directory)
