"""The day plays no faster than this computer keeps up, and says how fast that is.

Down on what the heartbeats achieved (their middle rate over a few seconds, so
one held-up heartbeat changes nothing); up only when the measured costs show
room for the next step; steps not kept up are not offered again for a minute.
Heartbeats that keep running long fly larger slices, so their own cost is paid
less often; a day that keeps up is flown in its usual slices.
"""
import math
from pathlib import Path

import pytest

from solutions.aam.integrated_operations.mission import playback_capacity as capacity_module
from solutions.aam.integrated_operations.mission.playback_capacity import (LOWER_AFTER_S, MAX_SLICE_S, RAISE_AFTER_S,
                                                           RETRY_AFTER_S, SETTLE_S, WARMUP_S, WINDOW_S,
                                                           PlaybackCapacity)
from tests.web_live.test_scenario_session import CSV, make

SPEEDS = (1, 2, 4, 6, 8, 10)


class Beats:
    """Heartbeats fed to a capacity on a clock of their own."""

    def __init__(self, capacity=None, now=100.0):
        self.capacity, self.now = capacity or PlaybackCapacity(SPEEDS), now

    def run(self, seconds, speed, rate=None, cycle=.1, engine_per_s=.01, rest=.01, busy=True):
        """`seconds` of heartbeats at `speed` that each fly `rate` (default: the speed) x `cycle`."""
        rate = speed if rate is None else rate
        for _ in range(int(round(seconds / cycle))):
            self.now += cycle
            simulated = rate * cycle
            engine = engine_per_s * simulated
            self.capacity.observe(self.now, cycle, simulated, engine, engine + rest if busy else None, speed)
        return self

    def limit(self, requested, current):
        return self.capacity.limit(requested, current, self.now)

    def play(self, seconds, requested, speed, rate=None, **costs):
        """Heartbeats as the session runs them: asked about the speed after each one.
        `rate(speed)` is what a speed achieves (default: kept up). Returns the speed reached."""
        for _ in range(int(round(seconds / .1))):
            self.run(.1, speed, rate=None if rate is None else rate(speed), **costs)
            speed = self.limit(requested, speed)
        return speed


def test_nothing_is_said_before_a_speed_has_played_a_few_seconds():
    beats = Beats()
    beats.run(SETTLE_S * .8, 8, rate=3)
    capacity = beats.capacity
    assert not capacity.judged(beats.now) and capacity.allowed(beats.now) is None
    assert capacity.capacity(beats.now) is None
    assert beats.limit(8, 8) == 8
    # The first WARMUP_S of a speed are left out: they still catch up with the one before.
    assert all(beat[0] >= capacity.since + WARMUP_S for beat in capacity.beats)


def test_a_speed_not_kept_up_steps_down_to_what_was_achieved():
    beats = Beats().run(SETTLE_S + 1, 8, rate=5.3)
    assert beats.capacity.achieved == pytest.approx(5.3)
    assert beats.limit(8, 8) == 8, "not kept up, but only just now"
    beats.run(LOWER_AFTER_S * .9, 8, rate=5.3)
    assert beats.limit(8, 8) == 8
    beats.run(LOWER_AFTER_S * .2, 8, rate=5.3)
    assert beats.limit(8, 8) == 5, "the fastest level not above x5.3"
    assert beats.capacity.allowed(beats.now) == 4, "the fastest of the operator's steps not above it"
    assert beats.capacity.capacity(beats.now) == pytest.approx(5.3)
    # Between the operator's steps: x3.4 achieved at x4 is played at x3, not x2.
    low = Beats()
    assert low.play(SETTLE_S + LOWER_AFTER_S + 1, 4, 4, rate=lambda s: min(s, 3.4), engine_per_s=.2, rest=.075) == 3


def test_one_held_up_heartbeat_changes_nothing():
    beats = Beats().run(SETTLE_S + 1, 8)
    beats.now += 1.0
    beats.capacity.observe(beats.now, 1.0, .8, .9, .95, 8)  # a second's burst of ground clearances
    for _ in range(int(WINDOW_S / .1)):
        beats.run(.1, 8)
        assert beats.limit(8, 8) == 8
    assert beats.capacity.allowed(beats.now) is None


def test_steps_above_one_not_kept_up_are_not_offered_for_a_minute():
    beats = Beats()
    # x8 achieves x5; slower speeds are kept up but too dear to raise (no room for x6 either).
    speed = beats.play(SETTLE_S + LOWER_AFTER_S + 1, 8, 8, rate=lambda s: min(s, 5), engine_per_s=.2, rest=.075)
    assert speed == 5
    # Played at x5 and kept up: up to x7 may be played (not tried), x8 not, for a minute; of the
    # operator's steps that is x6.
    beats.run(SETTLE_S + 1, 5, engine_per_s=.2, rest=.075)
    assert beats.capacity.ceiling(beats.now) == 7 and beats.capacity.allowed(beats.now) == 6
    assert beats.capacity.capacity(beats.now) == pytest.approx(5.0), "what x8 achieved"
    beats.run(RETRY_AFTER_S, 5, engine_per_s=.2, rest=.075)
    assert beats.capacity.allowed(beats.now) is None, "a minute later everything is offered again"


