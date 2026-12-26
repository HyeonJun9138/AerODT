"""Charging is a gate-occupying feasibility constraint in generated timetables."""
from models import planning_energy
from models.uam_energy import energy_profile


def test_representative_curves_remain_below_pack_plus_reserve_on_short_legs():
    for seats in (4, 6, 8):
        profile = energy_profile(seats)
        used_pct = 100 * planning_energy.estimate_kwh(seats, 300) / profile["capacity_kwh"]
        assert profile["low_pct"] < profile["low_pct"] + used_pct < profile["charge_target_pct"]
        assert planning_energy.estimate_kwh(seats, 600) > planning_energy.estimate_kwh(seats, 300)
    assert planning_energy.charge_wait_s(energy_profile(4), 20, 96) is None
