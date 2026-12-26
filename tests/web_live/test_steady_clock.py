"""The simulation is paced by a fine clock on a fixed schedule, not by the event loop's coarse one.

On Windows before Python 3.13 `time.monotonic()`, and with it asyncio's `loop.time()`, moves in
15.6 ms steps. Paced by it the drone flight stepped every 46.9 ms instead of every 40 and a
hand-flown UAM was advanced 44, 48, 60 or 64 ms for messages 50 ms apart (2026-11-21, measured on
the dashboard server; foundation/steady_clock.py).
"""
import ast
import asyncio
import threading
import time
from pathlib import Path

import pytest
from fastapi import FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient

from communication.web import flight_session
from communication.web.domains.drone.flight_routes import create_drone_router
from communication.web.flight_session import CATCH_UP_STEPS, PERIOD_S
from foundation.steady_clock import FixedStepSchedule, steady_seconds

ROOT = Path(__file__).resolve().parents[2]


class Clock:
    def __init__(self, at=100.):
        self.at = at

    def __call__(self):
        return self.at


def test_the_steady_clock_is_fine_and_never_goes_back():
    readings = [steady_seconds() for _ in range(2000)]
    assert all(later >= earlier for earlier, later in zip(readings, readings[1:]))
    assert time.get_clock_info('perf_counter').resolution <= 1e-4
    # Something happens between two readings a millisecond apart: the coarse clock answers the same.
    start = steady_seconds()
    while steady_seconds() - start < .002:
        pass
    assert steady_seconds() - start < .012


def test_steps_come_due_one_period_apart_whenever_they_are_asked_for():
    clock = Clock()
    schedule = FixedStepSchedule(.04, now=clock)
    assert schedule.due() == 0 and schedule.wait_s() == pytest.approx(.04)
    taken = []
    # Looked at every 7 ms, late by up to that: the steps stay on the 40 ms marks.
    for _ in range(403):
        clock.at += .007
        if schedule.due():
            taken.append(clock.at)
    gaps = [later - earlier for earlier, later in zip(taken, taken[1:])]
    assert len(taken) == 70
    assert min(gaps) >= .035 - 1e-9 and max(gaps) <= .042 + 1e-9
    assert (taken[-1] - taken[0]) / (len(taken) - 1) == pytest.approx(.04, abs=1e-4)


def test_a_late_step_does_not_push_the_ones_after_it():
    clock = Clock()
    schedule = FixedStepSchedule(.04, now=clock)
    clock.at += .055                       # 15 ms late
    assert schedule.due() == 1
    assert schedule.wait_s() == pytest.approx(.025)   # the next is still on its mark
    clock.at += .025
    assert schedule.due() == 1


def test_a_short_stall_is_made_up_and_a_long_one_is_not_run_after():
    clock = Clock()
    schedule = FixedStepSchedule(.04, catch_up=3, now=clock)
    clock.at += .09                        # two periods and a bit
    assert schedule.due() == 2
    assert schedule.wait_s() == pytest.approx(.03)
    clock.at += 1.                         # a second's stall: three steps, then on from now
    assert schedule.due() == 3
    assert schedule.wait_s() == pytest.approx(.04)
    assert schedule.due() == 0


def test_a_schedule_needs_a_period_and_a_step_to_take():
    for period in (0, -1, float('nan')):
        with pytest.raises(ValueError):
            FixedStepSchedule(period)
    with pytest.raises(ValueError):
        FixedStepSchedule(.04, catch_up=0)


class RecordingFlight:
    """Stands in for a drone flight: remembers how each step was asked for and when."""
    logger = None

    def __init__(self):
        self.steps, self.at, self.time_s, self.closed = [], [], 0., False

    def snapshot(self):
        return {'time_s': self.time_s}

    def step(self, elapsed_s):
        self.steps.append(elapsed_s)
        self.at.append(time.perf_counter())
        self.time_s += elapsed_s
        return {'time_s': self.time_s}

    def set_input(self, value):
        pass

    def clear_input(self):
        pass

    def close(self, error=None):
        self.closed = True


def fly(seconds, flight):
    app = FastAPI()
    app.include_router(create_drone_router(lambda family='multirotor': {}, lambda request: flight))
    reports = []
    with TestClient(app) as client, client.websocket_connect('/api/v1/drone/flight') as socket:
        socket.send_json({'type': 'start'})
        assert socket.receive_json()['type'] == 'ready'
        end = time.perf_counter() + seconds
        while time.perf_counter() < end:
            reports.append(socket.receive_json())
    return reports


