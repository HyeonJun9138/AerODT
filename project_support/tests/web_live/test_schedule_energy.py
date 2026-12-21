"""Charging is a gate-occupying feasibility constraint in generated timetables."""
import pytest

from digital_twin.model_library import flight_scheduler, planning_energy
from digital_twin.model_library.uam_energy import charge_step, energy_profile


def legs(*_args):
    return {"gate_out_s": 10, "takeoff_s": 10, "air_s": 10, "landing_s": 10,
            "gate_in_s": 10, "turnaround_s": 100,
            "airborne_reference_s": 300,
            "from_fato": "F1", "to_fato": "F2", "route_path": ["A", "B"]}


def test_representative_curves_remain_below_pack_plus_reserve_on_short_legs():
    for seats in (4, 6, 8):
        profile = energy_profile(seats)
        required = planning_energy.required_soc(seats, 300)
        assert profile["low_pct"] < required < profile["charge_target_pct"]
        assert planning_energy.estimate_kwh(seats, 600) > planning_energy.estimate_kwh(seats, 300)
    assert planning_energy.charge_wait_s(energy_profile(4), 20, 96) is None


def day(chargers):
    return flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 4},
                {"hour": 6, "from": "B", "to": "A", "passengers": 4}],
        fleet=[{"aircraft_id": "UAM1", "vertiport": "A", "stand": "G1", "seats": 4}],
        stands={"A": ["G1"], "B": ["G1"]}, timing=legs,
        start_minutes=360, end_minutes=420, planning={"fato_headway_s": 0,
                                                     "arrival_entry_headway_s": 0,
                                                     "turnaround_recovery_s": 120},
        charger_gates=chargers, energy_planning=True)


@pytest.mark.parametrize("kw,charge_limited", [(150., True), (600., False)])
def test_second_sortie_waits_for_both_charging_and_turnaround(monkeypatch, kw, charge_limited):
    def profile_for(seats):
        return dict(energy_profile(seats), charger_kw=kw)

    monkeypatch.setattr(flight_scheduler, "energy_profile", profile_for)
    answer = day({"A": ["G1"], "B": ["G1"]})
    first, second = answer["flights"]
    profile = profile_for(4)
    used = planning_energy.estimate_kwh(4, 300)
    arrived = 100 - 100 * used / profile["capacity_kwh"]
    required = planning_energy.required_soc(4, 300)
    charge_start = first["in_block_s"] + max(profile["connect_delay_s"], 40)
    expected = charge_start + planning_energy.charge_wait_s(profile, arrived, required)
    assert (expected > first["turnaround_complete_s"]) is charge_limited
    assert second["off_block_s"] == pytest.approx(max(expected, first["turnaround_complete_s"]), abs=.01)
    assert second["required_departure_soc_pct"] == pytest.approx(required)
    assert charge_step(profile, arrived, second["off_block_s"] - charge_start)[0] >= required - 1e-6
    assert answer["summary"]["energy_delayed_flights"] == int(charge_limited)
    assert answer["summary"]["unserved_passengers"] == 0


def test_missing_destination_charger_leaves_demand_explicitly_unserved():
    answer = day({"A": ["G1"], "B": []})
    assert len(answer["flights"]) == 1
    assert answer["summary"]["unserved_passengers"] == 4
    assert answer["summary"]["energy_rejected_options"] > 0


def test_leg_beyond_pack_and_reserve_is_not_scheduled():
    def long_leg(*args):
        return dict(legs(*args), airborne_reference_s=2000)
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 4}],
        fleet=[{"aircraft_id": "UAM1", "vertiport": "A", "stand": "G1", "seats": 4}],
        stands={"A": ["G1"], "B": ["G1"]}, timing=long_leg,
        start_minutes=360, end_minutes=420, charger_gates={"A": ["G1"]},
        energy_planning=True)
    assert not answer["flights"]
    assert answer["summary"]["unserved_passengers"] == 4
