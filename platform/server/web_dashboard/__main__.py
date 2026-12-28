"""Run with python main.py -m server.web_dashboard from the repository."""
import argparse
import uvicorn
from foundation import native
if __name__ == '__main__' and not native.prepare():  # the imports below load the calculations
    raise SystemExit(1)
from communication.web.domains.drone.camera_websocket import CameraWebSocketProtocol
from server.web_dashboard.application import ROOT, create_app, load_config
from server.simulation_host.desktop import local_portal
from server.simulation_host.network_access import KEEP_ALIVE_SECONDS, add_network_options, serve_dashboard
from server.simulation_host.release import NoticeServer
from server.simulation_host.desktop_storage import check_desktop_port, desktop_paths, desktop_storage


def main():
    parser = argparse.ArgumentParser(description="AeroDT Web Live Twin")
    parser.add_argument("--config")
    parser.add_argument("--host")
    parser.add_argument("--port", type=int)
    add_network_options(parser)
    parser.add_argument("--buildings", action="store_true", help="로컬 Cesium 인증으로 근접 3D 건물 표시")
    parser.add_argument("--opensky", action="store_true", help="로컬 인증정보로 실제 OpenSky 수집 활성화")
    parser.add_argument("--vworld", action="store_true", help="로컬 브이월드 키로 국내 영상과 건물 자료 선택 가능")
    parser.add_argument("--saved-satellites", help="저장 GP .json.gz 사용, CelesTrak 네트워크 요청 비활성")
    parser.add_argument("--fixture-aircraft", action="store_true", help="명시적으로 표시된 시험 항공기 입력")
    parser.add_argument("--fixture-satellites", action="store_true", help="명시적으로 표시된 시험 위성 궤도 입력")
    parser.add_argument("--fixture-satellite-count", type=int, default=24)
    args = parser.parse_args()
    config = load_config(args.config)
    if args.host is not None and args.host not in ("127.0.0.1", "localhost"):
        parser.error("--host에는 루프백 주소만 허용합니다. 테스트할 주소는 --network-address로 지정하세요.")
    config["host"] = args.host or "127.0.0.1"
    config["port"] = args.port if args.port is not None else config["port"]
    if not 1 <= config["port"] <= 65535:
        parser.error("port must be between 1 and 65535")
    check_desktop_port(parser, ROOT, config["port"], custom=bool(config.get("workspace_directory")))
    with desktop_storage(ROOT, config["port"]):
        if not config.get("workspace_directory"):
            desktop_paths(ROOT, config["port"], config)
        run_dashboard(args, config)


def run_dashboard(args, config):
    if args.saved_satellites:
        config['saved_satellites'] = args.saved_satellites
        config['celestrak_enabled'] = False
    if args.buildings:
        from server.web_dashboard.credentials import configure_cesium
        configure_cesium()
        config['buildings_enabled'] = True
    if args.opensky:
        from server.web_dashboard.credentials import configure_opensky
        configure_opensky()
        config['opensky_enabled'] = True
    if args.vworld:
        from server.web_dashboard.credentials import configure_vworld
        configure_vworld()
        config['vworld_enabled'] = True
    if args.fixture_aircraft:
        config["fixture_mode"] = True
    if args.fixture_satellites:
        config["fixture_satellites"] = True
        config["fixture_satellite_count"] = args.fixture_satellite_count
    app = local_portal(create_app(config), ROOT, config["port"])
    server = NoticeServer(uvicorn.Config(app, host="127.0.0.1", port=config["port"], proxy_headers=False,
                                          workers=1, ws=CameraWebSocketProtocol, timeout_graceful_shutdown=5,
                                          timeout_keep_alive=KEEP_ALIVE_SECONDS))
    serve_dashboard(server, ROOT, args)


if __name__ == "__main__":
    main()
