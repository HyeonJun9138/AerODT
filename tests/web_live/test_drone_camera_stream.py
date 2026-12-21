import hashlib
import json
import struct
import subprocess

import pytest
from fastapi import APIRouter, FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient

from communication.web.domains.drone.camera_stream import MAX_FRAME_BYTES
from communication.web.domains.drone.camera_renderer import add_camera_renderer
from communication.web.domains.drone.camera_websocket import CameraWebSocketProtocol
from communication.web.domains.drone.flight_routes import create_drone_router
from data.python.aerodt.data.drone_camera_recording import DroneCameraRecordings, FRAMES, INDEX


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(create_drone_router(None, None))
    with TestClient(app) as browser:
        yield browser


def url(role, key="a" * 32):
    return f"/api/v1/drone/reality-view/{key}/{role}"


def frame(sequence):
    return struct.pack("<4sId", b"DRV1", sequence, sequence / 25) + b"\xff\xd8test\xff\xd9"


def avc_frame(sequence, picture):
    metadata = b'{"version":2,"sensors":{"imu":"sample"}}'
    return struct.pack("<4sIdI", b"DRV2", sequence, sequence / 25, len(metadata)) + metadata + picture


KEY_PICTURE = b"\0\0\0\1\x67a\0\0\1\x68b\0\0\1\x65c"


@pytest.mark.parametrize("source_flag,receiver_flag", [("", ""), ("?intra=avc", ""), ("", "?intra=avc")])
def test_original_jpeg_until_both_peers_accept_avc(client, source_flag, receiver_flag):
    with client.websocket_connect(url("publisher")+source_flag) as source, client.websocket_connect(url("receiver")+receiver_flag) as rx:
        assert rx.receive_text() == "online"
        rx.send_text("next")
        assert source.receive_text() == "next"
        source.send_bytes(frame(1))
        assert rx.receive_bytes() == frame(1)


def test_codec_downgrade_replaces_an_outstanding_avc_exposure(client):
    with client.websocket_connect(url("publisher")+"?intra=avc&capacity=2") as source, client.websocket_connect(url("receiver")+"?intra=avc") as rx:
        assert rx.receive_text() == "online"
        rx.send_text("next")
        assert source.receive_text() == "next-avc"
        rx.send_text("jpeg")
        rx.send_text("next2")
        assert source.receive_text() == "next"
        source.send_bytes(avc_frame(1, KEY_PICTURE))
        assert source.receive_text() == "next"
        source.send_bytes(frame(2))
        assert rx.receive_bytes() == frame(2)
        source.send_bytes(avc_frame(3, KEY_PICTURE.replace(b"\x65c", b"\x61c")))
        assert source.receive()["code"] == 1003


def test_independent_avc_can_be_verified_and_viewed_without_a_browser_codec(tmp_path):
    import imageio_ffmpeg

    picture = subprocess.check_output([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi",
        "-i", "testsrc2=size=64x48", "-frames:v", "1", "-c:v", "libx264", "-threads", "1", "-f", "h264", "pipe:1"])
    app = FastAPI()
    app.include_router(create_drone_router(None, None, DroneCameraRecordings(tmp_path)))
    with TestClient(app) as browser, browser.websocket_connect(url("publisher")+"?intra=avc") as source, browser.websocket_connect(url("receiver")+"?intra=avc") as rx:
        assert rx.receive_text() == "online"
        rx.send_text("record")
        run = rx.receive_text().split(":")[1]
        endpoint = "/api/v1/drone/camera-recordings/"+run
        for i, packet in enumerate((avc_frame(1, picture), frame(2))):
            rx.send_text("next")
            assert source.receive_text() == "next-avc"
            source.send_bytes(packet)
            assert rx.receive_bytes() == packet
            stored = browser.get(endpoint+f"/frames/{i}")
            assert stored.content == packet and stored.headers["X-Packet-SHA256"] == hashlib.sha256(packet).hexdigest()
        png = browser.get(endpoint+"/frames/0/image")
        assert png.headers["content-type"] == "image/png" and struct.unpack(">II", png.content[16:24]) == (64, 48)
        assert browser.get(endpoint+"/frames/1/image").content == frame(2)[16:]
        assert browser.get(endpoint+"/navigation?start=0&count=2").json() == [[.04, {"imu":"sample"}], [.08, None]]


def test_receiver_can_arrive_first_and_reconnect_to_the_same_flight(client):
    with client.websocket_connect(url("publisher", "b" * 32)) as other:
        with client.websocket_connect(url("receiver")) as receiver:
            assert receiver.receive_text() == "waiting"
            with client.websocket_connect(url("publisher")) as publisher:
                assert receiver.receive_text() == "online"
                receiver.send_text("next")
                receiver.send_text("next")  # still one outstanding capture
                assert publisher.receive_text() == "next"
                other.send_bytes(frame(100))
                publisher.send_bytes(frame(1))
                assert receiver.receive_bytes() == frame(1)
                publisher.send_bytes(frame(2))  # no credit, discarded
                publisher.send_bytes(b"invalid")  # synchronize on the publisher's own socket
                assert publisher.receive()["code"] == 1003
            assert receiver.receive_text() == "waiting"
        with client.websocket_connect(url("publisher")) as publisher:
            for sequence in (3, 4):
                with client.websocket_connect(url("receiver")) as receiver:
                    assert receiver.receive_text() == "online"
                    receiver.send_text("next")
                    assert publisher.receive_text() == "next"
                    publisher.send_bytes(frame(sequence))
                    assert receiver.receive_bytes() == frame(sequence)


