"""KP-2 on its wheels (2026-12-03 user request: the landing's rotor speeds and sound, the gear at touchdown and lift-off).

After a touchdown the collective comes down onto the gear, the rotors run at ground idle for a spell and then stop
(vdt_controller.py GROUND_*); a flight that starts parked starts with them still. Each of the four contacts reports how
far its spring is pressed and that against its parked compression (vdt_kp2.py gear_compression_m, gear_load).
"""
from pathlib import Path
from statistics import mean

import pytest

from communication.python.vdt_control import VdtSimpleFlight
from digital_twin.runtime.vdt_kp2 import Kp2Runtime
from digital_twin.simulation.control.simple_flight.vdt_controller import GROUND_IDLE_S, GROUND_IDLE_SHARE, GROUND_LOWER_S
from user_application.drone_mission.vdt_flight import VdtFlight, vdt_catalog, vdt_start_heading

ROOT = Path(__file__).resolve().parents[3]
CATALOG = vdt_catalog(ROOT / "data/simulation/drone/gwangnaru_rotor.json",
                      ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian")
STEP = 0.04


def free_flight(model_id):
    model = next(m for m in CATALOG["models"] if m["id"] == model_id)
    mission = next(m for m in CATALOG["scenarios"] if m["id"] == "free")
    runtime = Kp2Runtime(model_id, VdtSimpleFlight, heading_deg=vdt_start_heading(model, mission, (0., 0., 0.)),
                         home=(37.5, 127.12, 25.), wind_ned_mps=(0., 0., 0.))
    return VdtFlight(runtime, CATALOG["site"], model, mission)


@pytest.mark.parametrize("model_id", ["kp2a_v04", "kp2c_v21"])
def test_touchdown_lowers_onto_the_gear_idles_and_stops(model_id):
    flight = free_flight(model_id)
    try:
        parked = flight.step(STEP)
        assert parked["grounded"] and max(parked["rotors_rpm"]) == 0
        assert parked["vdt"]["gear_load"] == pytest.approx([1.0] * 4, abs=0.05)
        assert all(c > 0 for c in parked["vdt"]["gear_compression_m"])
        flight.action("takeoff")
        # Spooling up the struts are unloaded before the wheels leave.
        unloading = []
        for _ in range(round(20 / STEP)):
            s = flight.step(STEP)
            if s["grounded"]:
                unloading.append(mean(s["vdt"]["gear_load"]))
        assert not s["grounded"] and max(s["vdt"]["gear_load"]) == 0
        assert min(unloading) < 0.5
        hover = mean(s["rotors_rpm"])
        flight.action("land")
        for _ in range(round(90 / STEP)):
            s = flight.step(STEP)
            if s["grounded"]:
                break
        assert s["grounded"], "landed"
        touchdown = s["time_s"]
        after = [s]
        for _ in range(round((GROUND_LOWER_S + GROUND_IDLE_S + 4) / STEP)):
            after.append(flight.step(STEP))
        at = lambda seconds: min(after, key=lambda f: abs(f["time_s"] - touchdown - seconds))
        rpm = lambda frame: mean(frame["rotors_rpm"])
        # Not cut at the contact: a fifth of a second on, the rotors still turn near the hover speed (they fell to
        # half of it in that time before), and they come down to ground idle without a step.
        assert rpm(at(0.2)) > 0.75 * hover
        idle = rpm(at(GROUND_LOWER_S + GROUND_IDLE_S / 2))
        assert idle == pytest.approx(hover * GROUND_IDLE_SHARE ** 0.5, rel=0.25)
        lowering = [rpm(f) for f in after if f["time_s"] - touchdown <= GROUND_LOWER_S + 0.5]
        assert max(abs(b - a) for a, b in zip(lowering, lowering[1:])) < 0.08 * hover
        # On the wheels throughout.
        assert all(f["grounded"] for f in after)
        # Then the drives let go: no thrust asked for, the rotors winding down well below idle.
        last = after[-1]
        assert not any(d["target_thrust_n"] for d in last["vdt"]["drives"])
        assert rpm(last) < 0.6 * idle
        if model_id == "kp2a_v04":
            # The KP-2A's gear (the one drawn jointed) carries more of the weight as the collective comes down: what the
            # idle rotors do not lift, then all of it. (The 10 kg KP-2C's contacts are still creeping after the
            # runtime's 1.5 s settle, so its parked compression is no fixed measure.)
            idle_load = mean(at(GROUND_LOWER_S + GROUND_IDLE_S / 2)["vdt"]["gear_load"])
            assert idle_load == pytest.approx(1 - GROUND_IDLE_SHARE, abs=0.05)
            assert mean(last["vdt"]["gear_load"]) == pytest.approx(1.0, abs=0.05)
        # A takeoff from idle is a takeoff: the spool does not hold the aircraft down.
        flight.action("takeoff")
        for _ in range(round(8 / STEP)):
            s = flight.step(STEP)
        assert not s["grounded"]
    finally:
        flight.close()
