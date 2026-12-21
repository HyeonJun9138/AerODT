"""The UDS worker accepts local simulation lifecycle operations only from its operator's portal."""

from fastapi import Request
from starlette.responses import JSONResponse

from communication.web.simulation_workspace import PROFILE, WorkspaceUnavailable, workspace_key


def install_runtime_routes(app, resources):
    pool = app.state.simulation_workspaces

    @app.get("/readyz", include_in_schema=False)
    async def ready():
        return JSONResponse({"ready": not pool.closing}, status_code=503 if pool.closing else 200)

    @app.get("/api/v1/runtime")
    async def runtime():
        return {"schema_version": 1, "workspaces": pool.describe(), **resources()}

    @app.api_route("/api/v1/runtime/workspace", methods=["POST", "DELETE"])
    async def control(request: Request):
        # Never use an on-disk identifier or another operator's slot supplied in a body.
        try:
            key = workspace_key(request.cookies.get(PROFILE, ""), request.headers.get("x-aerodt-workspace", ""))
        except ValueError:
            return JSONResponse({"error": "invalid_workspace"}, status_code=400)
        if request.method == "DELETE":
            status = await pool.release(key)
            return JSONResponse({"state": status}, status_code=409 if status == "busy" else 200)
        try:
            async with pool.lease(key):
                return {"state": "ready"}
        except WorkspaceUnavailable:
            return JSONResponse({"error": "workspace_unavailable"}, status_code=503)
