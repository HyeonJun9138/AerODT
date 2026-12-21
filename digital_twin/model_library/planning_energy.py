"""Representative preflight energy and gate-charge estimates for timetables.

The coefficients are fitted to 114 completed, zero-air-hold, non-deficit
flights in the 2026-09-28 saved run and cross-checked against 12 isolated
native flights. They are planning estimates, not certified endurance or a
propulsion limit. The input is the *old authored* airborne duration; the
separate native timing allowance is not counted twice.
"""
from .uam_energy import charge_step, energy_profile

CALIBRATION_ID = "seoul_uam_energy_20260928"
# capacity kWh -> (intercept kWh, slope kWh/s, P80 positive residual kWh)
ENERGY_CURVES = {
    110: (41.92, .0438, 4.88),
    150: (75.82, .0200, 9.35),
    200: (83.61, .0333, 14.26),
}


def estimate_kwh(seats, airborne_reference_s):
    profile = energy_profile(seats)
    capacity = profile["capacity_kwh"]
    # The curves are by pack, so by airframe: 110 kWh the air taxi, 150 KP-2A,
    # 200 AMVLab (fitted when they were the 4, 6 and 8-seat classes). A pack
    # without a fit scales the air taxi's and keeps its residual margin rather
    # than inventing a new curve.
    basis = capacity if capacity in ENERGY_CURVES else 110
    intercept, slope, residual = ENERGY_CURVES[basis]
    return max(0.0, (intercept + slope * max(0.0, airborne_reference_s) + residual)
               * capacity / basis)


def required_soc(seats, airborne_reference_s):
    profile = energy_profile(seats)
    return profile["low_pct"] + 100 * estimate_kwh(seats, airborne_reference_s) / profile["capacity_kwh"]


def charge_wait_s(profile, soc, required):
    """Seconds from a connected gate to the preflight threshold, or None."""
    target = profile["charge_target_pct"]
    if required <= soc:
        return 0.0
    if required > target + 1e-7:
        return None
    low, high = 0.0, 6 * 3600.0
    if charge_step(profile, soc, high)[0] + 1e-7 < required:
        return None
    for _ in range(44):
        middle = (low + high) / 2
        if charge_step(profile, soc, middle)[0] < required:
            low = middle
        else:
            high = middle
    return high
