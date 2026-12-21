"""One schedule per address, not per process.

CelesTrak blocked this machine because nothing outside a running process
remembered when the provider had last been asked. A restart was a fresh
request, a second dashboard was a second client, and a failure was retried by
each of them on its own. These tests fix the guard that replaced that.
"""
import json

import pytest

from data.ingestion.collection_guard import UNGUARDED, CollectionGuard


class Clock:
    def __init__(self, now=1_000_000.0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds
        return self.now


@pytest.fixture
def guard(tmp_path):
    clock = Clock()
    return CollectionGuard(tmp_path / "collection/guard.json", clock=clock), clock


def test_a_source_nobody_has_asked_may_be_asked_at_once(guard):
    schedule, _ = guard
    assert schedule.seconds_until_allowed("celestrak") == 0
    assert schedule.claim("celestrak", 7200) is True


def test_the_slot_is_taken_before_the_request_not_after(guard):
    # A process that dies mid-request must not free the provider for the next
    # one to hammer: the claim is written first and stands on its own.
    schedule, clock = guard
    assert schedule.claim("celestrak", 7200) is True
    assert schedule.claim("celestrak", 7200) is False
    assert schedule.seconds_until_allowed("celestrak") == pytest.approx(7200)
    clock.advance(7199)
    assert schedule.claim("celestrak", 7200) is False
    clock.advance(2)
    assert schedule.claim("celestrak", 7200) is True


def test_a_second_process_reading_the_same_file_sees_the_claim(tmp_path):
    clock = Clock()
    path = tmp_path / "guard.json"
    first = CollectionGuard(path, clock=clock)
    second = CollectionGuard(path, clock=clock)
    assert first.claim("celestrak", 7200) is True
    assert second.claim("celestrak", 7200) is False, "two dashboards are one client to the provider"


def test_a_restart_does_not_buy_a_new_request(tmp_path):
    # The bug in one line: restarting the server used to ask again immediately.
    clock = Clock()
    path = tmp_path / "guard.json"
    CollectionGuard(path, clock=clock).claim("celestrak", 7200)
    clock.advance(30)
    assert CollectionGuard(path, clock=clock).claim("celestrak", 7200) is False


def test_a_success_puts_the_next_slot_a_full_interval_away(guard):
    schedule, clock = guard
    schedule.claim("celestrak", 7200)
    schedule.record_success("celestrak", 7200)
    assert schedule.state("celestrak")["failures"] == 0
    clock.advance(7000)
    assert schedule.claim("celestrak", 7200) is False
    clock.advance(300)
    assert schedule.claim("celestrak", 7200) is True


def test_a_failure_holds_the_source_for_as_long_as_the_caller_says(guard):
    schedule, clock = guard
    schedule.claim("celestrak", 7200)
    assert schedule.record_failure("celestrak", 21600) is None, "an ordinary failure is not a stop"
    assert schedule.state("celestrak")["failures"] == 1
    clock.advance(21599)
    assert schedule.claim("celestrak", 7200) is False
    clock.advance(2)
    assert schedule.claim("celestrak", 7200) is True
    schedule.record_failure("celestrak", 60)
    assert schedule.state("celestrak")["failures"] == 2
    schedule.record_success("celestrak", 7200)
    assert schedule.state("celestrak")["failures"] == 0, "one good answer clears the count"


@pytest.mark.parametrize("code", [301, 302, 403, 404, 410, 451])
def test_an_answer_that_will_not_change_stops_collection_entirely(guard, code):
    # CelesTrak's usage policy asks a client to stop and let a person look
    # rather than keep knocking. A redirect counts: the address has moved.
    schedule, clock = guard
    assert schedule.record_failure("celestrak", 60, code) == f"HTTP {code}"
    assert schedule.stopped("celestrak") == f"HTTP {code}"
    assert schedule.seconds_until_allowed("celestrak") == float("inf")
    clock.advance(365 * 86400)
    assert schedule.claim("celestrak", 7200) is False, "a year later it is still stopped"


@pytest.mark.parametrize("code", [429, 500, 502, 503, None])
def test_an_answer_that_might_change_is_only_a_wait(guard, code):
    schedule, clock = guard
    assert schedule.record_failure("celestrak", 600, code) is None
    clock.advance(601)
    assert schedule.claim("celestrak", 7200) is True


def test_a_stop_survives_a_restart_and_only_the_operator_clears_it(tmp_path):
    clock = Clock()
    path = tmp_path / "guard.json"
    CollectionGuard(path, clock=clock).record_failure("celestrak", 60, 403)
    restarted = CollectionGuard(path, clock=clock)
    assert restarted.stopped("celestrak") == "HTTP 403"
    restarted.resume("celestrak")
    assert restarted.stopped("celestrak") is None
    assert restarted.claim("celestrak", 7200) is True


def test_the_conditional_request_value_is_kept_for_next_time(guard):
    schedule, _ = guard
    assert schedule.validator("celestrak") == ""
    schedule.record_validator("celestrak", "Mon, 08 Sep 2026 10:00:00 GMT")
    assert schedule.validator("celestrak") == "Mon, 08 Sep 2026 10:00:00 GMT"
    schedule.record_validator("celestrak", "")
    assert schedule.validator("celestrak") == "Mon, 08 Sep 2026 10:00:00 GMT", "an absent header keeps the old one"


def test_the_journal_answers_how_often_we_actually_asked(guard):
    schedule, clock = guard
    for _ in range(3):
        schedule.claim("celestrak", 1)
        schedule.record_success("celestrak", 1)
        clock.advance(2)
    outcomes = [entry["outcome"] for entry in schedule.journal()]
    assert outcomes == ["attempt", "success"] * 3
    assert all(entry["source"] == "celestrak" for entry in schedule.journal())


def test_the_journal_does_not_grow_without_end(tmp_path):
    schedule = CollectionGuard(tmp_path / "guard.json", clock=Clock(), journal_limit=10)
    for _ in range(40):
        schedule.record_failure("celestrak", 0)
    assert len(schedule.journal()) == 10
    assert schedule.state("celestrak")["failures"] == 40, "the count is not lost with the journal"


def test_a_damaged_or_missing_file_does_not_stop_collection(tmp_path):
    path = tmp_path / "guard.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{ this is not json", encoding="utf-8")
    schedule = CollectionGuard(path, clock=Clock())
    assert schedule.state("celestrak") == {} and schedule.stopped("celestrak") is None
    assert schedule.claim("celestrak", 7200) is True
    assert json.loads(path.read_text(encoding="utf-8"))["sources"]["celestrak"]["next_allowed"] > 0


