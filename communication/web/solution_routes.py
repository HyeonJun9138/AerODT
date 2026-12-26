"""Wire for the solutions this installation offers: read only, schema_version 1.

The home screen asks which solutions exist, what state each is in, and which
stage items open an existing work surface. Answering never changes a run.
"""
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool


def create_solution_router(describe):
    """`describe()` returns the body built from the solution and module manifests."""
    router = APIRouter()

    @router.get("/api/v1/solutions")
    async def solutions():
        try:
            body = await run_in_threadpool(describe)
        except (OSError, ValueError) as error:
            return JSONResponse({"error": "unavailable", "message": f"솔루션 명세를 읽지 못했습니다: {error}"},
                                status_code=503, headers={"Cache-Control": "no-store"})
        return JSONResponse(body, headers={"Cache-Control": "no-store"})

    return router
