from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.integrated_operations_routes import create_integrated_operations_router
from solutions.aam.integrated_operations.mission.integrated_operations import IntegratedOperations


class Planner:
    def options(self):
        return {"route_studies": [], "rulebooks": []}

    def demand(self, body):
        return {"requested": 3, "region": body.get("region")}

    def environment(self, body):
        return {"region": body.get("region"), "scene": {"vertiports": []}}

    def plan(self, body):
        return {"network": {"name": body["route_study"]}, "flights": [], "schedule": {"private": True},
                "region": body.get("region"), "scenario_vertiports": [{"id": "V1"}],
                "scenario_network": {"nodes": [], "links": []}}


class Runner:
    speeds = (1, 10)

    def start(self, plan):
        assert plan["schedule"]["private"]
        plan["schedule"]["private"] = False
        return {"run_id": "run-token", "status": "ready"}

    def status(self, run_id):
        if run_id != "run-token":
            raise KeyError(run_id)
        return {"run_id": run_id, "status": "ready"}

    def control(self, run_id, command):
        return {**self.status(run_id), "status": command["action"]}


def test_planning_and_preparation_use_the_same_private_plan_without_exposing_it():
    app = FastAPI()
    app.include_router(create_integrated_operations_router(IntegratedOperations(Planner(), Runner())))
    with TestClient(app) as client:
        prefix = "/api/v1/integrated-operations"
        assert client.get(prefix + "/options").json()["speeds"] == [1, 10]
        requested = {"route_study": "existing", "region": "seoul"}
        assert client.post(prefix + "/environment", json=requested).json()["region"] == "seoul"
        assert client.post(prefix + "/demand", json=requested).json() == {
            "schema_version": 1, "requested": 3, "region": "seoul",
        }
        plan = client.post(prefix + "/plan", json=requested)
        assert plan.status_code == 200
        assert plan.headers["cache-control"] == "no-store"
        assert "schedule" not in plan.json()
        assert plan.json()["region"] == "seoul"
        assert plan.json()["scene"] == {"vertiports": [{"id": "V1"}], "network": {"nodes": [], "links": []}}
        token = plan.json()["plan_id"]
        for _ in range(2):
            run = client.post(prefix + "/start", json={"plan_id": token})
            assert run.status_code == 200 and run.json()["status"] == "ready"
        assert client.post(prefix + "/runs/run-token/control", json={"action": "play"}).json()["status"] == "play"
        assert client.get(prefix + "/runs/missing").status_code == 404
        assert client.post(prefix + "/start", json={"plan_id": "missing"}).status_code == 404

def test_each_preparation_can_bind_its_own_weather_without_changing_the_source():
    saved = []
    class Capture(Runner):
        def start(self, plan):
            saved.append(plan)
            return super().start(plan)
    ops = IntegratedOperations(Planner(), Capture())
    key = ops.plan({"route_study": "existing"})["plan_id"]
    weather = dict(version=1, temperature_c=18, pressure_hpa=1002, wind_north_mps=2,
                   wind_east_mps=-1, rain_mm_h=12, snow_water_mm_h=0)
    ops.start({"plan_id": key, "flight_weather": weather})
    ops.start({"plan_id": key})
    assert saved[0]["flight_weather"] == weather and "flight_weather" not in saved[1]
    import pytest
    with pytest.raises(ValueError, match="flight_weather"):
        ops.start({"plan_id": key, "flight_weather": {"version": 2}})