def test_a_silly_source_name_is_refused_before_it_reaches_the_file(guard):
    schedule, _ = guard
    for name in ("../escape", "a/b", ""):
        with pytest.raises(ValueError):
            schedule.claim(name, 60)


def test_a_source_that_never_leaves_the_machine_is_not_scheduled():
    # Fixtures tick every five seconds; writing a schedule for them would churn
    # the file and bury the journal that has to answer for the real requests.
    for _ in range(3):
        assert UNGUARDED.claim("fixture_aircraft", 5) is True
    assert UNGUARDED.stopped("fixture_aircraft") is None
    assert UNGUARDED.record_failure("fixture_aircraft", 60, 403) is None
    assert UNGUARDED.seconds_until_allowed("fixture_aircraft") == 0


# -- the provider's spacing holds through everything (ADR 20261120_provider_request_guard)

SPACED = {"celestrak": 7200}


def spaced(path, clock, **extra):
    return CollectionGuard(path, clock=clock, spacing=SPACED, **extra)


def test_switching_a_source_off_and_on_never_buys_a_request_inside_the_spacing(tmp_path):
    """The operator's off-and-on used to clear the wait to nothing. A second
    process switched on a minute after the first had asked was a second request
    inside CelesTrak's update, which is what gets an address blocked."""
    clock = Clock()
    schedule = spaced(tmp_path / "guard.json", clock)
    assert schedule.claim("celestrak", 7200) is True
    schedule.record_success("celestrak", 7200)
    clock.advance(60)
    schedule.resume("celestrak")
    assert schedule.claim("celestrak", 7200) is False
    clock.advance(7200 - 61)
    assert schedule.claim("celestrak", 7200) is False
    clock.advance(2)
    assert schedule.claim("celestrak", 7200) is True


