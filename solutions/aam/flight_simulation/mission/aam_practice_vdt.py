"""AAM hand-flying practice on the VDT plant, for aircraft whose single-flight dynamics are VDT (KP-2A).

The practice field asks for a velocity, a climb rate and a yaw rate; the VDT controller takes exactly
those, so nothing is translated into sticks. The airframe, mass and controller are the ones VehicleTwin and
the DroneSim KP-2 room fly (`resolve_flight("aam", "kp2a", use="single")`, ADR 20261214_kp2a_dynamics_tiers).
The nacelles stay upright. The plant applies the field wind on its own simulation clock.
"""
from math import isfinite

from engine.dynamics.kp2_observation import actuator_observation

VDT_ENGINES = ("vdt_jsbsim",)


def is_vdt(binding):
    return binding.engine in VDT_ENGINES


def definition_of(binding):
    from models.vdt_kp2 import definition
    return definition(binding.model)


class VdtPracticeRuntime:
    """observe() and step() in the AAM practice report, from one VDT runtime this object owns."""

    live_wind = True

    def __init__(self, binding, *, heading_deg, wind_ned_mps=(0., 0., 0.), wind_profile="steady"):
        from communication.python.vdt_control import VdtSimpleFlight
        from engine.runtime.vdt_kp2 import Kp2Runtime
        if binding.engine != "vdt_jsbsim":
            raise ValueError("조종 연습 VDT 실행기를 확인하세요.")
        self.binding = binding
        self.runtime = Kp2Runtime(binding.model, VdtSimpleFlight, heading_deg=heading_deg,
                                  wind_ned_mps=wind_ned_mps, wind_profile=wind_profile)
        self.mass_kg = self.runtime.model.mass
        self.origin_s = self.runtime.observe()["time_s"]

    @property
    def wind_ned_mps(self):
        return self.runtime.base_wind

    @property
    def wind_profile(self):
        return self.runtime.wind_profile

    def change_wind(self, base, profile):
        self.runtime.change_wind(base, profile)

    def close(self):
        if self.runtime is not None:
            self.runtime.close()
            self.runtime = None

    def observe(self):
        return self._report(self.runtime.observe())

    def step(self, north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s):
        if not all(isfinite(v) for v in (north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s)):
            raise ValueError("유한한 조종 입력이 필요합니다.")
        ticks = round(elapsed_s / self.binding.step_s)
        if not 1 <= ticks <= 25 or abs(ticks * self.binding.step_s - elapsed_s) > 1.e-9:
            raise ValueError("기체의 물리 계산 간격과 일치하지 않습니다.")
        return self._report(self.runtime.step(north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s))

    def _report(self, s):
        return {
            "time_s": s["time_s"] - self.origin_s, "north_m": s["north_m"], "east_m": s["east_m"],
            "altitude_m": s["altitude_m"], "north_mps": s["north_mps"], "east_mps": s["east_mps"],
            "climb_mps": s["climb_mps"], "heading_deg": s["heading_deg"], "pitch_deg": s["pitch_deg"],
            "roll_deg": s["roll_deg"], "grounded": bool(s["grounded"]), "rotors_rpm": list(s["rotors_rpm"]),
            "flight_regime": "hover", "actuator_observation": actuator_observation(s, self.mass_kg),
            "wing_lift_n": s["wing_lift_n"], "sensors": {}, "battery_pct": s["battery_pct"],
            "energy_estimated": False,
        }