def test_campus_camera_steps_and_keeps_imu_while_its_first_network_report_is_held():
    async def trial():
        advanced, closed = threading.Event(), threading.Event()
        release, blocked = asyncio.Event(), asyncio.Event()
        controls = asyncio.Queue()
        threads, delivered = set(), asyncio.Queue()
        reports = []

        class Flight(RecordingFlight):
            def step(self, elapsed_s):
                threads.add(threading.get_ident())
                state = super().step(elapsed_s)
                sequence = len(self.steps)
                state['camera_imu'] = [[sequence, state['time_s'], 0, 0, 0, 0, 0, -9.8]]
                if sequence >= 5:
                    advanced.set()
                return state

            def close(self, error=None):
                threads.add(threading.get_ident())
                closed.set()

        class Socket:
            headers, scope = {}, {}

            async def accept(self):
                pass

            async def receive_json(self):
                item = await controls.get()
                if item is None:
                    raise WebSocketDisconnect()
                return item

            async def send_json(self, packet):
                if packet['type'] == 'state' and not blocked.is_set():
                    blocked.set()
                    await release.wait()
                reports.append(packet)
                await delivered.put(packet)

        await controls.put({'type': 'start', 'family': 'multirotor', 'model': 'camera',
                            'urban_trial': 'campus_lakeside'})
        app = create_drone_router(lambda: {}, lambda request: Flight())
        endpoint = next(route.endpoint for route in app.routes if route.path.endswith('/flight'))
        task = asyncio.create_task(endpoint(Socket()))
        try:
            await asyncio.wait_for(blocked.wait(), 2)
            assert await asyncio.to_thread(advanced.wait, 1), 'a stalled writer stopped the physics clock'
            release.set()
            while len(reports) < 3:
                await asyncio.wait_for(delivered.get(), 2)
            one, latest = reports[1:3]
            assert one['frame'] == 1 and latest['frame'] >= 5
            assert [row[0] for row in latest['state']['camera_imu']] == list(range(2, latest['frame'] + 1))
        finally:
            release.set()
            await controls.put(None)
            await asyncio.wait_for(task, 2)
        assert closed.is_set() and len(threads) == 1 and threading.get_ident() not in threads

    asyncio.run(trial())


def test_the_drone_flight_is_stepped_by_the_same_flight_time_every_step():
    flight = RecordingFlight()
    reports = fly(2., flight)
    assert flight.closed
    assert len(flight.steps) >= 30
    # Every step covers exactly one period, whatever the wall clock did meanwhile.
    assert set(flight.steps) == {PERIOD_S}
    times = [report['state']['time_s'] for report in reports if report.get('type') == 'state']
    assert all(later - earlier == pytest.approx(PERIOD_S) for earlier, later in zip(times, times[1:]))
    # And the flight keeps the wall clock: the schedule is laid out from the start, not from when
    # each step finished. Three coarse ticks a step ran it at 0.85 of real time's rate, which over
    # these two seconds is 0.29 s short; the allowance is one stall of the machine running the test.
    span = flight.at[-1] - flight.at[0]
    assert (len(flight.at) - 1) * PERIOD_S == pytest.approx(span, abs=.13)


def test_the_drone_flight_makes_up_no_more_of_a_stall_than_one_step_used_to_cover():
    # One step used to be stretched to at most 0.12 s; the same much is now made up in whole steps.
    assert CATCH_UP_STEPS * PERIOD_S == pytest.approx(.12)


@pytest.mark.usefixtures('legacy_manual_model')
def test_a_hand_flown_uam_is_advanced_by_the_time_between_its_messages(monkeypatch, tmp_path):
    from communication.web.domains.uam import manual_routes
    now = [100.]
    monkeypatch.setattr(manual_routes, 'steady_seconds', lambda: now[0])
    plan = {'control_mode': 'manual', 'legs': [{'path': [[127, 37, 30]]}], 'totals': {'battery_start_pct': 90},
            'vehicle': {'passengers': 0, 'capacity': 4}}

    class Plans:
        def get(self, key):
            return {'plan': plan} if key == 'test' else None

    app = FastAPI()
    app.include_router(manual_routes.create_manual_router(Plans(), tmp_path))
    advances = []
    with TestClient(app) as client, client.websocket_connect('/api/simulation/manual') as socket:
        socket.send_json({'plan_id': 'test', 'altitude_m': 80})
        ready = socket.receive_json()
        assert ready['type'] == 'ready'
        shown = ready['sample']['time_s']
        for sequence in range(1, 61):
            now[0] += .05                  # a message every 50 ms
            socket.send_json({'sequence': sequence, 'throttle': .36, 'roll': 0, 'pitch': 0, 'flight_mode': 'multirotor'})
            reply = socket.receive_json()
            assert reply['type'] == 'state'
            advances.append(round((reply['sample']['time_s'] - shown) * 1000))
            shown = reply['sample']['time_s']
        socket.send_json({'type': 'stop'})
    # Whole 4 ms steps either side of 50 ms and nothing further off. By the coarse clock the same
    # messages were advanced 44, 48, 60 or 64 ms.
    assert set(advances) <= {48, 52}, sorted(set(advances))
    assert sum(advances) == pytest.approx(60 * 50, abs=4)


@pytest.mark.parametrize('path', [
    'communication/web/flight_session.py',
    'communication/web/domains/uam/manual_routes.py',
])
def test_flight_routes_do_not_pace_by_the_coarse_clocks(path):
    tree = ast.parse((ROOT / path).read_text(encoding='utf-8'))
    coarse = [node.attr for node in ast.walk(tree) if isinstance(node, ast.Attribute)
              and (node.attr == 'monotonic' or (node.attr == 'time' and isinstance(node.value, ast.Name) and node.value.id == 'loop'))]
    assert coarse == [], f'{path} reads a clock that moves in 15.6 ms steps on the server'
    assert 'steady_seconds' in (ROOT / path).read_text(encoding='utf-8')
    assert hasattr(flight_session, 'FixedStepSchedule')
