"""Pair the camera publisher and monitor of one Reality View flight."""

import asyncio
import json
import math
import re
import struct
import subprocess
from contextlib import suppress

from fastapi import HTTPException, Query, Response, WebSocket, WebSocketDisconnect

from communication.web.flight_session import same_origin


MAX_FRAME_BYTES = 16 * 1024 * 1024  # The ASGI WebSocket limit, including the observation.


def independent_avc(frame, start):
    """SPS and PPS must precede an IDR picture in this Annex B access unit."""
    marker = b"\x00\x00\x01"
    cursor = frame.find(marker, start, start + 4)
    if cursor < start or (cursor != start and frame[start] != 0):
        return False
    sps = pps = False
    while cursor >= 0 and cursor + 4 < len(frame):
        kind = frame[cursor + 3] & 31
        if 1 <= kind <= 5:
            return kind == 5 and sps and pps
        sps |= kind == 7
        pps |= kind == 8
        cursor = frame.find(marker, cursor + 4)
    return False


def recording_header(frame):
    sequence, time = struct.unpack_from("<Id", frame, 4)
    if not math.isfinite(time) or time < 0:
        raise ValueError("Invalid camera time")
    observation = b""
    if frame.startswith(b"DRV2"):
        length = int.from_bytes(frame[16:20], "little")
        if not 1 <= length <= 48 * 1024 or not independent_avc(frame, 20 + length):
            raise ValueError("Invalid independent AVC camera exposure")
        observation = frame[20:20+length]
    elif frame[18:20] == b"\xff\xef" and frame[22:26] == b"ADTC":
        length = int.from_bytes(frame[20:22], "big") - 6
        if not 1 <= length <= 48 * 1024 or 26 + length > len(frame):
            raise ValueError("Invalid camera observation size")
        observation = frame[26:26+length]
    if observation and not isinstance(json.loads(observation), dict):
        raise ValueError("Invalid camera observation")
    return sequence, time, observation


class _Peer:
    def __init__(self, socket):
        self.socket = socket
        self.write_lock = asyncio.Lock()
        self.avc = socket.query_params.get("intra") == "avc"

    async def send(self, payload):
        # A peer may close while a frame from its partner is still in transit.
        async with self.write_lock:
            with suppress(WebSocketDisconnect, RuntimeError, OSError):
                if isinstance(payload, bytes):
                    await self.socket.send_bytes(payload)
                else:
                    await self.socket.send_text(payload)


class _Pair:
    def __init__(self, archive, session):
        self.publisher = self.receiver = None
        self.requested = 0
        self.capacity = 1
        self.credit = 0
        self.archive, self.session = archive, session
        self.recording = None
        self.record_lock = asyncio.Lock()

    async def start_recording(self):
        receiver = self.receiver
        async with self.record_lock:
            if receiver is None or receiver is not self.receiver:
                return
            if not self.recording:
                try:
                    self.recording = await asyncio.to_thread(self.archive.start, self.session)
                except OSError:
                    await receiver.send("recording-error")
                    return
            await receiver.send("recording:" + self.recording.run_id)

    async def stop_recording(self):
        async with self.record_lock:
            if self.recording:
                record, self.recording = self.recording, None
                try:
                    await asyncio.to_thread(record.finish)
                    state = "recorded:"
                except OSError:
                    state = "recording-error:"
                if self.receiver:
                    await self.receiver.send(state + record.run_id)

    async def record_frame(self, frame, header=None):
        async with self.record_lock:
            if not self.recording:
                return
            try:
                await asyncio.to_thread(self.recording.append, frame, *(header or recording_header(frame)))
            except (ValueError, OSError) as error:
                record, self.recording = self.recording, None
                with suppress(OSError):
                    await asyncio.to_thread(record.finish, "failed", str(error))
                if self.receiver:
                    await self.receiver.send("recording-error:" + record.run_id)

    async def request_next(self):
        while self.publisher and self.receiver and self.requested < min(self.credit, self.capacity):
            self.requested += 1
            await self.publisher.send("next-avc" if self.publisher.avc and self.receiver.avc else "next")

    async def receive(self, role, message):
        if role == "receiver":
            if message.get("text") == "jpeg":
                self.receiver.avc = False
                return True
            if self.archive and message.get("text") in ("record", "stop-recording"):
                if message["text"] == "record":
                    await self.start_recording()
                else:
                    await self.stop_recording()
                return True
            target = {"next": 1, "next2": 2}.get(message.get("text"))
            if target is None:
                return False
            if self.publisher:
                self.credit = max(self.credit, target)
                await self.request_next()
        else:
            frame = message.get("bytes") or b""
            if not 18 <= len(frame) <= MAX_FRAME_BYTES:
                return False
            avc = frame.startswith(b"DRV2")
            header = None
            if avc:
                if not self.publisher.avc:
                    return False
                try:
                    header = recording_header(frame)
                except (ValueError, RecursionError):
                    return False
            elif not (frame.startswith(b"DRV1") and frame[16:18] == b"\xff\xd8"):
                return False
            if self.receiver and self.requested:
                self.requested -= 1
                if avc and not self.receiver.avc:
                    await self.request_next()
                    return True
                self.credit -= 1
                receiver = self.receiver
                # Start the next exposure while this picture crosses the receiver link.
                await self.request_next()
                if self.recording:
                    await self.record_frame(frame, header)
                await receiver.send(frame)
        return True


