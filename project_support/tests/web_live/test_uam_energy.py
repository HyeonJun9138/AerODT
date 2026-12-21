import pytest

from digital_twin.model_library.uam_energy import energy_profile
from digital_twin.simulation.uam_energy import BatteryState, demand_kw, charge_step


def test_hover_load_and_size_cost_more_than_cruise():
    small, large = energy_profile(2), energy_profile(6)
    cruise = demand_kw(small, 'cruise', 50, 0, 90, 1)
    assert demand_kw(small, 'hold', 0, 0, 0, 1) > cruise
    assert demand_kw(large, 'hold', 0, 0, 0, 6) > demand_kw(small, 'hold', 0, 0, 0, 2)
    assert demand_kw(small, 'takeoff', 0, 3, 0, 2) > demand_kw(small, 'takeoff', 0, 3, 0, 0)


def test_consumption_and_shortfall_balance_without_negative_soc():
    # The air taxi's 110 kWh pack (the 2-seat class since 2026-12-14): 1 % is 1.1 kWh.
    battery = BatteryState(energy_profile(2), soc_pct=1)
    battery.discharge(360, 60)
    assert battery.soc_pct == 0
    assert battery.used_kwh == pytest.approx(6)
    assert battery.deficit_kwh == pytest.approx(4.9)
    assert battery.snapshot()['policy'] == 'record_only'


@pytest.mark.parametrize("seats", [2, 4, 6])
def test_fast_charge_rating_and_planning_time_match_the_installed_pack(seats):
    from digital_twin.model_library import planning_energy

    p = energy_profile(seats)
    assert (p["charger_kw"], p["max_charge_c"]) == (600, 6)
    battery = BatteryState(p, soc_pct=20)
    battery.charge(60)
    assert battery.charge_power_kw == pytest.approx(600 * .92 - 1.5)
    wait = planning_energy.charge_wait_s(p, 20, 95)
    assert wait < planning_energy.charge_wait_s(dict(p, charger_kw=150, max_charge_c=1.5), 20, 95) / 4
    battery.charge(wait - 61)
    assert battery.soc_pct < 95
    battery.charge(1)
    assert battery.soc_pct == pytest.approx(95)


def test_charge_tapers_conserves_energy_and_is_step_invariant():
    profile = energy_profile(4)
    low, grid_low = charge_step(profile, 40, 60, target=100)
    high, grid_high = charge_step(profile, 95, 60, target=100)
    assert low - 40 > high - 95 > 0
    assert grid_low > (low-40)/100*profile['capacity_kwh']
    whole, grid = charge_step(profile, 75, 1000, target=100)
    soc, total = 75, 0
    for _ in range(1000):
        soc, energy = charge_step(profile, soc, 1, target=100)
        total += energy
    assert whole == pytest.approx(soc, abs=1e-8)
    assert grid == pytest.approx(total, abs=1e-8)
    assert charge_step(profile, 100, 100, target=95) == (100, 0)
    assert charge_step(profile, 0, 100000, target=95)[0] == 95


def test_charging_uses_pack_limit_and_does_not_erase_discharge_history():
    battery = BatteryState(energy_profile(2), soc_pct=20)
    battery.discharge(100, 60)
    used = battery.used_kwh
    battery.charge(60)
    assert battery.used_kwh == used
    assert 0 < battery.charged_kwh < battery.grid_kwh
    assert battery.charge_power_kw <= battery.profile['capacity_kwh'] * battery.profile['max_charge_c']
