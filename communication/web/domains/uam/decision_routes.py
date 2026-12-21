"""Wire for the decision charts: read them, move them, put them back.

Operators can read, edit and reset the chart values. The charts go over the wire
with the values, so the display never carries its own copy of the logic - a
drawing kept in the browser and a decision kept in the engine drift apart, and
the drawing is the one that starts lying.
"""
import asyncio
import math
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from digital_twin.simulation import decision_policy


def create_decision_router(store, *, on_change=None):
    router = APIRouter()
    psu_parameters = {p["id"]: p for p in decision_policy.PSU_PARAMETERS if not p.get("source")}

    def answer():
        described = decision_policy.describe(store.read())
        # Whether what is on screen is what the day in progress is flying. A
        # running day keeps the rules it was loaded with, and saying so is the
        # difference between a control and a lie.
        described["applies_to"] = "다음 재생" if on_change is None else on_change()
        return JSONResponse(described, headers={"Cache-Control": "no-store"})

    @router.get("/api/decisions")
    async def read():
        return await asyncio.to_thread(answer)

    @router.put("/api/decisions")
    async def write(request: Request):
        try:
            body = await request.json()
        except ValueError as error:
            return JSONResponse({"error": "invalid", "message": str(error)}, status_code=422)
        if not isinstance(body, dict):
            return JSONResponse({"error": "invalid", "message": "객체가 아닙니다"}, status_code=422)
        values = decision_policy.validate(body.get("values", body))
        await asyncio.to_thread(store.write, values)
        return await asyncio.to_thread(answer)

    @router.post("/api/decisions/reset")
    async def reset():
        await asyncio.to_thread(store.clear)
        return await asyncio.to_thread(answer)

    @router.patch("/api/decisions")
    async def patch_psu(request: Request):
        try:
            body = await request.json()
            if not isinstance(body, dict) or set(body) != {"psu"} or not isinstance(body["psu"], dict):
                raise ValueError("PSU 변경값을 보내 주세요.")
            updates = body["psu"]
            for key, value in updates.items():
                spec = psu_parameters.get(key)
                if spec is None:
                    raise ValueError(f"PSU 설정 항목이 아닙니다: {key}")
                if spec.get("kind") == "choice":
                    valid = isinstance(value, str) and value in spec["choices"]
                elif spec.get("kind") == "toggle":
                    valid = isinstance(value, bool)
                else:
                    valid = type(value) in (int, float) and spec["min"] <= value <= spec["max"] and math.isfinite(value)
                if not valid:
                    raise ValueError(f"{spec['label']} 값을 확인해 주세요.")
        except ValueError as error:
            return JSONResponse({"error": "invalid", "message": str(error)}, status_code=422)

        def merge(saved):
            values = decision_policy.validate(saved)
            values["psu"].update(updates)
            return decision_policy.validate(values)

        if updates:
            await asyncio.to_thread(store.update, merge)
        return await asyncio.to_thread(answer)

    return router