def test_receiver_cannot_send_commands_or_replace_another_receiver(client):
    with client.websocket_connect(url("receiver")) as first:
        assert first.receive_text() == "waiting"
        with client.websocket_connect(url("receiver")) as duplicate:
            assert duplicate.receive()["code"] == 1008
        first.send_text("takeoff")
        assert first.receive()["code"] == 1003


def test_full_resolution_frames_above_two_mib_keep_their_bytes_and_respect_the_wire_limit(client):
    with client.websocket_connect(url("receiver")) as receiver, client.websocket_connect(url("publisher")) as publisher:
        assert receiver.receive_text() == "waiting"
        assert receiver.receive_text() == "online"
        packet = frame(84) + bytes(3 * 1024 * 1024)
        receiver.send_text("next")
        assert publisher.receive_text() == "next"
        publisher.send_bytes(packet)
        assert receiver.receive_bytes() == packet
        publisher.send_bytes(frame(85) + bytes(MAX_FRAME_BYTES))
        assert publisher.receive()["code"] == 1003


def test_high_resolution_receiver_can_request_one_exposure_ahead(client):
    with client.websocket_connect(url("publisher")) as publisher, client.websocket_connect(url("receiver")) as receiver:
        assert receiver.receive_text() == "online"
        receiver.send_text("next2")
        assert publisher.receive_text() == "next"
        publisher.send_bytes(frame(1))
        assert publisher.receive_text() == "next"
        assert receiver.receive_bytes() == frame(1)
        publisher.send_bytes(frame(2))
        assert receiver.receive_bytes() == frame(2)
        publisher.send_bytes(frame(3))  # No new credit. The receiver next sees the disconnect.
        publisher.send_bytes(b"invalid")
        assert publisher.receive()["code"] == 1003
        assert receiver.receive_text() == "waiting"


def test_two_frozen_exposures_require_both_publisher_capacity_and_receiver_credit(client):
    with client.websocket_connect(url("publisher")+"?capacity=2") as source, client.websocket_connect(url("receiver")) as rx:
        assert rx.receive_text() == "online"
        rx.send_text("next2")
        rx.send_text("next2")
        assert [source.receive_text(), source.receive_text()] == ["next", "next"]
        for seq in (10, 11):
            source.send_bytes(frame(seq))
        assert [rx.receive_bytes(), rx.receive_bytes()] == [frame(10), frame(11)]
        source.send_bytes(frame(12))
        source.send_bytes(b"invalid")
        assert source.receive()["code"] == 1003
        assert rx.receive_text() == "waiting"


@pytest.mark.parametrize(("path", "headers"), [
    (url("receiver", "short"), {}),
    (url("pilot"), {}),
    (url("receiver"), {"Origin": "https://other.example"}),
])
def test_camera_links_require_matching_origin_session_and_role(client, path, headers):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(path, headers=headers):
            pass


def test_opt_in_archive_replays_original_camera_packets_and_sensor_observations(tmp_path):
    app = FastAPI()
    app.include_router(create_drone_router(None, None, DroneCameraRecordings(tmp_path)))
    api = "/api/v1/drone/camera-recordings"
    sensors = {"imu": [[3, 0.04, 0, 0, 0, 0, 0, -9.81]], "reference": [37.54, 127.07, 0]}
    header = json.dumps({"version": 2, "sensors": sensors}, separators=(",", ":")).encode()
    packet = frame(1)[:18] + struct.pack(">HH4s", 0xffef, 6+len(header), b"ADTC") + header + frame(1)[18:]
    with TestClient(app) as browser:
        with browser.websocket_connect(url("publisher")) as source, browser.websocket_connect(url("receiver")) as rx:
            assert rx.receive_text() == "online"
            rx.send_text("next")
            assert source.receive_text() == "next"
            source.send_bytes(frame(0))
            assert rx.receive_bytes() == frame(0) and browser.get(api).json() == []
            rx.send_text("record")
            state, run_id = rx.receive_text().split(":")
            assert state == "recording"
            record = f"{api}/{run_id}"
            for raw in (packet, frame(2)):
                rx.send_text("next")
                assert source.receive_text() == "next"
                source.send_bytes(raw)
                assert rx.receive_bytes() == raw
            assert browser.get(record).json()["frames"] == [[1, 0.04], [2, 0.08]]
            rx.send_text("stop-recording")
            assert rx.receive_text() == "recorded:" + run_id
        assert browser.get(api).json()[0]["status"] == "completed"
        original = browser.get(record + "/frames/0")
        assert original.content == packet
        assert original.headers["x-packet-sha256"] == hashlib.sha256(packet).hexdigest()
        assert browser.get(record + "/navigation?start=0&count=2").json() == [[0.04, sensors], [0.08, None]]
        assert browser.get(record + "/navigation?start=1&count=1").json() == [[0.08, None]]
        assert browser.get(record + "/frames/2").status_code == 404
        assert browser.get(record + "/frames/-1").status_code == 404
        assert browser.get(record + "/navigation?start=0&count=129").status_code == 422
        assert browser.get(api + "/manifest.json").status_code == 404
        directory = tmp_path / "logs/runs" / run_id
        with (directory / INDEX).open("ab") as index:
            index.write(b"torn row")
        assert browser.get(record).json()["count"] == 2
        with (directory / FRAMES).open("r+b") as frames:
            frames.write(b"?")
        assert browser.get(record + "/frames/0").status_code == 409
        assert browser.get(record + "/frames/1").content == frame(2)