def test_a_stop_cleared_by_the_operator_still_waits_out_the_spacing(tmp_path):
    clock = Clock()
    schedule = spaced(tmp_path / "guard.json", clock)
    schedule.claim("celestrak", 7200)
    schedule.record_failure("celestrak", 60, 403)
    clock.advance(600)
    schedule.resume("celestrak")
    assert schedule.stopped("celestrak") is None
    assert schedule.seconds_until_allowed("celestrak") == pytest.approx(7200 - 600)


def test_an_ask_at_once_written_by_an_older_run_does_not_override_the_spacing(tmp_path):
    clock = Clock()
    path = tmp_path / "guard.json"
    path.write_text(json.dumps({"schema_version": 1, "journal": [], "sources": {
        "celestrak": {"last_attempt": clock.now - 300, "next_allowed": 0, "stopped_reason": ""}}}), encoding="utf-8")
    schedule = spaced(path, clock)
    assert schedule.claim("celestrak", 7200) is False
    assert schedule.seconds_until_allowed("celestrak") == pytest.approx(6900)


def test_a_short_interval_from_settings_cannot_go_below_the_spacing(tmp_path):
    clock = Clock()
    schedule = spaced(tmp_path / "guard.json", clock)
    assert schedule.claim("celestrak", 60) is True
    schedule.record_success("celestrak", 60)
    clock.advance(3600)
    assert schedule.claim("celestrak", 3600) is False


def test_the_daily_count_is_a_backstop_when_the_spacing_is_short(tmp_path):
    clock = Clock()
    schedule = CollectionGuard(tmp_path / "guard.json", clock=clock, spacing={"probe": 60}, daily_limit={"probe": 3})
    for _ in range(3):
        assert schedule.claim("probe", 60) is True
        clock.advance(61)
    assert schedule.claim("probe", 60) is False, "three in a day is the most"
    assert len(schedule.recent_attempts("probe")) == 3
    clock.advance(86400 - 3 * 61 + 1)
    assert schedule.claim("probe", 60) is True, "the oldest has left the 24 hours"


def test_a_schedule_that_cannot_be_read_waits_one_spacing_instead_of_asking(tmp_path):
    clock = Clock()
    path = tmp_path / "guard.json"
    path.write_text("{ damaged", encoding="utf-8")
    schedule = spaced(path, clock)
    assert schedule.claim("celestrak", 7200) is False
    written = json.loads(path.read_text(encoding="utf-8"))
    assert written["sources"]["celestrak"]["next_allowed"] == pytest.approx(clock.now + 7200)
    assert written["journal"][-1]["outcome"] == "schedule_unreadable"
    clock.advance(7201)
    assert schedule.claim("celestrak", 7200) is True, "the file is whole again, so the wait ends"


def test_a_read_that_meets_the_file_mid_swap_is_retried_not_taken_as_empty(tmp_path, monkeypatch):
    """On Windows a reader can be refused for the moment another process swaps
    the file in. Reading that as 'never asked' was a request too many."""
    clock = Clock()
    path = tmp_path / "guard.json"
    assert spaced(path, clock).claim("celestrak", 7200) is True
    original = type(path).read_text
    refusals = {"left": 2}

    def flaky(self, *args, **kwargs):
        if self == path and refusals["left"]:
            refusals["left"] -= 1
            raise PermissionError(13, "sharing violation")
        return original(self, *args, **kwargs)

    monkeypatch.setattr(type(path), "read_text", flaky)
    assert spaced(path, clock).claim("celestrak", 7200) is False
    assert refusals["left"] == 0


