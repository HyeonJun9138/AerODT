"""Opt-in Docker entry point. The local main.py launcher does not use it."""

import argparse
from contextlib import ExitStack
from pathlib import Path
import socket
import sys

from user_application.apps.simulation_host.provision import SOCKET

WORKER = SOCKET + "/worker.sock"


def check(role):
    # Keep probes light. No login, World allocation, ingestion or engine initialization.
    if role == "worker":
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        endpoint = WORKER
        path = "/readyz"
    else:
        conn = socket.socket()
        endpoint = ("127.0.0.1", 8080)
        path = "/healthz"
    with conn:
        conn.settimeout(4)
        conn.connect(endpoint)
        conn.sendall(f"GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n".encode())
        with conn.makefile("rb") as response:
            return 0 if response.readline(128).split()[1:2] == [b"200"] else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    roles = ("portal", "worker")
    parser.add_argument("role", choices=roles + ("check",))
    parser.add_argument("target", nargs="?", choices=roles)
    args = parser.parse_args()
    if args.role == "check":
        if args.target is None:
            parser.error("Specify the container role to check.")
        return check(args.target)
    if args.target:
        parser.error("Only check accepts a target.")

    import uvicorn
    from communication.web.domains.drone.camera_websocket import CameraWebSocketProtocol
    options = dict(workers=1, access_log=False, log_level="warning", proxy_headers=False, ws=CameraWebSocketProtocol,
                   timeout_graceful_shutdown=15)
    with ExitStack() as stack:
        listeners = None
        if args.role == "portal":
            from user_application.apps.simulation_host.portal import from_environment
            options.update(host="0.0.0.0", port=8080, ws_max_size=4096)
            app = from_environment()
        else:
            from user_application.apps.simulation_host.worker import from_environment
            path = Path(WORKER)
            if path.is_socket():
                path.unlink()
            control = stack.enter_context(socket.socket(socket.AF_UNIX))
            control.bind(WORKER)
            path.chmod(0o600)
            internal = stack.enter_context(socket.socket())
            internal.bind(("127.0.0.1", 0))
            app = from_environment(f"http://127.0.0.1:{internal.getsockname()[1]}")
            listeners = [control, internal]
        server = uvicorn.Server(uvicorn.Config(app, **options))
        server.run(sockets=listeners)
    return 0 if server.started else 1


if __name__ == "__main__":
    sys.exit(main())
