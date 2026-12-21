"""Keep the VoloCity package current: its rotor layout from the shared spec and the numbers that follow from it.

    python project_support/tools/volocity_package.py            # write airframe.json ("rotors.layout", "derived")
    python project_support/tools/volocity_package.py --check    # exit 1 if airframe.json is not current

The rotor positions belong to the 3D branch, which writes them into the shared spec
(`data/workspace/logs/runs/20261214-volocity/volocity_spec.json`, `rotors`). Until it does, the package keeps the
spec's approximate layout. An entry of the spec is `{"id", "x_m", "y_m", "z_m", "spin"}` (or `"xyz_m": [x, y, z]`)
in the aircraft frame: origin on the ground below the centre of the rotor rim, x forward, y right, z up, metres;
`spin` is "cw" or "ccw" seen from above. `diameter_m` and `cant_deg` (with `cant_toward_deg`) are optional.

"derived" is what `digital_twin.dynamics.multirotor.airframe.Airframe.derived()` works out from the rest of the
package (mass, centre of gravity, inertia, hover and top rotor speeds, thrust to weight, battery energy). The tests
check it is current, so an edit of the inputs without running this tool is caught.
"""

import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from digital_twin.dynamics.multirotor.airframe import PACKAGES, build  # noqa: E402

PACKAGE = PACKAGES / "volocity"
SPEC = ROOT / "data/workspace/logs/runs/20261214-volocity/volocity_spec.json"
AIRCRAFT_FRAME = (None, "", "aircraft")


def compact(value, indent=0, width=150):
    """JSON with every object or list that fits on one line kept on one line."""
    flat = json.dumps(value, ensure_ascii=False)
    if len(flat) + indent <= width or not isinstance(value, (dict, list)) or not value:
        return flat
    pad = " " * (indent + 2)
    if isinstance(value, dict):
        items = [f"{pad}{json.dumps(k, ensure_ascii=False)}: {compact(v, indent + 2, width)}" for k, v in value.items()]
        return "{\n" + ",\n".join(items) + "\n" + " " * indent + "}"
    items = [pad + compact(v, indent + 2, width) for v in value]
    return "[\n" + ",\n".join(items) + "\n" + " " * indent + "]"


def spec_layout(spec, diameter):
    """The spec's rotors as package layout entries, or None while the spec has none."""
    rotors = spec.get("rotors") or []
    if not rotors:
        return None
    if spec.get("rotor_frame") not in AIRCRAFT_FRAME:
        raise SystemExit(f"공용 스펙의 rotor_frame '{spec['rotor_frame']}'은 기체 기준 좌표로 바꾸는 규칙이 없습니다. "
                         "x 앞, y 오른쪽, z 위, 원점은 림 중심 아래 지면으로 적어 주세요.")
    out = []
    for i, item in enumerate(rotors):
        x, y, z = item["xyz_m"] if "xyz_m" in item else (item["x_m"], item["y_m"], item["z_m"])
        spin = str(item.get("spin", item.get("direction", ""))).lower().replace("clockwise", "cw")
        spin = {"counter-cw": "ccw", "counter_cw": "ccw", "anticw": "ccw"}.get(spin, spin)
        if spin not in ("cw", "ccw"):
            raise SystemExit(f"로터 {i + 1}의 회전 방향을 'cw' 또는 'ccw'로 적어 주세요.")
        if abs(float(item.get("diameter_m", diameter)) - diameter) > 1e-6:
            raise SystemExit(f"로터 {i + 1}의 지름이 패키지의 {diameter} m와 다릅니다.")
        entry = {"id": str(item.get("id", f"R{i + 1:02d}")), "x_m": round(float(x), 4), "y_m": round(float(y), 4),
                 "z_m": round(float(z), 4), "spin": spin}
        for key in ("cant_deg", "cant_toward_deg"):
            if key in item:
                entry[key] = float(item[key])
        out.append(entry)
    return out


def current(data, profile, spec):
    """airframe.json as this tool would write it."""
    data = json.loads(json.dumps(data))
    layout = spec_layout(spec, data["rotors"]["diameter_m"])
    if layout is not None:
        data["rotors"]["layout"] = layout
        data["rotors"]["source"] = "spec rotors: " + str(spec.get("rotor_layout_status", ""))
    spins = [item["spin"] for item in data["rotors"]["layout"]]
    if len(spins) != spec["geometry"]["rotor_count"] or spins.count("cw") != spins.count("ccw"):
        raise SystemExit("로터 수와 회전 방향(시계, 반시계 같은 수)을 확인하세요.")
    data.pop("derived", None)
    data["derived"] = build(data, profile, PACKAGE).derived()
    return compact(data) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="exit 1 if airframe.json is not current")
    args = parser.parse_args()
    path = PACKAGE / "airframe.json"
    text = path.read_text(encoding="utf-8")
    wanted = current(json.loads(text), json.loads((PACKAGE / "profile.json").read_text(encoding="utf-8")),
                     json.loads(SPEC.read_text(encoding="utf-8")))
    if args.check:
        if wanted != text:
            print("airframe.json이 최신이 아닙니다. project_support/tools/volocity_package.py를 실행하세요.")
            return 1
        print("airframe.json 최신")
        return 0
    if wanted != text:
        with open(path, "w", encoding="utf-8", newline="") as f:
            f.write(wanted)
        print("airframe.json 갱신")
    else:
        print("airframe.json 그대로")
    print(json.dumps(json.loads(wanted)["derived"], ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
