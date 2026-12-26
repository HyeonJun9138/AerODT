"""How soon, how far past and how steadily an aircraft answers a commanded step.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/step_response.hpp.
"""
from foundation.native import load

read = load("step_response").read


def of_scenes(scenes):
    """The side step among measured flights (tuning.measure). None where it was not flown."""
    return next((read(s["plot"]) for s in scenes if s["case"] == "step" and s["plot"]), None)


def of_study(report):
    """Both settings of a study: before it and after it."""
    pairs = report.get("comparisons") or ()
    return {side: of_scenes([p[side] for p in pairs if p.get(side)]) for side in ("before", "after")}
