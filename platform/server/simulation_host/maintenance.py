"""Independent, read-only update page for the desktop dashboard port."""
from base64 import b64encode
from contextlib import contextmanager, ExitStack
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from select import select
import subprocess
import sys
import threading
import time

from server.simulation_host.network_access import preview_address

MODULE = "server.simulation_host.maintenance"
ROOT = Path(__file__).resolve().parents[3]
WEB = ROOT / "platform/web"
SOURCE = Path(__file__)
LOADED = SOURCE.stat().st_mtime_ns
# What the page shows, carried in it: nothing else is answered while the server is away.
PICTURES = {"ground": "shell/scenes/seoul.webp", "craft": "shell/scenes/seoul_craft.webp",
            "mark": "branding/aerodt-on-dark-1520.webp"}


@contextmanager
def _claim(root, port, name, timeout=0):
    """OS locks disappear on process exit, even after a crash."""
    folder = root / "data/workspace/settings"
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / f"web_{port}_{name}.lock").open("a+b") as stream:
        deadline = time.monotonic() + timeout
        while True:
            try:
                if os.name == "nt":
                    import msvcrt
                    stream.seek(0)
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except (BlockingIOError, PermissionError):
                if time.monotonic() >= deadline:
                    yield False
                    return
                time.sleep(.025)
        yield True


@contextmanager
def primary(root, port):
    with _claim(root, port, "primary", timeout=.5) as active:
        if not active:
            raise RuntimeError("다른 AeroDT 서버가 이 포트를 준비 중입니다.")
        with _claim(root, port, "handover", timeout=4) as acquired:
            if not acquired:
                raise RuntimeError("업데이트 안내 서버의 포트 반환을 기다리다 시간이 초과되었습니다.")
            yield


def ensure_standby(root, port):
    with _claim(root, port, "standby") as absent:
        if not absent:
            return
    subprocess.Popen([sys.executable, "-m", MODULE, str(port)], cwd=root,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), start_new_session=os.name != "nt")


def _outdated():
    """A standby waits for weeks while the page it reads moves on: one that knows an older form of this file would put
    the new page up with its places unfilled."""
    try:
        written = SOURCE.stat().st_mtime_ns
    except OSError:
        return False
    return written != LOADED and time.time_ns() - written > 2_000_000_000


def _page(started):
    """The first scene of the program (shell/scenes) in one piece, whatever of it can be read: its files may be on the
    way to being replaced."""
    def read(path):
        try:
            return (WEB / path).read_bytes()
        except OSError:
            return b""
    page = (WEB / "hosting/maintenance.html").read_text(encoding="utf-8")
    scene = re.sub(r"url\(\./[^)]*\)", "none", read("shell/scenes/scene.css").decode("utf-8"))
    parts = {"started": started, "tokens": read("design_system/tokens.css").decode("utf-8"), "scene": scene,
             "first": read("shell/scenes/first_scene.js").decode("utf-8")}
    parts.update((name, "data:image/webp;base64," + b64encode(read(path)).decode("ascii")) for name, path in PICTURES.items())
    for name, text in parts.items():
        page = page.replace("{{" + name + "}}", text)
    return page


def _handler():
    started = datetime.now(timezone(timedelta(hours=9))).isoformat(timespec="milliseconds")
    since = time.monotonic()
    page = _page(started)

    class UpdatePage(BaseHTTPRequestHandler):
        timeout = 3

        def log_message(self, *args):
            pass  # Never record URLs, cookies or form data.

        def respond(self):
            elapsed = int((time.monotonic() - since) * 1000)
            html = (self.command in ("GET", "HEAD") and
                    not self.path.startswith(("/healthz", "/api/", "/ws/")))
            if html:
                body = page.replace("{{elapsed}}", str(elapsed))
            else:
                body = json.dumps(dict(live=False, maintenance=True, started=started, elapsed_ms=elapsed))
            payload = body.encode("utf-8")
            self.send_response_only(503)
            self.send_header("Content-Type", ("text/html" if html else "application/json") + "; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Retry-After", "3")
            self.send_header("X-AeroDT-Maintenance", "1")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; "
                             "script-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(payload)

        do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = respond

    return UpdatePage


class _Listener(ThreadingHTTPServer):
    allow_reuse_address = os.name != "nt"
    daemon_threads = True
    slots = threading.BoundedSemaphore(32)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        pass  # A tab may leave while the page is still being written.


def serve(root, port, stop):
    """Until told to stop, or until a newer form of this file should take the place (True)."""
    with _claim(root, port, "standby") as owner:
        if not owner:
            return
        while not stop.is_set():
            with _claim(root, port, "primary") as idle:
                available = idle
            if not available:
                if _outdated():
                    return True
                stop.wait(.25)
                continue
            with _claim(root, port, "handover") as acquired, ExitStack() as stack:
                if not acquired:
                    stop.wait(.1)
                    continue
                try:
                    local = stack.enter_context(_Listener(("127.0.0.1", port), BaseHTTPRequestHandler))
                    handler = local.RequestHandlerClass = _handler()
                except OSError:
                    stop.wait(.25)
                    continue
                local.timeout = .1
                servers = [local]
                try:
                    address = preview_address(root, port)
                    if address:
                        network = stack.enter_context(_Listener((address, port), handler))
                        network.timeout = .1
                        servers.append(network)
                except (ValueError, OSError):
                    pass  # Never widen the configured interface.
                while not stop.is_set():
                    with _claim(root, port, "primary") as idle:
                        if not idle:
                            break
                    for server in select(servers, [], [], .1)[0]:
                        server.handle_request()


if __name__ == "__main__":
    if serve(ROOT, int(sys.argv[1]), threading.Event()):
        ensure_standby(ROOT, int(sys.argv[1]))
