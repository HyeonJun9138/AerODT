"""The fleet capacity probe measures real progress without modifying aircraft."""
from types import SimpleNamespace

import pytest

from project_support.tests.validation import probe_fleet_speed as probe


class Session:
    def __init__(self, clock, *, fail_after=None):
        self.clock = clock
        self.state = 'playing'
        self.wall = 0.0
        self.calls = 0
        self.fail_after = fail_after
        self.drains = 0
        self.engine = SimpleNamespace(time_s=23400.0, aircraft={
            'A': SimpleNamespace(airborne=True, failed=False, completed=0)})
        self.recorder = SimpleNamespace(_wait=self.drain)

    def drain(self):
        self.drains += 1

    def advance_view(self):
        self.engine.time_s = 23400.0 + (self.clock() - 1000.0) * 4
        self.calls += 1
        self.wall += 0.02
        if self.fail_after == self.calls:
            self.state = 'paused'
            self.engine.aircraft['A'].failed = True


def test_real_progress_and_recorder_drain_are_counted_in_bounded_slices():
    clock = probe.Clock()
    session = Session(clock)
    result = probe.run_phase(session, clock, 1.2, 10, monotonic=lambda: session.wall)
    assert result['complete']
    assert result['calls'] == 2
    assert result['advanced_sim_s'] == pytest.approx(1.2)
    assert result['max_slice_sim_s'] <= 0.60000001
    assert result['capacity_x'] == pytest.approx(30)
    assert session.drains == 1


def test_failure_stops_clock_requests_and_preserves_partial_progress():
    clock = probe.Clock()
    session = Session(clock, fail_after=1)
    result = probe.run_phase(session, clock, 60, 10, monotonic=lambda: session.wall)
    assert not result['complete']
    assert result['calls'] == 1
    assert result['pilot_failures'] == 1
    assert result['stop_reason'] == 'paused'
    assert result['advanced_sim_s'] == pytest.approx(.6)


def test_deadline_does_not_request_another_slice():
    clock = probe.Clock()
    session = Session(clock)
    result = probe.run_phase(session, clock, 60, .02, monotonic=lambda: session.wall)
    assert not result['complete']
    assert result['calls'] == 1
    assert result['stop_reason'] == 'wall_timeout'


def test_exact_digest_keeps_float_differences():
    assert probe.digest({'x': 1.0}) != probe.digest({'x': 1.00000000000001})
    assert probe.digest({'x': 1, 'y': 2}) == probe.digest({'y': 2, 'x': 1})


def test_cli_caps_wall_limit_at_five_minutes():
    with pytest.raises(SystemExit):
        probe.parse_args(['--library-dir', '.', '--timeout-wall', '301'])


def test_session_uses_frozen_engine_without_replacing_production_module(tmp_path):
    from digital_twin.simulation.scenario_engine import ScenarioEngine
    engine = tmp_path / 'engine.py.before'
    engine.write_text('class ScenarioEngine:\n    frozen = True\n', encoding='utf-8')
    session = tmp_path / 'session.py.before'
    session.write_text(
        'from digital_twin.simulation.scenario_engine import ScenarioEngine\n'
        'class ScenarioSession:\n'
        '    def build(self):\n'
        '        return ScenarioEngine()\n', encoding='utf-8')
    loaded = probe.load_session_class(session, engine)
    assert loaded().build().frozen
    from digital_twin.simulation.scenario_engine import ScenarioEngine as after
    assert after is ScenarioEngine and not hasattr(after, 'frozen')
