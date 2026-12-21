"""Regenerate vector response plots from RunLogger events (Python stdlib only)."""
import argparse
import html
import json
import math
from pathlib import Path


def render(log, output):
    rows = [e["data"] for line in log.read_text(encoding="utf-8").splitlines()
            if (e := json.loads(line)).get("event") == "observation"]
    series = [
        ("Altitude above start [m]", [("actual", [-r["state"]["down_m"] for r in rows])]),
        ("Horizontal speed [m/s]", [("actual", [math.hypot(r["state"]["vn_mps"], r["state"]["ve_mps"]) for r in rows]),
            ("command (cruise only)", [r["actuator_observation"].get("commanded_speed_mps", r.get("command_speed_mps", 0)) for r in rows])]),
        ("Front tilt [deg]", [(label, [math.degrees(r["actuator_observation"]["tilts"][key][field]
                    * math.pi / 2 if field == "command" else r["actuator_observation"]["tilts"][key][field]) for r in rows])
                    for label, key, field in (("FL actual", "Prop_FL_tilt_actuator", "actual_rad"),
                                             ("FR actual", "Prop_FR_tilt_actuator", "actual_rad"),
                                             ("FL requested", "Prop_FL_tilt_actuator", "command"))]),
        ("Rotor thrust [N]", [(name, [r["actuator_observation"]["rotors"][name]["thrust_n"] for r in rows])
                              for name in ("Prop_FL_actuator", "Prop_FR_actuator", "Prop_RL_actuator", "Prop_RR_actuator")]),
        ("Body attitude [deg]", [(name, [r["state"][name + "_deg"] for r in rows]) for name in ("pitch", "roll", "yaw")]),
    ]
    colors = ["#007c91", "#cf5c24", "#6955ba", "#3e834b"]
    times = [r["state"]["time_s"] for r in rows]
    end = max(times)
    elements = ['<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1240" viewBox="0 0 1200 1240">',
                '<rect width="1200" height="1240" fill="white"/>',
                '<g font-family="Arial,sans-serif" font-size="14" fill="#18323d">',
                '<text x="65" y="30" font-size="21">KP2A front tilt / 1,600 kg — recorded physical response</text>']
    for index, (title, traces) in enumerate(series):
        top = 65 + index * 230
        low = min(0, min(min(v) for _, v in traces))
        high = max(max(v) for _, v in traces)
        if high - low < 1:
            high = low + 1
        high += (high - low) * .05
        elements.append(f'<text x="65" y="{top}">{html.escape(title)}</text>')
        for k in range(5):
            y = top + 20 + k * 38
            value = high - (high - low) * k / 4
            elements.append(f'<path d="M65 {y}H1150" stroke="#dbe3e7"/><text x="5" y="{y+5}">{value:.1f}</text>')
        for k, (name, values) in enumerate(traces):
            points = " ".join(f"{65 + t/end*1085:.2f},{top+20+(high-v)/(high-low)*152:.2f}" for t, v in zip(times, values))
            elements.append(f'<polyline points="{points}" fill="none" stroke="{colors[k]}" stroke-width="1.7"/>')
            elements.append(f'<text x="{65+k*260}" y="{top+205}" fill="{colors[k]}">{html.escape(name)}</text>')
        for k in range(6):
            elements.append(f'<text x="{65+k*217}" y="{top+190}">{end*k/5:.0f}s</text>')
    elements.append("</g></svg>")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text("\n".join(elements), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("events", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    render(args.events, args.output)