def add_camera_stream(router, archive=None):
    pairs = {}

    @router.websocket("/reality-view/{session}/{role}")
    async def camera_stream(socket: WebSocket, session: str, role: str):
        if not same_origin(socket) or not re.fullmatch(r"[0-9a-f]{32}", session) or role not in ("publisher", "receiver"):
            await socket.close(code=1008)
            return
        await socket.accept()
        pair = pairs.setdefault(session, _Pair(archive, session))
        if getattr(pair, role) is not None:
            await socket.close(code=1008, reason="role in use")
            return
        peer = _Peer(socket)
        setattr(pair, role, peer)
        if role == "publisher":
            pair.capacity = 2 if socket.query_params.get("capacity") == "2" else 1
        try:
            if pair.receiver:
                await pair.receiver.send("online" if pair.publisher else "waiting")
            while True:
                message = await socket.receive()
                if message["type"] == "websocket.disconnect":
                    break
                if not await pair.receive(role, message):
                    await socket.close(code=1003, reason="invalid camera message")
                    break
        except (WebSocketDisconnect, OSError):
            pass
        finally:
            setattr(pair, role, None)
            await pair.stop_recording()
            pair.requested = 0
            pair.credit = 0
            if not pair.publisher and not pair.receiver:
                if pairs.get(session) is pair:
                    del pairs[session]
            elif pair.receiver:
                await pair.receiver.send("waiting")

    if archive is None:
        return

    @router.get("/camera-recordings")
    def recent_camera_recordings():
        return archive.recent()

    @router.get("/camera-recordings/{run_id}")
    def camera_index(run_id: str):
        try:
            return archive.describe(run_id)
        except FileNotFoundError as error:
            raise HTTPException(404) from error

    @router.get("/camera-recordings/{run_id}/frames/{number}")
    def recorded_camera_frame(run_id: str, number: int):
        packet, checksum = verified_frame(run_id, number)
        return Response(packet, media_type="application/octet-stream", headers={"X-Packet-SHA256": checksum})

    def verified_frame(run_id, number):
        try:
            return archive.frame(run_id, number)
        except (IndexError, FileNotFoundError) as error:
            raise HTTPException(404) from error
        except ValueError as error:
            raise HTTPException(409, "Recorded camera packet failed its integrity check") from error

    @router.get("/camera-recordings/{run_id}/frames/{number}/image")
    def recorded_camera_image(run_id: str, number: int):
        packet, _ = verified_frame(run_id, number)
        if packet.startswith(b"DRV1"):
            return Response(packet[16:], media_type="image/jpeg")
        try:
            import imageio_ffmpeg

            _, _, metadata = recording_header(packet)
            picture = subprocess.run(
                [imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-loglevel", "error", "-protocol_whitelist", "pipe",
                 "-max_pixels", "16777216", "-threads", "2", "-f", "h264", "-i", "pipe:0",
                 "-frames:v", "1", "-vf", "scale=in_range=full:out_range=full:in_color_matrix=bt709,format=rgb24",
                 "-threads", "2", "-f", "image2pipe", "-c:v", "png", "pipe:1"],
                input=memoryview(packet)[20+len(metadata):], capture_output=True, check=True, timeout=15,
            )
        except (ImportError, FileNotFoundError, RuntimeError) as error:
            raise HTTPException(503, "Recorded camera image decoder unavailable") from error
        except (ValueError, subprocess.SubprocessError) as error:
            raise HTTPException(409, "Could not decode the recorded camera picture") from error
        if not picture.stdout.startswith(b"\x89PNG\r\n\x1a\n"):
            raise HTTPException(409, "Recorded camera picture has no displayable image")
        return Response(picture.stdout, media_type="image/png")

    @router.get("/camera-recordings/{run_id}/navigation")
    def recorded_camera_navigation(run_id: str, start: int = Query(ge=0), count: int = Query(ge=1, le=128)):
        try:
            return archive.navigation(run_id, start, count)
        except FileNotFoundError as error:
            raise HTTPException(404) from error
