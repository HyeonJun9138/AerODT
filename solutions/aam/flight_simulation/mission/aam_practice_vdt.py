"""AAM hand-flying practice on the VDT plant, for aircraft whose single-flight dynamics are VDT (KP-2A).

The practice field asks for a velocity, a climb rate and a yaw rate; the VDT controller takes exactly
those, so nothing is translated into sticks. The airframe, mass and controller are the ones VehicleTwin and
the DroneSim KP-2 room fly (`resolve_flight("aam", "kp2a", use="single")`, ADR 20261214_kp2a_dynamics_tiers).
T hands it over to the way of that controller to the wing and back (VdtPractice); without it the nacelles stay upright.
The plant applies the field wind on its own simulation clock.
"""
from foundation.native import load

VDT_ENGINES = ("vdt_jsbsim",)


def is_vdt(binding):
    return binding.engine in VDT_ENGINES


def definition_of(binding):
    from models.vdt_kp2 import definition
    return definition(binding.model)


def vdt_practice(binding, *, heading_deg, wind_ned_mps=(0., 0., 0.), wind_profile="steady"):
    """observe() and step() in the AAM practice report, from one VDT runtime it owns (practice_aircraft.hpp)."""
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.runtime.vdt_kp2 import Kp2Runtime
    if not is_vdt(binding):
        raise ValueError("조종 연습 VDT 실행기를 확인하세요.")
    runtime = Kp2Runtime(binding.model, VdtSimpleFlight, heading_deg=heading_deg, wind_ned_mps=wind_ned_mps,
                         wind_profile=wind_profile)
    return load("practice_aircraft").VdtPractice(runtime, binding.step_s)
