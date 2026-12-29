"""The room socket of 동시 접속 비행 (solutions/aam/aircraft_analysis/vehicle_twin/together.py).

A pilot's seat lasts as long as this socket. The browser sends `join` once (nickname, aircraft), is answered with its
seat and the gate it starts from, then sends its drawn aircraft's pose (`pose`) and is sent the others' (`peers`)
about ten times a second. Another exterior chosen at the gate is told once (`look`). Only where the aircraft are is carried; each screen keeps its own settings.
"""

import asyncio
from contextlib import suppress
from json import JSONDecodeError

from fastapi import WebSocket, WebSocketDisconnect

from communication.web.flight_session import message, same_origin
from foundation.steady_clock import steady_seconds

PEERS_PERIOD_S = .1
# Sent even when no one moved, so a pilot who just stood still or left is seen to.
QUIET_PERIOD_S = 1.
JOIN_TIMEOUT_S = 12.


async def serve_together(socket: WebSocket, room, look):
    """`room()` is the room of this site; `look(model, exterior)` checks the aircraft as the free flight lists it."""
    if not same_origin(socket):
        await socket.close(code=1008)
        return
    await socket.accept()
    seat = reader = None
    try:
        join = message(await asyncio.wait_for(socket.receive_json(), timeout=JOIN_TIMEOUT_S))
        if join.get("type") != "join":
            raise ValueError("닉네임과 기체를 먼저 보내 주세요.")
        here = room()
        model, exterior = look(join.get("model"), join.get("exterior"))
        seat, preview = await asyncio.to_thread(here.join, join.get("nickname"), model, exterior)
        summary = here.summary()
        await socket.send_json({"type": "seat", "seat": dict(seat.public(here.names), ticket=seat.ticket, number=seat.number),
                                "preview": preview, "count": summary["count"], "capacity": summary["capacity"]})
        reader = asyncio.create_task(socket.receive_json())
        due = steady_seconds()
        quiet = due + QUIET_PERIOD_S
        roster = None
        while True:
            await asyncio.wait({reader}, timeout=max(0., due - steady_seconds()))
            if reader.done():
                try:
                    packet = message(reader.result())
                    if packet.get("type") == "pose":
                        here.pose(seat.id, packet.get("pose"))
                    elif packet.get("type") == "look":
                        here.look(seat.id, *look(packet.get("model"), packet.get("exterior")))
                    elif packet.get("type") == "leave":
                        break
                except (ValueError, TypeError, JSONDecodeError):
                    pass
                reader = asyncio.create_task(socket.receive_json())
            now = steady_seconds()
            if now < due:
                continue
            due = now + PEERS_PERIOD_S
            peers = here.peers(seat.id)
            if peers is None:
                break
            ids = tuple(row["id"] for row in peers["peers"])
            if ids != roster or now >= quiet or any(row["pose"] for row in peers["peers"]):
                roster, quiet = ids, now + QUIET_PERIOD_S
                await socket.send_json({"type": "peers", **peers})
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except (ValueError, TypeError, RuntimeError, OSError) as exc:
        note = str(exc) if isinstance(exc, (ValueError, TypeError)) else "동시 접속을 이어갈 수 없습니다."
        with suppress(WebSocketDisconnect, RuntimeError, OSError):
            await socket.send_json({"type": "error", "message": note})
            await socket.close(code=1011)
    finally:
        if reader:
            reader.cancel()
            with suppress(asyncio.CancelledError, WebSocketDisconnect, ValueError, RuntimeError):
                await reader
        if seat is not None:
            room().leave(seat.id)
