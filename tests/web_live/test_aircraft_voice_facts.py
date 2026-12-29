"""The operations map's facts of an aircraft's sound (visualization/web/aircraft_voice.js) are the flight catalogue's."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from solutions.aam.flight_simulation.mission.aam_practice import practice_models

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_one_type_has_one_set_of_sound_facts():
    script = f"import {{AIRCRAFT_PLANS}} from {json.dumps((ROOT / 'visualization/web/aircraft_voice.js').as_uri())};console.log(JSON.stringify(AIRCRAFT_PLANS))"
    answer = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, encoding="utf-8", check=True, timeout=60)
    plans, seen = json.loads(answer.stdout), set()
    for model in practice_models(ROOT):
        plan = plans[model["id"]]
        seen.add(model["id"])
        assert plan["rotors"] == len(model["propellers"])
        for key in ("mass_kg", "span_m", "rotor_blades", "rotor_diameter_m", "cruise_speed_mps"):
            assert plan.get(key) == pytest.approx(model.get(key), rel=1e-3) if key in plan else key == "cruise_speed_mps" or key not in model, (model["id"], key)
        if "hover_rpm" in model:
            assert plan["hover_rpm"] == pytest.approx(model["hover_rpm"], rel=1e-3)
        tilting = ((model.get("aam_rotors") or {}).get("tilt") or {}).get("nodes") or []
        propellers = {part["node"] for part in model["propellers"]}
        # A rig names its hinges, or the propellers among the parts that tilt.
        assert plan["tilting"] == (len(propellers & {str(node) for node in tilting if isinstance(node, str)}) or len(tilting)), model["id"]
    assert seen == set(plans) - {"kp2a_skid"}
