"""Versioned civil DroneSim routes."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Query, WebSocket

from communication.web.domains.drone.camera_stream import add_camera_stream
from communication.web.flight_session import CATCH_UP_STEPS, PERIOD_S, serve_flight


def create_drone_router(catalog, open_flight, camera_recordings=None, *, lifespan=None):
    router = APIRouter(prefix="/api/v1/drone", tags=["civil drone"], lifespan=lifespan)
    add_camera_stream(router, camera_recordings)

    @router.get("/config")
    def config(family: Literal["multirotor", "conventional", "vdt"] = "multirotor",
               include_aam: bool = False,
               site: str | None = Query(None, max_length=64, pattern=r"^[a-z0-9_]+$")):
        # `site`: a listed flying place of the rotor aircraft (drone_mission/places.py); the home field without it.
        if site and site.startswith("vertiport_") and family != "multirotor":
            raise HTTPException(422, "버티포트는 수직 이착륙 연습 전용입니다.")
        if site is not None and family == "multirotor":
            try:
                return catalog(family, include_aam=include_aam, place=site)
            except ValueError as error:
                raise HTTPException(404, str(error)) from None
        if include_aam and family == "multirotor":
            return catalog(family, include_aam=True)
        return catalog(family)

    @router.websocket("/flight")
    async def fly(socket: WebSocket):
        def campus_camera(start):
            return (start.get("family", "multirotor") == "multirotor" and start.get("model") == "camera"
                    and isinstance(start.get("urban_trial"), str) and start["urban_trial"].startswith("campus_"))
        def start_flight(request):
            if request.get("urban_trial") and not socket.scope.get("aerodt_research", True):
                raise ValueError("연구실 잠금을 먼저 해제하세요.")
            return open_flight(request)
        await serve_flight(socket, start_flight, independent=campus_camera)

    return router
