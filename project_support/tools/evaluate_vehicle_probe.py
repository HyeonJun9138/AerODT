"""Recreate acceptance reports and plots exclusively from RunRecorder tick logs."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "project_support/tests/validation/front_tiltrotor_acceptance.json"


def load_ticks(run: Path) -> list[dict]:
    rows = []
    with (run / "events.jsonl").open(encoding="utf-8") as stream:
        for line in stream:
            event = json.loads(line)
            if event["event"] == "tick":
                rows.append(json.loads(event["message"]))
    if not rows:
        raise ValueError("No native tick observations in run")
    if any(b["t_s"] <= a["t_s"] for a, b in zip(rows, rows[1:])):
        raise ValueError("Tick times must increase strictly")
    return rows


def step_metrics(times, values, initial, target, criteria, contract):
    amplitude = target - initial
    if amplitude == 0 or not all(math.isfinite(x) for x in values):
        raise ValueError("A finite nonzero step is required")
    overshoot = max(0., max((x - target) / amplitude * 100 for x in values))
    band = abs(amplitude) * contract["settling_fraction"]
    last_bad = max((i for i, x in enumerate(values) if abs(x - target) > band), default=-1)
    settled = last_bad + 1
    settling = None
    if settled < len(times) and times[-1] - times[settled] >= contract["settling_hold_s"]:
        settling = times[settled] - contract["step_command_time_s"]
    return {"overshoot_percent": overshoot, "settling_time_s": settling,
            "final_error": abs(values[-1] - target),
            "pass": overshoot <= criteria["overshoot_percent"] and settling is not None
                    and settling <= criteria["settling_time_s"]}


def evaluate(run: Path, plots: bool = True):
    manifest = json.loads((run / "manifest.json").read_text(encoding="utf-8"))
    metadata = manifest['metadata']
    scenario = metadata["scenario"]
    contract = json.loads(CONTRACT.read_text(encoding="utf-8"))
    all_rows = load_ticks(run)
    rows = [r for r in all_rows if r["t_s"] >= contract["step_command_time_s"]]
    times = [r["t_s"] for r in rows]
    is_transition = "transition" in scenario or scenario in ('abrupt_reverse', 'cruise_turn')
    if is_transition:
        limits = contract["transition"]
        tilt = [max((math.degrees(t["actual_rad"]) for t in r["tilts"].values()), default=0.) for r in rows]
        entries = sum(b["mode"] > a["mode"] for a, b in zip(rows, rows[1:]))
        exits = sum(b["mode"] < a["mode"] for a, b in zip(rows, rows[1:]))
        max_height = max(abs(-r["position_ned_m"][2] - r["goal_height_m"]) for r in rows)
        last = rows[-1]
        final_height = abs(-last["position_ned_m"][2] - last["goal_height_m"])
        final_speed = math.hypot(last["velocity_ned_mps"][0]-last["goal_vn_mps"],
                                 last["velocity_ned_mps"][1]-last["goal_ve_mps"])
        longest = elapsed = 0.
        for a, b, angle in zip(rows, rows[1:], tilt[1:]):
            elapsed = elapsed + b["t_s"]-a["t_s"] if angle >= limits["full_tilt_min_deg"] else 0.
            longest = max(longest, elapsed)
        basic = max_height <= limits["max_altitude_error_m"] and final_height <= limits["final_altitude_error_m"] \
            and final_speed <= limits["final_velocity_error_mps"] and tilt[-1] <= limits["return_tilt_max_deg"]
        full = longest >= limits["full_tilt_hold_s"] and entries == 1 and exits == 1
        partial = scenario == "partial_transition" and max(tilt) >= 44 and entries == 0 and exits == 0
        result = {"max_altitude_error_m": max_height, "final_altitude_error_m": final_height,
                  "final_velocity_error_mps": final_speed, "maximum_tilt_deg": max(tilt),
                  "final_tilt_deg": tilt[-1], "full_tilt_hold_s": longest,
                  "mode_entries": entries, "mode_exits": exits,
                  "classification": "full_transition" if full else "partial_tilt_only",
                  "pass": basic and (full or partial)}
    else:
        axes = {"velocity_x": (0, 5), "north_negative": (0, -5),
                "velocity_y": (1, 2), "east_negative": (1, -2)}
        if scenario == "altitude":
            initial, target = 150, 160
            values = [-r["position_ned_m"][2] for r in rows]
            criteria = contract["altitude"]
        elif scenario in axes:
            axis, target = axes[scenario]; initial = 0
            values = [r["velocity_ned_mps"][axis] for r in rows]
            criteria = contract["velocity_yaw"]
        else:
            initial, target = 0, -10 if scenario == "yaw_negative" else 10
            values = [math.degrees(r["rpy_rad"][2]) for r in rows]
            criteria = contract["velocity_yaw"]
        result = step_metrics(times, values, initial, target, criteria, contract)
    saturation = {}
    for name in all_rows[0]["commands"]:
        if "tilt" in name:
            continue
        rotor = name.startswith("Prop_")
        rotor_min = float(metadata.get('minimum_rotor_output',0))
        for side, bound in (("lower", rotor_min if rotor else -1), ("upper", 1)):
            seconds = sum(b["t_s"]-a["t_s"] for a,b in zip(all_rows, all_rows[1:])
                          if abs(b["commands"][name]-bound) <= 1e-6)
            saturation[f"{name}:{side}_s"] = seconds
    result.update({"scenario": scenario, "contract_sha256": hashlib.sha256(CONTRACT.read_bytes()).hexdigest(),
                   "samples": len(all_rows), "saturation": saturation,
                   "max_allocation_force_residual_n": max((math.sqrt(sum(x*x for x in r["force_residual_n"])) for r in all_rows if 'force_residual_n' in r),default=None),
                   "max_allocation_moment_residual_nm": max((math.sqrt(sum(x*x for x in r["moment_residual_nm"])) for r in all_rows if 'moment_residual_nm' in r),default=None),
                   "max_model_trim_force_error_n": max((math.sqrt(sum(x*x for x in r['model_trim_force_error_n'])) for r in all_rows if 'model_trim_force_error_n' in r),default=None),
                   "allocation_nonconverged_ticks": sum(not r['allocation_converged'] for r in all_rows if 'allocation_converged' in r) if any('allocation_converged' in r for r in all_rows) else None})
    expected_duration = 320 if scenario == 'cruise_turn' else 220 if is_transition else 90
    result['execution_complete'] = manifest['status']=='passed' and abs(all_rows[-1]['t_s']-expected_duration)<.005
    result['pass'] = result['pass'] and result['execution_complete'] and result['allocation_nonconverged_ticks'] in (None,0)
    (run / "acceptance.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    if plots:
        plot_rows(all_rows, run, scenario, metadata.get('package','UAM'))
    return result


def plot_rows(rows, run, scenario, vehicle='UAM'):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    stride = max(1, len(rows)//5000)
    rows = rows[::stride]
    t = [r["t_s"] for r in rows]
    fig, axes = plt.subplots(3, 2, figsize=(13, 10), sharex=True, layout="constrained")
    for axis, title, actual, goal in (
        (axes[0,0], "Altitude (m)", [-r["position_ned_m"][2] for r in rows], [r["goal_height_m"] for r in rows]),
        (axes[0,1], "North velocity (m/s)", [r["velocity_ned_mps"][0] for r in rows], [r["goal_vn_mps"] for r in rows]),
        (axes[1,0], "East velocity (m/s)", [r["velocity_ned_mps"][1] for r in rows], [r["goal_ve_mps"] for r in rows]),
        (axes[1,1], "Yaw (deg)", [math.degrees(r["rpy_rad"][2]) for r in rows], [r["goal_yaw_deg"] for r in rows]),
        (axes[2,0], "Roll (deg)", [math.degrees(r["rpy_rad"][0]) for r in rows], [math.degrees(r.get("trim_rpy_rad",[0,0,0])[0]) for r in rows]),
        (axes[2,1], "Pitch (deg)", [math.degrees(r["rpy_rad"][1]) for r in rows], [math.degrees(r.get("trim_rpy_rad",[0,0,0])[1]) for r in rows])):
        axis.plot(t,actual,label="actual"); axis.plot(t,goal,"--",label="command / trim")
        axis.ticklabel_format(axis='y',useOffset=False,style='plain')
        if max(actual+goal)-min(actual+goal)<.001:
            center=sum(actual+goal)/len(actual+goal);axis.set_ylim(center-.05,center+.05)
        axis.set_title(title); axis.grid(alpha=.25); axis.legend(fontsize=8); axis.set_xlabel("Time (s)")
    fig.suptitle(f"{vehicle} | {scenario} | native observations")
    fig.savefig(run/"response.png", dpi=150); plt.close(fig)
    fig, axes = plt.subplots(4,1,figsize=(13,12),sharex=True,layout="constrained")
    for name in rows[0]["rotors"]:
        axes[0].plot(t,[r["rotors"][name]["thrust_n"] for r in rows],label=name.replace("_actuator",""))
    for name in rows[0]["tilts"]:
        axes[1].plot(t,[math.degrees(r["tilts"][name]["actual_rad"]) for r in rows],label=name+" actual")
        axes[1].plot(t,[90*r["tilts"][name]["command"] for r in rows],"--",label=name+" command")
    if 'wing_lift_n' in rows[0]:axes[2].plot(t,[r["wing_lift_n"] for r in rows],label="wing lift N")
    axes[2].plot(t,[r["rotor_wrench_moment_body_nm"][1] for r in rows],label="rotor pitch moment Nm")
    if 'moment_residual_nm' in rows[0]:axes[2].plot(t,[r["moment_residual_nm"][1] for r in rows],label="allocation pitch residual Nm")
    if 'model_trim_force_error_n' in rows[0]:axes[2].plot(t,[math.sqrt(sum(v*v for v in r['model_trim_force_error_n'])) for r in rows],label='model trim force error N (not allocation residual)')
    for name in rows[0]["commands"]:
        if "tilt" not in name: axes[3].plot(t,[r["commands"][name] for r in rows],label=name)
    for axis,title in zip(axes,("Rotor thrust (N)","Rotor tilt (deg)","Available force and moment diagnostics (N / Nm)","Bounded actuator commands")):
        axis.set_title(title); axis.legend(fontsize=7,loc="upper right",ncol=2); axis.grid(alpha=.25)
    axes[-1].set_xlabel("Time (s)"); fig.savefig(run/"actuators.png",dpi=150); plt.close(fig)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs",nargs="+",type=Path)
    parser.add_argument("--no-plots",action="store_true")
    args=parser.parse_args()
    results=[]
    for run in args.runs:
        result=evaluate(run,not args.no_plots); results.append(result)
        print(json.dumps({"run":str(run),**{k:v for k,v in result.items() if k!="saturation"}},ensure_ascii=False))
    return 0 if all(r["pass"] for r in results) else 1


if __name__=="__main__":
    raise SystemExit(main())
