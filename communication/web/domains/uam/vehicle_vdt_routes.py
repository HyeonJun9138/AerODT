"""Model configuration, flights, flight tests and controllers for UAM VehicleTwin, as the browser asks for them."""

from fastapi import APIRouter, HTTPException, Response, WebSocket

from communication.web.flight_session import serve_flight


def _guard(call, *args, missing="찾을 수 없습니다."):
    """A stored thing that is not there answers 404, a request that cannot be honoured 422 with its reason."""
    try:
        return call(*args)
    except KeyError as error:
        raise HTTPException(404, missing) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


def create_vehicle_vdt_router(catalog, model_data, preview, open_flight, tests=None, controllers=None, tuning=None,
                              tuning_options=None, together=None):
    """`together` (TwinFlights) has the 동시 접속 비행 room (`.together`) and checks an aircraft (`.look`)."""
    router = APIRouter(prefix="/api/v1/uam/vehicle-twin/vdt", tags=["VehicleTwin"])

    @router.get("/config")
    def config():
        return catalog()

    @router.get("/models/{model}")
    def model_definition(model: str):
        try:
            return model_data(model)
        except ValueError as error:
            raise HTTPException(404, str(error)) from error

    @router.post("/preview")
    def preview_setup(recipe: dict):
        try:
            return preview(recipe)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

    @router.websocket("/flight")
    async def fly(socket: WebSocket):
        await serve_flight(socket, open_flight)

    if together is not None:
        from communication.web.together_session import serve_together

        # Who is flying the free flight at once on this server: what the 동시 접속 비행 button counts.
        @router.get("/together")
        def together_summary():
            try:
                return together.together.summary()
            except ValueError as error:
                raise HTTPException(422, str(error)) from error

        @router.websocket("/together")
        async def fly_together(socket: WebSocket):
            await serve_together(socket, lambda: together.together, together.look)

    if tests is not None:
        csv = lambda text, name: Response(text, media_type="text/csv; charset=utf-8",
                                          headers={"Content-Disposition": f'attachment; filename="{name}"'})

        @router.get("/tests")
        def list_tests():
            return {"schema_version": 1, "tests": tests.list()}

        @router.post("/tests", status_code=201)
        def create_test(body: dict):
            return _guard(tests.create, body)

        @router.get("/tests/{identifier}")
        def read_test(identifier: str):
            return _guard(tests.get, identifier, missing="시험을 찾을 수 없습니다.")

        @router.post("/tests/{identifier}/run")
        def run_test(identifier: str):
            return _guard(tests.run, identifier, missing="시험을 찾을 수 없습니다.")

        @router.post("/tests/{identifier}/stop")
        def stop_test(identifier: str):
            return _guard(tests.stop, identifier, missing="시험을 찾을 수 없습니다.")

        @router.delete("/tests/{identifier}", status_code=204)
        def delete_test(identifier: str):
            _guard(tests.delete, identifier, missing="시험을 찾을 수 없습니다.")

        @router.get("/tests/{identifier}/summary.csv")
        def test_summary(identifier: str):
            return csv(_guard(tests.summary_csv, identifier, missing="시험을 찾을 수 없습니다."), f"{identifier}-summary.csv")

        @router.get("/tests/{identifier}/cases/{index}")
        def read_case(identifier: str, index: int):
            return _guard(tests.case, identifier, index, missing="시험 기록을 찾을 수 없습니다.")

        @router.get("/tests/{identifier}/cases/{index}/csv")
        def case_csv(identifier: str, index: int):
            return csv(_guard(tests.case_csv, identifier, index, missing="시험 기록을 찾을 수 없습니다."),
                       f"{identifier}-case{index + 1:03d}.csv")

    if controllers is not None:
        @router.get("/controllers")
        def list_controllers(model: str | None = None, revision: str | None = None):
            return {"schema_version": 1, "controllers": controllers.list(model, revision),
                    "options": tuning_options() if tuning_options else None}

        @router.post("/controllers/import", status_code=201)
        def import_controller(body: dict):
            return _guard(controllers.import_file, body)

        if tuning is not None:
            # Declared before "/controllers/{identifier}" so the literal path wins.
            @router.post("/controllers/tune", status_code=201)
            def start_tuning(body: dict):
                return _guard(tuning.start, body)

            @router.get("/controllers/tune/{identifier}")
            def read_tuning(identifier: str):
                return _guard(tuning.get, identifier, missing="튜닝 작업을 찾을 수 없습니다.")

            @router.post("/controllers/tune/{identifier}/stop")
            def stop_tuning(identifier: str):
                return _guard(tuning.stop, identifier, missing="튜닝 작업을 찾을 수 없습니다.")

        @router.get("/controllers/{identifier}")
        def read_controller(identifier: str, download: bool = False):
            record = controllers.get(identifier)
            if record is None:
                raise HTTPException(404, "제어기를 찾을 수 없습니다.")
            if not download:
                return record
            import json
            return Response(json.dumps(record, ensure_ascii=False, indent=1), media_type="application/json",
                            headers={"Content-Disposition": f'attachment; filename="{identifier}.json"'})

        @router.patch("/controllers/{identifier}")
        def rename_controller(identifier: str, body: dict):
            return _guard(controllers.rename, identifier, body.get("name"), missing="제어기를 찾을 수 없습니다.")

        @router.delete("/controllers/{identifier}", status_code=204)
        def delete_controller(identifier: str):
            _guard(controllers.delete, identifier, missing="제어기를 찾을 수 없습니다.")

    return router
