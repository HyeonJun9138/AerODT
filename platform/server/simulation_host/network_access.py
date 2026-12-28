"""Serve the same development site on loopback and one configured interface."""

from contextlib import contextmanager, ExitStack
import errno
from ipaddress import IPv4Address
import json
import socket
import time

MAINTENANCE_PORT = 8766
# How long a page's connection stays open with nothing to carry. A map is quiet while somebody
# looks at it: after uvicorn's own five seconds every turn began with six new connections, a round
# trip each before the first tile. An idle one costs a socket and no work.
KEEP_ALIVE_SECONDS = 120


def add_network_options(parser):
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--network-address", metavar="IP", help="같은 웹 앱을 이 PC의 지정 IPv4 주소에도 열기")
    group.add_argument("--local-only", action="store_true", help="네트워크 주소를 열지 않고 이 PC에서만 실행")


def serve_dashboard(server, root, args, *, internal=False):
    """Apply the same explicit network opt-in to both desktop entry points."""
    local_only = internal or args.local_only or bool(args.host and not args.network_address)
    port = server.config.port
    with ExitStack() as stack:
        notice = getattr(server.config.app, "notice", None)
        if notice is not None:
            from server.simulation_host.release import register_release
            notice.version, notice.history = register_release(root, port)
            print(f"AeroDT v{notice.version}", flush=True)
            if port == MAINTENANCE_PORT:
                from server.simulation_host.maintenance import ensure_standby, primary
                if not local_only and not args.network_address:
                    ensure_standby(root, port)
                    # Keep serving maintenance while the dashboard's lifespan starts.
                    # Uvicorn consumes this list only after startup.complete.
                    sockets = []
                    lease = stack.enter_context(ExitStack())
                    def take_over():
                        lease.enter_context(primary(root, port))
                        bound = stack.enter_context(listeners(server.config.app, root, port))
                        if not bound:
                            local = stack.enter_context(socket.socket())
                            local.bind(("127.0.0.1", port))
                            bound = [local]
                        sockets.extend(bound)

                    server.config.app.before_listen = take_over
                    server.release_listener = lease.close
                    server.run(sockets=sockets)
                    return
                stack.enter_context(primary(root, port))
        sockets = stack.enter_context(listeners(server.config.app, root, port, address=args.network_address,
                                                local_only=local_only))
        if sockets:
            server.run(sockets=sockets)
        else:
            server.run()


def preview_address(root, port, *, address=None, local_only=False):
    """This PC's test address is operator data, never shipped in an image or source checkout."""
    if local_only:
        return None
    if not address:
        from data.simulation.storage_layout import host_workspace
        location = host_workspace(root) / "settings/network_access.json"
        if not location.is_file():
            return None
        settings = json.loads(location.read_text(encoding="utf-8-sig"))
        if not isinstance(settings, dict) or settings.get("enabled") is not True or settings.get("port") != port:
            return None
        address = settings.get("address")
    if not isinstance(address, str):
        raise ValueError("An explicit local IPv4 address is required.")
    addr = IPv4Address(address)
    if addr.is_loopback or addr.is_unspecified or addr.is_multicast or addr.is_reserved or addr.is_link_local:
        raise ValueError("Use a specific non-loopback IPv4 address assigned to this PC.")
    return str(addr)


@contextmanager
def listeners(app, root, port, *, address=None, local_only=False):
    """Keep the loopback dashboard available if a laptop disconnects or changes its IP."""
    with ExitStack() as stack:
        sockets = None
        try:
            target = preview_address(root, port, address=address, local_only=local_only)
            if target:
                network = stack.enter_context(socket.socket())
                # On a restart the previous process can still be closing its own socket.
                for attempt in range(21):
                    try:
                        network.bind((target, port))
                        break
                    except OSError as exc:
                        if exc.errno != errno.EADDRINUSE or attempt == 20:
                            raise
                        time.sleep(.15)
                local = stack.enter_context(socket.socket())
                local.bind(("127.0.0.1", port))
                app.network_listener = (target, port)
                sockets = [local, network]
                print(f"AeroDT 웹 http://{target}:{port}/ (로그인과 개발자 버전 허용, --local-only로 끄기)",
                      flush=True)
        except (OSError, ValueError) as exc:
            print(f"네트워크 주소를 열지 못해 이 PC에서만 실행합니다. {exc}", flush=True)
            stack.close()
        try:
            yield sockets
        finally:
            if sockets:
                app.network_listener = None
