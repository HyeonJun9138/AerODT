"""Replay the practice room's actual pilot inputs on a flat, clear test site."""
from math import hypot, sqrt
from engine.runtime.electric_lab.motion import ElectricFlight
from solutions.aam.flight_simulation.mission.flight import DroneFlight


def limits(d, wing):
    return dict(speed_mps=min(d["cruise_mps"], 16. if wing else 22.), climb_mps=4.,
                descent_mps=2.8, yaw_rate_deg_s=55. if wing else 95.,
                cruise_supported=wing, rotor_span_m=d["span_m"])


def check(d, *, heading=35., wind=(0., 0., 0.), mode="normal"):
    sim = ElectricFlight(d, heading_deg=heading, wind_ned_mps=wind)
    profile = limits(d, sim.g["wing"])
    flight = DroneFlight(sim, {}, profile, {"id":"free"}, mode=mode)
    flight.action("takeoff")
    steps = {60:dict(forward=.68), 115:dict(right=.46, yaw=.27),
             155:dict(right=-.46, yaw=-.27), 195:dict(forward=-.55), 238:{}}
    peak = reached = stop = 0.
    errors = []
    reason = None
    try:
        for i in range(510):
            if i == 60 and flight.phase != "flying":
                reason = "takeoff"
                break
            if i in steps:
                flight.set_input(steps[i])
            if i == 300:
                flight.action("land")
            s = flight.step(.1)
            peak = max(peak, abs(s["roll_deg"]), abs(s["pitch_deg"]))
            reached = max(reached, s["speed_mps"])
            if s["aborted"] or s["phase"] == "collision" or i < 300 and s["phase"] == "ready":
                reason = s["aborted"] or "ground"
                break
            if 60 <= i < 300:
                errors.append((s["altitude_m"]-reference)**2)
            if i == 59:
                reference = s["altitude_m"]
            if i == 299:
                stop = hypot(s["north_mps"],s["east_mps"])
            if i > 300 and s["phase"] == "ready":
                break
        rms = sqrt(sum(errors)/max(1,len(errors)))
        if not reason:
            if not s["grounded"] or s["phase"]!="ready": reason = "settling"
            elif reached < min(1., .2*profile["speed_mps"]): reason = "speed"
            elif stop > 1.: reason = "braking"
            elif s["impact_mps"] > 1.1: reason = "impact"
            elif rms > 1.5 or peak > 48.: reason = "tracking"
        return dict(case="pilot",passed=not reason,reason=reason,score=100. if reason else
                    rms+stop+.2*s["impact_mps"]+.25*(peak/25)**2, peak_deg=peak,
                    height_rms_m=rms,impact_mps=s["impact_mps"],energy_wh=s["energy_wh"],
                    duration_s=s["time_s"],max_mps=reached,stop_mps=stop)
    finally:
        flight.close()
