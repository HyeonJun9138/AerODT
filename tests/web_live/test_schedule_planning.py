"""Calibrated phase floors, and the clock of the file they end in."""
import pytest

from models import schedule_planning
from models.flight_schedule import clock_text


def test_subsecond_drift_cannot_shorten_a_gap_in_the_file():
    assert clock_text(32757.5 - 1.e-11) == clock_text(32757.5) == "09:05:58"
    assert clock_text(32757.5 + 61) == "09:06:59"


def test_calibrated_phase_floors_keep_route_cruise_time_but_protect_terminal_time():
    raw = {"gate_out_s": 20, "takeoff_s": 5, "climb_s": 10, "cruise_s": 333,
           "descent_s": 10, "air_s": 353, "landing_s": 5, "gate_in_s": 20,
           "turnaround_s": 200}
    timed = schedule_planning.apply_phase_floors(raw)
    assert timed["gate_out_s"] == pytest.approx(177.5)
    assert timed["cruise_s"] == 333
    assert timed["airborne_reference_s"] == pytest.approx(46.1 + 333 + 45.1)
    assert timed["air_s"] == pytest.approx(46.1 + 333 + 45.1 + 150)
    assert timed["planning_calibration_id"] == "seoul_uam_native_20261229"