def test_the_check_and_the_claim_are_one_step_across_processes(tmp_path):
    """Eight schedules on one file ask at the same instant: exactly one may go."""
    import threading
    path = tmp_path / "guard.json"
    barrier, results = threading.Barrier(8), []

    def ask():
        schedule = CollectionGuard(path, spacing=SPACED)
        barrier.wait()
        results.append(schedule.claim("celestrak", 7200))

    threads = [threading.Thread(target=ask) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results.count(True) == 1, results


def test_every_checkout_shares_one_schedule_and_an_older_file_is_kept_in_step(tmp_path):
    clock = Clock()
    machine, checkout = tmp_path / "machine/guard.json", tmp_path / "checkout/guard.json"
    shared = spaced(machine, clock, mirrors=[checkout])
    older_run = CollectionGuard(checkout, clock=clock)  # knows only its own file
    assert shared.claim("celestrak", 7200) is True
    assert older_run.seconds_until_allowed("celestrak") == pytest.approx(7200), "the older run sees the claim"
    assert spaced(machine, clock).claim("celestrak", 7200) is False, "another checkout sees it too"

    clock.advance(7300)
    assert older_run.claim("celestrak", 7200) is True  # an older run asks, writing only its own file
    assert shared.claim("celestrak", 7200) is False, "read together, the most cautious copy wins"


def test_a_copy_held_from_before_the_schedule_knew_counts_as_the_last_request(tmp_path):
    clock = Clock()
    schedule = spaced(tmp_path / "guard.json", clock)
    assert schedule.remember_success("celestrak", clock.now - 600, 7200) is True
    assert schedule.claim("celestrak", 7200) is False
    assert schedule.seconds_until_allowed("celestrak") == pytest.approx(6600)
    assert schedule.remember_success("celestrak", clock.now - 5000, 7200) is False, "older than what is known"
    clock.advance(6601)
    assert schedule.claim("celestrak", 7200) is True


def test_the_shared_schedule_lives_outside_any_checkout(tmp_path):
    from data.ingestion.collection_guard import machine_schedule_path
    assert machine_schedule_path({"LOCALAPPDATA": str(tmp_path)}) == tmp_path / "AeroDT/collection/guard.json"
    assert machine_schedule_path({}, home=tmp_path) == tmp_path / ".aerodt/collection/guard.json"


# -- how much is downloaded in a day (2026-12-19): CelesTrak blocks an address for that too

MB = 1_000_000


def test_the_daily_allowance_holds_a_source_off_when_one_more_download_would_pass_it(tmp_path):
    clock = Clock()
    schedule = CollectionGuard(tmp_path / "guard.json", clock=clock, spacing={"probe": 60}, daily_bytes={"probe": 10 * MB})
    for _ in range(2):
        assert schedule.claim("probe", 60) is True
        schedule.record_success("probe", 60)
        schedule.record_transfer("probe", 4 * MB)
        clock.advance(3600)
    assert schedule.received_bytes("probe") == 8 * MB
    assert schedule.claim("probe", 60) is False, "8 MB taken and 4 MB more would pass 10 MB"
    # Until the first of the day's downloads is a day old, however long the spacing has been over.
    assert 86400 - 2 * 3600 - 5 < schedule.seconds_until_allowed("probe") <= 86400 - 2 * 3600
    clock.advance(86400 - 2 * 3600 + 1)
    assert schedule.received_bytes("probe") == 4 * MB
    assert schedule.claim("probe", 60) is True


def test_small_downloads_are_never_held_by_the_allowance(tmp_path):
    clock = Clock()
    schedule = CollectionGuard(tmp_path / "guard.json", clock=clock, spacing={"probe": 60}, daily_bytes={"probe": 60 * MB})
    for _ in range(12):
        assert schedule.claim("probe", 60) is True, "twelve catalogues of 2.6 MB are 31 MB"
        schedule.record_transfer("probe", 2_600_000)
        clock.advance(7200)


def test_a_download_recorded_in_two_copies_of_the_schedule_is_counted_once(tmp_path):
    clock = Clock()
    paths = (tmp_path / "machine/guard.json", tmp_path / "checkout/guard.json")
    both = CollectionGuard(paths[0], clock=clock, mirrors=paths[1:], daily_bytes={"probe": 10 * MB})
    both.record_transfer("probe", 3 * MB)
    clock.advance(10)
    CollectionGuard(paths[1], clock=clock).record_transfer("probe", 2 * MB)  # a run that only knows the older file
    assert both.received_bytes("probe") == 5 * MB
    assert UNGUARDED.received_bytes("probe") == 0 and UNGUARDED.record_transfer("probe", MB) is None
