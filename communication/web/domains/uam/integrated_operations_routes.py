"""Read designs, prepare a native run, and control its own clock."""

from asyncio import to_thread

from fastapi import APIRouter
from fastapi.responses import JSONResponse


PREFIX = "/api/v1/integrated-operations"


def create_integrated_operations_router(operations):
    router = APIRouter(prefix=PREFIX)
    headers = {"Cache-Control": "no-store"}

    def response(body, status=200):
        return JSONResponse({"schema_version": 1, **body}, status_code=status, headers=headers)

    async def answer(call, *args, missing="운항 실행을 찾을 수 없습니다."):
        try:
            result = await to_thread(call, *args)
        except KeyError:
            return response({"message": missing}, 404)
        except ValueError as error:
            return response({"message": str(error)}, 422)
        except (RuntimeError, OSError) as error:
            return response({"message": str(error)}, 409)
        if result is None:
            return response({"message": missing}, 404)
        return response(result)

    @router.get("/options")
    async def options():
        return await answer(operations.options)

    @router.post("/environment")
    async def environment(body: dict):
        return await answer(operations.environment, body, missing="선택한 교통 환경을 찾을 수 없습니다.")

    @router.post("/demand")
    async def demand(body: dict):
        return await answer(operations.demand, body, missing="선택한 교통 환경을 찾을 수 없습니다.")

    @router.post("/plan")
    async def plan(body: dict):
        return await answer(operations.plan, body, missing="선택한 교통 환경 또는 PSU 규칙을 찾을 수 없습니다.")

    @router.post("/start")
    async def start(body: dict):
        return await answer(operations.start, body, missing="비행계획이 만료되었습니다. 계획을 다시 생성하세요.")

    @router.get("/runs/{run_id}")
    async def status(run_id: str):
        return await answer(operations.status, run_id)

    @router.post("/runs/{run_id}/control")
    async def control(run_id: str, body: dict):
        return await answer(operations.control, run_id, body)

    return router
