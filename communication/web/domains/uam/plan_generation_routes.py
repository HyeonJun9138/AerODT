"""Wire for generating a day of flights from the multi-flight setup.

Three requests, because the run takes long enough that one would time out: start
it, ask how it is going, and take the file it made. The generator itself decides
everything; this only relays.
"""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse


def create_plan_generation_router(generator):
    """`generator` exposes start(request), status(), csv().

    `start` raises the generator's own error carrying the field that stopped it;
    a run already going is one of those, and answers 409 rather than 422 because
    nothing is wrong with the request.
    """
    router = APIRouter()

    def invalid(error):
        field = getattr(error, "field", "")
        busy = field == "state"
        return JSONResponse({"schema_version": 1, "error": "busy" if busy else "invalid_request",
                             "field": field or None, "message": str(error)}, status_code=409 if busy else 422)

    def missing(message):
        return JSONResponse({"schema_version": 1, "error": "not_found", "message": message},
                            status_code=404, headers={"Cache-Control": "no-store"})

    @router.post("/api/simulation/plans/multi", status_code=202)
    async def start(request: Request):
        try:
            body = await request.json()
        except ValueError:
            return JSONResponse({"schema_version": 1, "error": "invalid_request",
                                 "field": "body", "message": "JSON 본문이 필요합니다"}, status_code=422)
        try:
            state = generator.start(body)
        except ValueError as error:
            return invalid(error)
        return {"schema_version": 1, **state}

    # The single-flight planner already answers `GET /api/simulation/plans/{id}`
    # and is registered first, so this asks under its own name rather than
    # being read as a plan called "multi".
    @router.get("/api/simulation/plans/multi/status")
    async def status(job_id: str | None = None):
        state = generator.status(job_id) if job_id is not None else generator.status()
        if state is None:
            return missing("이 시간표 작업의 상태 기록이 없습니다")
        return JSONResponse({"schema_version": 1, "review_supported": True, "capacity_supported": True, **state},
                            headers={"Cache-Control": "no-store"})

    def csv_file(text):
        if not text:
            return missing("내려받을 비행계획이 없습니다")
        return PlainTextResponse(text, media_type="text/csv; charset=utf-8", headers={
            "Content-Disposition": 'attachment; filename="generated-flight-plan.csv"', "Cache-Control": "no-store"})

    @router.get("/api/simulation/plans/multi/file")
    async def file():
        return csv_file(generator.csv())

    @router.get("/api/simulation/plans/multi/review/{review_id}")
    def review(review_id: str):
        result = generator.review(review_id)
        if result is None:
            return missing("검토할 시간표를 찾지 못했습니다. 편성 조건에서 다시 생성하세요")
        return JSONResponse({"schema_version": 1, "review_id": review_id, **result},
                            headers={"Cache-Control": "no-store"})

    @router.get("/api/simulation/plans/multi/review/{review_id}/file")
    def review_file(review_id: str):
        return csv_file(generator.csv(review_id))

    @router.post("/api/simulation/plans/multi/review/{review_id}/apply", status_code=202)
    def apply_review(review_id: str):
        try:
            state = generator.apply_review(review_id)
        except ValueError as error:
            return invalid(error)
        if state is None:
            return missing("검토한 시간표를 찾지 못했습니다. 편성 조건에서 다시 생성하세요")
        return {"schema_version": 1, **state}

    return router