def test_room_for_the_next_level_raises_it_one_level_at_a_time_never_past_the_operator():
    beats, speed, changes = Beats(), 4, []
    start = beats.now
    for _ in range(int((SETTLE_S + RAISE_AFTER_S) * 6 / .1)):
        reached = beats.play(.1, 8, speed)
        if reached != speed:
            changes.append((round(beats.now - start, 1), reached))
            speed = reached
    assert [level for _, level in changes] == [5, 6, 7, 8], "one level at a time, never past the operator's"
    times = [0.0] + [at for at, _ in changes]
    assert all(later - earlier >= SETTLE_S + RAISE_AFTER_S - .2 for earlier, later in zip(times, times[1:])), times
    # No room: costs that would not keep x6 up leave x4 where it is.
    heavy = Beats()
    assert heavy.play(SETTLE_S + RAISE_AFTER_S * 2, 8, 4, engine_per_s=.2, rest=.075) == 4
    assert heavy.capacity.keeps_up(5) is False
    # Not measured (no busy time reported): nothing is raised either.
    blind = Beats()
    assert blind.play(SETTLE_S + RAISE_AFTER_S * 2, 8, 4, busy=False) == 4
    assert blind.capacity.keeps_up(6) is None


def test_heartbeats_that_keep_running_long_fly_larger_slices():
    beats = Beats().run(SETTLE_S, 8)
    assert beats.capacity.slice_for(8, 1.0) == 1.0, "kept up: the usual slice"
    beats.capacity.observe(beats.now + 1.0, 1.0, 1.0, .1, .2, 8)
    assert beats.capacity.slice_for(8, 1.0) == 1.0, "one late heartbeat changes nothing"
    slow = Beats().run(SETTLE_S, 4, rate=2.4, cycle=.25)
    assert slow.capacity.slice_for(4, .6) == pytest.approx(1.0), "x4 in 0.25 s heartbeats: 1.0 s slices"
    slower = Beats().run(SETTLE_S, 8, rate=2, cycle=.5)
    assert slower.capacity.slice_for(8, 1.0) == MAX_SLICE_S
    assert slower.capacity.slice_for(6, .8) == .8, "a window about another speed says nothing"


def test_engine_saturation_bounds_lock_time_without_penalizing_an_isolated_spike():
    beats = Beats().run(SETTLE_S, 8)
    # A single stall must not change the healthy cadence.
    beats.run(.3, 8, rate=3, cycle=.3, engine_per_s=.30)
    assert beats.capacity.slice_for(8, 1.) == 1.
    # Repeated high physics cost cannot be amortized by extending the slice.
    beats.run(2, 8, rate=3, cycle=.3, engine_per_s=.30)
    assert beats.capacity.slice_for(8, 1.) == pytest.approx(.4)
    assert beats.capacity.slice_for(6, .8) == .8
    beats.run(.8, 8, rate=1, cycle=.4, engine_per_s=.94)
    assert beats.capacity.slice_for(8, 1.) == pytest.approx(.4)
    beats.run(.4, 8, rate=1, cycle=.4, engine_per_s=.94)
    assert beats.capacity.slice_for(8, 1.) == pytest.approx(.2)
    beats.run(.5, 8, engine_per_s=.05)
    assert beats.capacity.slice_for(8, 1.) >= 1.


def test_expanding_a_large_batch_cannot_starve_controls_even_near_the_requested_rate():
    # 1.8 simulated seconds would occupy the fleet lock for 288 ms.
    beats = Beats().run(SETTLE_S, 6, rate=5.5, cycle=.3, engine_per_s=.16)
    assert beats.capacity.slice_for(6, .8) == pytest.approx(1.)
    # The ordinary 1x manual path is unaffected.
    one = Beats().run(SETTLE_S, 1, cycle=.4, engine_per_s=.7)
    assert one.capacity.slice_for(1, .4) == pytest.approx(.4)


def test_late_heartbeat_with_no_dashboard_timing_or_cheap_physics_still_batches():
    for busy, cost in [(False,.3),(True,.04)]:
        beats = Beats().run(SETTLE_S, 8, rate=3, cycle=.3, engine_per_s=cost, busy=busy)
        assert beats.capacity.slice_for(8, 1.) == MAX_SLICE_S


def test_shorter_views_keep_the_same_fleet_events_and_poses_at_the_same_simulated_time():
    def fly(batch):
        session, _ = make()
        session._manage_process_gc = False
        try:
            session.load(CSV)
            engine = session.engine
            start = engine.time_s
            for i in range(1, round(120 / batch) + 1):
                assert engine.advance_playback(start + i * batch) == 0
            assert engine.events
            return engine.time_s, list(engine.states()), list(engine.events)
        finally:
            session.close(release_day=True)

    beats = Beats().run(SETTLE_S, 8, rate=3, cycle=.3, engine_per_s=.30)
    assert fly(beats.capacity.slice_for(8, 1.)) == fly(MAX_SLICE_S)