def test_archive_failure_keeps_live_stream_and_last_complete_frames(tmp_path):
    app = FastAPI()
    app.include_router(create_drone_router(None, None, DroneCameraRecordings(tmp_path)))
    with TestClient(app) as browser, browser.websocket_connect(url("publisher")) as source, browser.websocket_connect(url("receiver")) as rx:
        assert rx.receive_text() == "online"
        rx.send_text("record")
        _, run_id = rx.receive_text().split(":")
        rx.send_text("next2")
        assert source.receive_text() == "next"
        source.send_bytes(frame(5))
        assert source.receive_text() == "next" and rx.receive_bytes() == frame(5)
        source.send_bytes(frame(5))
        assert rx.receive_text() == "recording-error:" + run_id and rx.receive_bytes() == frame(5)
        rx.send_text("next")
        assert source.receive_text() == "next"
        source.send_bytes(frame(6))
        assert rx.receive_bytes() == frame(6)
        index = browser.get("/api/v1/drone/camera-recordings/" + run_id).json()
        assert index["status"] == "failed" and index["frames"] == [[5, 0.2]]


def test_receiver_renderer_uses_the_local_installation_and_pinned_fallback(tmp_path):
    spec = dict(version="0.180.0", files={"build/three.module.js": "hash"}, cdn="https://cdn.jsdelivr.net/npm/three@0.180.0/")
    app, router = FastAPI(), APIRouter(prefix="/api/v1/drone")
    add_camera_renderer(router, tmp_path, spec)
    app.include_router(router)
    base = "/api/v1/drone/camera-renderer/0.180.0/"
    with TestClient(app) as browser:
        missing = browser.get(base + "build/three.module.js", follow_redirects=False)
        assert missing.status_code == 307
        assert missing.headers["location"] == spec["cdn"] + "build/three.module.js"
        (tmp_path / "build").mkdir()
        (tmp_path / "build/three.module.js").write_text("export const REVISION = '180';", encoding="utf8")
        local = browser.get(base + "build/three.module.js", follow_redirects=False)
        assert local.status_code == 200 and local.headers["content-type"].startswith("text/javascript")
        assert "REVISION" in local.text and "immutable" in local.headers["cache-control"]
        assert browser.get(base + "package.json").status_code == 404


def test_camera_handshake_negotiates_only_nonredundant_extensions():
    from unittest.mock import patch
    from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol
    from websockets.datastructures import Headers
    from websockets.extensions.permessage_deflate import ServerPerMessageDeflateFactory
    from websockets.http11 import Request
    from websockets.server import ServerProtocol

    for path, compressed in [(url("publisher") + "?v=1", False), ("/api/v1/drone/flight", True)]:
        connection = ServerProtocol(extensions=[ServerPerMessageDeflateFactory()])
        protocol = CameraWebSocketProtocol.__new__(CameraWebSocketProtocol)
        protocol.conn = connection
        request = Request(path, Headers({
            "Host": "localhost", "Connection": "Upgrade", "Upgrade": "websocket",
            "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Extensions": "permessage-deflate",
        }))
        with patch.object(WebSocketsSansIOProtocol, "handle_connect", autospec=True) as upgrade:
            protocol.handle_connect(request)
            upgrade.assert_called_once()
        reply = connection.accept(request)
        assert reply.status_code == 101
        assert ("Sec-WebSocket-Extensions" in reply.headers) == compressed


def test_camera_wasm_is_local_pinned_and_optional(tmp_path):
    spec = dict(version="1.2.8", files={"dist/codec.wasm": "hash"})
    app, router = FastAPI(), APIRouter(prefix="/api/v1/drone")
    add_camera_renderer(router, tmp_path, spec, "camera-jpeg")
    app.include_router(router)
    with TestClient(app) as browser:
        url = "/api/v1/drone/camera-jpeg/1.2.8/dist/codec.wasm"
        assert browser.get(url).status_code == 404
        (tmp_path / "dist").mkdir()
        (tmp_path / "dist/codec.wasm").write_bytes(b"\0asm")
        assert browser.get(url).headers["content-type"] == "application/wasm"
        assert browser.get(url.replace("1.2.8", "latest")).status_code == 404
