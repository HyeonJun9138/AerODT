"""Fixed-step browser flight session shared by civil simulators."""

import asyncio
from collections import deque
from contextlib import suppress
from json import JSONDecodeError
from urllib.parse import urlsplit

from fastapi import WebSocket, WebSocketDisconnect

from foundation.steady_clock import FixedStepSchedule, steady_seconds


PERIOD_S = .04
# A stall is made up for by at most this many steps at once; the rest of it the flight is late by.
CATCH_UP_STEPS = 3
INPUT_TIMEOUT_S = .36
# Conservative budget for a shared event loop. A dedicated owner has the
# remainder of its own publication period, leaving time for control messages.
PLAYBACK_WORK_S = PERIOD_S / 2
OWNER_WORK_S = PERIOD_S * .95


def _boundary(state):
    mission = state.get("mission", {})
    return (state["phase"], state.get("grounded"), mission.get("test_phase"),
            mission.get("index"), mission.get("complete"),
            # The step after an order at the gate carries the walks of the passengers, once.
            state.get("ground_service", {}).get("stage"))


async def _accelerated_state(flight, previous, speed, *, budget_s=PLAYBACK_WORK_S):
    """Fly whole control steps up to the wall budget, publish one observed pose."""
    # Only the owner itself may offer batching. A flight recorder wrapping the
    # process must still see every step, even if it delegates other attributes.
    step_batch = getattr(type(flight), "step_batch", None)
    if step_batch is not None:
        return step_batch(flight, previous["time_s"], _boundary(previous), speed, budget_s)
    return await _advance_steps(flight, previous["time_s"], _boundary(previous), speed, budget_s)


async def _advance_steps(flight, last_time, boundary, speed, budget_s):
    began = steady_seconds()
    imu = []
    for count in range(1, speed+1):
        step_at = steady_seconds()
        state = flight.step(PERIOD_S)
        if state.get("camera_imu"):
            imu.extend(state["camera_imu"])
        now = steady_seconds()
        if (state['time_s'] == last_time or _boundary(state) != boundary
                or count == speed or now-began + (now-step_at) >= budget_s):
            return {**state, "camera_imu": imu} if imu else state
        last_time = state['time_s']
        await asyncio.sleep(0)


def same_origin(socket):
    origin = socket.headers.get("origin")
    if not origin:
        return True
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    return parsed.scheme in {"http", "https"} and parsed.netloc == socket.headers.get("host")


def message(value):
    if not isinstance(value, dict):
        raise ValueError("요청 형식이 올바르지 않습니다.")
    return value


async def serve_flight(socket: WebSocket, open_flight, *, independent=None):
    if not same_origin(socket):
        await socket.close(code=1008)
        return
    await socket.accept()
    try:
        start = message(await asyncio.wait_for(socket.receive_json(), timeout=12.0))
        if start.get("type") != "start":
            raise ValueError("기체와 임무를 먼저 선택하세요.")
        from communication.web.flight_publication import publish_independently
        await publish_independently(socket, _drive_flight, open_flight, start,
                                    coalesce=bool(independent and independent(start)))
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except (ValueError, TypeError, RuntimeError, OSError) as exc:
        # Asset and native build paths are for the local server log.
        note = str(exc) if isinstance(exc, (ValueError, TypeError)) else "드론 비행을 시작하거나 계속할 수 없습니다."
        with suppress(WebSocketDisconnect, RuntimeError, OSError):
            await socket.send_json({"type": "error", "message": note})
            await socket.close(code=1011)


async def _drive_flight(socket, open_flight, start):
    flight = reader = None
    error = None
    try:
        flight = open_flight(start)
        frame = 0
        state = flight.snapshot()
        # Recent frames already sent to this socket may be acknowledged by
        # the camera after PNG encoding. They never feed motion commands.
        camera_frames = deque([(frame, state)], maxlen=375)
        await socket.send_json({"type": "ready", "run_id": flight.logger.run_id if flight.logger else None,
                                "frame": frame, "state": state,
                                **({"instruments": flight.instruments()} if hasattr(flight, "instruments") else {})})
        # The flight is stepped by the same 40 ms of its own time on a fixed schedule, and every
        # step is reported; the browser draws between reports by the flight time each carries
        # (flight_timeline.js). Neither sets the other's pace. The event loop's own clock moves
        # in 15.6 ms steps here: paced by it a step ran every 46.9 ms, covered 45 to 48 ms of
        # flight, and reports arrived 30 to 66 ms apart (foundation/steady_clock.py).
        schedule = FixedStepSchedule(PERIOD_S, catch_up=CATCH_UP_STEPS)
        last_input = None
        reader = asyncio.create_task(socket.receive_json())
        while True:
            await asyncio.wait({reader}, timeout=schedule.wait_s())
            if reader.done():
                try:
                    request = message(reader.result())
                    if request.get("type") == "input":
                        flight.set_input(request.get("input"))
                        last_input = steady_seconds()
                    elif request.get("type") == "action":
                        action, value = request.get("action"), request.get("value")
                        if action == "photo":
                            capture = next((state for seq, state in reversed(camera_frames) if seq == value), None)
                            if capture is None:
                                raise ValueError("촬영 시각이 지나서 기록을 연결할 수 없습니다.")
                            flight.capture(capture)
                        else:
                            flight.action(action, value)
                    else:
                        raise ValueError("알 수 없는 조종 요청입니다.")
                except (ValueError, TypeError, JSONDecodeError) as exc:
                    await socket.send_json({"type": "notice", "message": str(exc)})
                reader = asyncio.create_task(socket.receive_json())
            steps = schedule.due()
            if steps and last_input is not None and steady_seconds() - last_input > INPUT_TIMEOUT_S:
                flight.clear_input()
                last_input = None
            speed = getattr(flight, 'playback_speed', 1)
            # A delayed fast session gets one bounded batch on this beat. No
            # accumulated wall-time debt is turned into a burst of packets.
            for _ in range(min(steps, 1) if speed > 1 else steps):
                state = (await _accelerated_state(flight, state, speed, budget_s=OWNER_WORK_S) if speed > 1
                         else flight.step(PERIOD_S))
                frame += 1
                camera_frames.append((frame, state))
                await socket.send_json({"type": "state", "frame": frame, "state": state})
    except (ValueError, TypeError, RuntimeError, OSError) as exc:
        error = str(exc)
        raise
    finally:
        if reader:
            reader.cancel()
            with suppress(asyncio.CancelledError, WebSocketDisconnect, ValueError, RuntimeError):
                await reader
        if flight:
            flight.close(error)