def playing(tmp_path, speed):
    session, clock = make(tmp_path)
    session.load(CSV)
    session.open_control()
    session.set_speed(speed)
    session.play()
    return session, clock


@pytest.mark.parametrize("speed,cycle", [(4, .12), (2, .14), (1, .24), (1, .08)])
def test_whole_decision_ticks_do_not_make_a_healthy_playback_look_slow(tmp_path, speed, cycle):
    session, clock = playing(tmp_path, speed)
    try:
        start = session.engine.time_s
        count = math.ceil((SETTLE_S + LOWER_AFTER_S + 2) / cycle)
        for _ in range(count):
            clock.tick(cycle)
            session.advance_view()
            session.note_heartbeat(.015)
        assert session.speed == speed
        assert session.playback.achieved == pytest.approx(speed)
        assert session.playback.allowed(clock()) is None
        assert session.engine.time_s == pytest.approx(start + math.floor(count * cycle * speed * 5 + 1e-8) / 5)
        assert session.engine.time_s + session._substep_s == pytest.approx(start + count * cycle * speed)
    finally:
        session.close()


def test_measuring_a_view_excludes_its_own_variable_work_and_pairs_matching_costs(tmp_path, monkeypatch):
    from types import SimpleNamespace
    import time
    from solutions.aam.integrated_operations.mission import scenario_session

    session, clock = playing(tmp_path, 4)
    try:
        # New views start 120 ms apart. Each fits by itself even as the number
        # of decisions and the cost of preparing the next view change.
        monkeypatch.setattr(scenario_session, 'time', SimpleNamespace(
            perf_counter=clock, monotonic=time.monotonic, time=time.time))
        advance = session.engine.advance_playback

        def timed_step(target):
            left = advance(target)
            clock.tick(cost)
            return left

        monkeypatch.setattr(session.engine, 'advance_playback', timed_step)
        start = clock()
        for i in range(96):
            cost = (.010, .045, .080)[i % 3]
            clock.tick(start + (i + 1) * .12 - clock())
            session.advance_view()
            session.note_heartbeat(cost + .015)
        assert session.speed == 4
        assert session.playback.achieved == pytest.approx(4)
        # The overhead is always 15 ms, including after the slowest updates.
        assert session.playback.costs()[1] == pytest.approx(.015)
    finally:
        session.close()


def test_the_session_reports_its_heartbeats_and_steps_down_when_it_falls_behind(tmp_path):
    session, clock = playing(tmp_path, 8)
    try:
        # Heartbeats 0.4 s apart at x8: each may fly at most 1-2 s of the 3.2 s due.
        for _ in range(int((SETTLE_S + LOWER_AFTER_S + 2) / .4)):
            clock.tick(.4)
            session.advance_view()
            session.note_heartbeat(.05)
            if session.speed != 8:
                break
        assert session.playback.beats, "the heartbeats were measured"
        assert session.speed < 8, "not kept up: played slower"
        status = session.status()
        assert status["requested_speed"] == 8 and status["speed"] == session.speed and status["speed_limited"] is True
        assert status["max_speed"] is not None and status["max_speed"] < 8
        assert status["capacity_x"] is not None and status["capacity_x"] < 8 * .9
        assert session.status_now()["speed"] == session.speed
        # Nor can the operator ask for more than is kept up.
        played = session.speed
        session.set_speed(10)
        assert session.speed <= played and session.requested_speed == 10
    finally:
        session.close()


def test_a_hand_flown_aircraft_keeps_x1_and_a_reset_forgets_what_was_measured(tmp_path):
    session, clock = playing(tmp_path, 8)
    try:
        session.manual_aircraft = "UAM-hand"
        session.speed = 1
        for _ in range(40):
            clock.tick(.4)
            session.advance_view()
        assert session.speed == 1, "the day stays at x1 while a person flies"
        assert session.status()["speed_limited"] is False
        session.manual_aircraft = None
        session.reset()
        assert not session.playback.beats and not session.playback.failed
        assert session.requested_speed == 1 and session.speed == 1 and session.status()["max_speed"] is None
    finally:
        session.close()


def test_a_day_that_keeps_up_is_flown_in_its_usual_slices(tmp_path, monkeypatch):
    session, clock = playing(tmp_path, 8)
    flown = []
    tick = session.tick
    monkeypatch.setattr(session, "tick", lambda max_advance_s=None: (flown.append(max_advance_s), tick(max_advance_s))[1])
    try:
        for _ in range(60):
            clock.tick(.1)
            session.advance_view()
        assert set(round(value, 6) for value in flown) == {1.0}
        assert session.speed == 8
    finally:
        session.close()


def test_the_dashboard_heartbeat_reports_its_cost_only_while_the_day_is_shown():
    source = Path(capacity_module.__file__).resolve().parents[1] / "apps" / "web_dashboard" / "application.py"
    text = source.read_text(encoding="utf-8")
    assert ("if scenario_session is not None and scenario_session.showing:\n"
            "                    scenario_session.note_heartbeat(steady_seconds() - started)") in text
