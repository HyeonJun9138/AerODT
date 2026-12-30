"""The pilot's clock against the rate their browser can send at.

The browser sends control messages from the main thread: the send timer and the
reply handler both queue behind the frame, so messages per second follows the
page's frame rate. The server advances the flown aircraft by at most
`STEPS_PER_MESSAGE * STEP_SECONDS` per message, so that ceiling is what decides
whether a page drawing slowly can still fly in real time. Reported as "one
second of flight takes three real seconds", which is this arithmetic at about
five and a half frames a second.
"""
import json
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.manual_routes import (CARRY_SECONDS, STEPS_PER_CALL, STEPS_PER_MESSAGE,
                                                         STEP_SECONDS, create_manual_router)


def flown_for(gaps):
    """What the loop in `manual_routes` flies for each message that comes `gaps` seconds after the one before."""
    remainder = 0.0
    for gap in gaps:
        remainder = min(CARRY_SECONDS, remainder + min(CARRY_SECONDS, gap))
        steps = min(STEPS_PER_MESSAGE, max(0, int(remainder / STEP_SECONDS)))
        remainder -= steps * STEP_SECONDS
        yield steps * STEP_SECONDS


def clock_rate(messages_per_second, seconds=20.0):
    """What that is per real second at one cadence."""
    return sum(flown_for([1.0 / messages_per_second] * int(seconds * messages_per_second))) / seconds


def test_one_message_carries_enough_flight_time_for_a_slow_page():
    # 60 ms held real time only above about 17 messages a second. A page drawing
    # 12 frames a second flew at 0.72x and the shortfall accumulated in
    # `remainder` rather than being caught up.
    assert STEPS_PER_MESSAGE * STEP_SECONDS >= .1, "a ten-frame-a-second page must still fly in real time"


@pytest.mark.parametrize("fps", [20, 17, 15, 12, 10])
def test_a_page_down_to_ten_frames_a_second_still_flies_in_real_time(fps):
    assert clock_rate(fps) == pytest.approx(1.0, abs=.02), f"{fps} messages a second must keep the clock"


@pytest.mark.parametrize("fps", [8, 6, 5, 4])
def test_a_slow_page_at_the_end_of_a_long_line_flies_in_real_time_too(fps):
    # 2026-12-30: at 100 ms a message, a slow page 26 to 36 ms away sent one every 131 ms and flew at 0.76x.
    assert clock_rate(fps) == pytest.approx(1.0, abs=.02), f"{fps} messages a second must keep the clock"


@pytest.mark.usefixtures("legacy_manual_model")
def test_a_long_gap_reaches_the_flight_in_portions_it_takes(tmp_path):
    # The flight library refuses more than 25 steps in one call, and a whole gap at once ended the flight.
    plan = {"control_mode": "manual", "legs": [{"path": [[127, 37, 30]]}], "totals": {"battery_start_pct": 90},
            "vehicle": {"passengers": 0, "capacity": 4}}

    class Plans:
        def get(self, key):
            return {"plan": plan} if key == "test" else None

    app = FastAPI()
    app.include_router(create_manual_router(Plans(), tmp_path))
    stick = {"throttle": .36, "roll": 0, "pitch": 0, "flight_mode": "multirotor"}
    with TestClient(app) as client, client.websocket_connect("/api/simulation/manual") as ws:
        ws.send_json({"plan_id": "test", "altitude_m": 80})
        assert ws.receive_json()["type"] == "ready"
        ws.send_json({"sequence": 1, **stick})
        first = ws.receive_json()
        time.sleep(.22)
        ws.send_json({"sequence": 2, **stick})
        second = ws.receive_json()
    assert (first["type"], second["type"]) == ("state", "state"), second
    assert second["sample"]["time_s"] - first["sample"]["time_s"] >= .2, "the gap is flown whole, in one answer"
    lines = [json.loads(line) for line in next(tmp_path.glob("logs/runs/*/events.jsonl")).read_text("utf-8").splitlines()]
    times = [row["sample"]["time_s"] for row in (line.get("data") or line for line in lines) if "sample" in row]
    assert times[-1] == pytest.approx(second["sample"]["time_s"], abs=.002)
    steps = [later - earlier for earlier, later in zip(times, times[1:])]
    assert max(steps) <= STEPS_PER_CALL * STEP_SECONDS + 1e-6, "the run log keeps a line every 100 ms"


def test_a_slow_spell_is_not_flown_again_once_the_page_is_quick():
    # Two pictures a second for five seconds, then twenty: at most half a second of flight is caught up on.
    flown = list(flown_for([.5] * 10 + [.05] * 40))
    assert sum(flown[10:]) <= 40 * .05 + CARRY_SECONDS + 1e-9
    assert flown[13:] == pytest.approx([.05] * 37, abs=.004)


def test_the_ceiling_never_binds_on_a_page_that_is_keeping_up():
    # It is a ceiling, not a step size: at 20 Hz a message carries 50 ms and
    # always did, so raising it changed nothing for a page that was already fine.
    interval = 1 / 20
    assert int(interval / STEP_SECONDS) < STEPS_PER_MESSAGE


def test_the_clock_never_runs_ahead_of_real_time():
    for fps in (60, 30, 20, 12, 8):
        assert clock_rate(fps) <= 1.0 + 1e-9, f"{fps} messages a second outran the wall clock"


def test_a_slower_page_is_never_given_a_faster_clock():
    # Whole steps of 4 ms leave a sub-tenth-of-a-percent wobble between cadences
    # that all hold real time; what must never happen is the clock materially
    # improving as the page slows, which is the shape a mis-set ceiling makes.
    rates = [clock_rate(fps) for fps in (30, 20, 17, 15, 12, 10, 8, 6)]
    for faster, slower in zip(rates, rates[1:]):
        assert slower <= faster + .01, f"the clock rose from {faster:.3f} to {slower:.3f} as the page slowed"
