"""Compose one dashboard inside an operator's resource-limited container."""

import os
from pathlib import Path
import sys
import time

import psutil

from communication.web.simulation_host.runtime_routes import install_runtime_routes
from data.simulation.workspace_seed import seed_simulation_workspace
from user_application.apps.simulation_host.provision import PROFILES, valid_origin
from user_application.apps.web_dashboard import credentials
from user_application.apps.web_dashboard.application import ROOT, create_app
from user_application.apps.web_dashboard.resource_budget import cgroup_limits


def provider_settings(secrets):
    enabled = {}
    for name, load in (("vworld", credentials.configure_vworld), ("cesium", credentials.configure_cesium),
                       ("opensky", credentials.configure_opensky), ("datago", credentials.configure_datago)):
        secret = secrets / name
        if secret.is_file():
            load(path=secret)
        enabled[name] = secret.is_file()
    return dict(vworld_enabled=enabled["vworld"], buildings_enabled=enabled["cesium"],
                opensky_enabled=enabled["opensky"], airspace_enabled=enabled["datago"] or enabled["vworld"])


def create_worker(*, profile, origin, idle_seconds, secrets=Path("/run/secrets"), workspace=None):
    limits = PROFILES[profile]
    directory = workspace or ROOT / "data/workspace"
    seed_simulation_workspace(directory, Path("/opt/network"))
    providers = provider_settings(secrets)
    settings = dict(workspace_directory=str(directory), cache_directory=str(directory / "live_ingestion"),
                    private_design_volume=True,
                    research_pin_file=str(secrets / "research_pin") if (secrets / "research_pin").is_file() else None,
                    simulation_workspace_limit=limits["tabs"], simulation_workspace_idle_seconds=idle_seconds,
                    scenario_physics_workers=limits["physics_workers"], vworld_domain=valid_origin(origin),
                    camera_detection_python=sys.executable, physical_uam_url="", vworld_prefetch_radius_m=0,
                    runtime_only=True, radio_cesium_directory=str(ROOT / "user_application/web/engine/cesium/Build/Cesium"),
                    celestrak_enabled=False, **providers)
    # Live acquisition is opt-in. Starting a fleet of operators must not multiply polls by default.
    app = create_app(settings, sources=None if providers["opensky_enabled"] else ())
    budget = app.state.resource_budgets
    started = time.monotonic()
    process = psutil.Process()
    process.cpu_percent()

    def resources():
        usage = cgroup_limits()
        usage.update(process_rss_bytes=process.memory_info().rss, process_cpu_percent=process.cpu_percent(),
                     uptime_seconds=int(time.monotonic() - started))
        return {
            "profile": profile, "usage": usage, "providers": providers,
            "graphics": os.environ.get("AERODT_GRAPHICS", "cpu"),
            "budgets": {key: budget[key] for key in ("logical_cpus", "scenario_physics_workers", "server_cache_mib")},
        }

    install_runtime_routes(app, resources)
    return app


class RenderWorker:
    def __init__(self, app, address):
        from user_application.apps.simulation_host.display import Screens
        self.app = app
        self.screens = Screens(address)
        self.screens.install(app)

    async def __call__(self, scope, receive, send):
        from starlette.requests import HTTPConnection
        from starlette.responses import Response
        if scope["type"] == "lifespan":
            async def shutdown():
                event = await receive()
                if event["type"] == "lifespan.shutdown":
                    await self.screens.close()
                return event
            return await self.app(scope, shutdown, send)
        server = scope.get("server")
        if not (server and server[1] is None):
            connection = HTTPConnection(scope)
            if self.screens.internal(connection):
                return await self.screens.serve(self.app, connection, receive, send)
            if scope["type"] == "websocket":
                return await send({"type": "websocket.close", "code": 1008})
            return await Response(status_code=404)(scope, receive, send)
        return await self.app(scope, receive, send)


def from_environment(address):
    app = create_worker(profile=os.environ["AERODT_PROFILE"], origin=os.environ["AERODT_ORIGIN"],
                        idle_seconds=int(os.environ["AERODT_IDLE_SECONDS"]))
    return RenderWorker(app, address)
