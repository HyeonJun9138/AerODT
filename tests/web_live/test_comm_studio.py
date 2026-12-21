import pytest
from threading import Event
from time import monotonic, sleep
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.comm_studio_routes import create_comm_studio_router
from data.simulation.study_records import StudyRecords
from solutions.aam.integrated_operations.mission.comm_studio import CommStudio
from solutions.aam.integrated_operations.mission.comm_geography import CommGeography, study_window, view_window


class Areas:
    def catalog(self):
        return [dict(id="test", name="분석 지역", available=True, bounds=[127, 37, 127.01, 37.01])]

    def get(self, identifier):
        if identifier != "test":
            raise KeyError(identifier)
        return {**self.catalog()[0], "rows": 9, "cols": 9,
                "terrain_m": [60.0] * 81, "building_m": [0.0] * 81}


@pytest.fixture
def client(tmp_path):
    active = {"nodes": [dict(id="a", name="서쪽", longitude=126.99, latitude=37.005),
                        dict(id="b", name="동쪽", longitude=127.02, latitude=37.005)],
              "links": [{"id": "F3", "from": "a", "to": "b", "segment": "F"}]}
    studio = CommStudio(Areas(), StudyRecords(tmp_path / "comm.json", "CS"), lambda: [("active", "지도", active)])
    app = FastAPI()
    app.include_router(create_comm_studio_router(studio))
    return TestClient(app, base_url="http://testserver/api/v1/comm-studio/")


def test_catalog_clips_real_route_geometry_without_linking_unrelated_nodes(client):
    opts = client.get("options").json()
    assert {p["service"] for p in opts["presets"]} == {"nr", "lte", "vhf", "adsb"}
    assert all(p["source_url"].startswith("https://") for p in opts["presets"])
    assert opts["routes"][0]["points"] == [[127, 37.005], [127.01, 37.005]]
    assert client.get("area/test").json()["rows"] == 9


def test_viewport_preparation_is_derived_from_camera_and_runner_uses_exact_view(client):
    visible = [126.90, 37.51, 126.97, 37.54]
    key, _, bounds = view_window({"bounds":visible})
    assert key.startswith("view_")
    assert view_window({"bounds":[126.9001,37.5101,126.9699,37.5399]})[0] == key
    assert bounds[0] <= visible[0] and bounds[1] <= visible[1]
    assert bounds[2] >= visible[2] and bounds[3] >= visible[3]
    with pytest.raises(ValueError, match="확대"):
        view_window({"bounds":[124,33,131,38]})
    requested = [127.002,37.002,127.008,37.008]
    payload = {"area_id":"test", "view_bounds":requested, "settings":{},
               "sites":[{"id":"A","preset":"nr","lon":127.005,"lat":37.005}]}
    result = client.post("analyze", json=payload)
    assert result.status_code == 200
    assert result.json()["bounds"] == requested
    assert client.post("analyze", json={**payload,"view_bounds":visible}).status_code == 422
    assert client.get("area/missing").status_code == 404


def test_analysis_and_explicit_save_use_same_validated_configuration(client):
    payload = {"area_id": "test", "name": "대안 A", "settings": {"service": "nr"},
               "sites": [{"id":"S1", "preset":"nr", "lon":127.002, "lat":37.004}]}
    report = client.post("analyze", json=payload)
    assert report.status_code == 200, report.text
    assert report.json()["summary"]["known"] > 0
    assert client.get("studies").json()["studies"] == []
    saved = client.post("studies", json=payload)
    assert saved.status_code == 201, saved.text
    study = client.get("studies/CS001").json()["study"]
    assert study["sites"][0]["frequency_mhz"] == 3500
    study["sites"][0]["height_m"] = 40
    assert client.put("studies/CS001", json=study).json()["study"]["sites"][0]["height_m"] == 40
    assert client.get("studies/none").status_code == 404
    for url in ["analyze", "studies"]:
        assert client.post(url, json={**payload, "sites": [{"id":"S2","preset":"bad"}]}).status_code == 422
        assert client.post(url, json={**payload, "settings": {"service": ["nr"]}}).status_code == 422
        assert client.post(url, json=[]).status_code == 422


def test_korea_area_jobs_deduplicate_reuse_retry_and_bound_work(tmp_path):
    release, failed = Event(), Event()
    areas = Areas()
    def prepare(key, name, bounds):
        release.wait(5)
        if name == "실패" and not failed.is_set():
            failed.set()
            raise OSError("test source unavailable")
    geo = CommGeography(areas, tmp_path / "cities", lambda: [], prepare)
    app = FastAPI()
    app.include_router(create_comm_studio_router(CommStudio(areas, None), geo))
    client = TestClient(app, base_url="http://testserver/api/v1/comm-studio/")
    def request(lon, name):
        return client.post("areas/prepare", json=dict(lon=lon, lat=33.5, name=name, width_km=.5, height_km=3))
    try:
        a, b = request(126.5, "제주").json()["job"], request(126.6, "실패").json()["job"]
        assert a["id"] == request(126.5, "다른 이름").json()["job"]["id"]
        assert a["state"] == b["state"] == "running"
        assert request(126.7, "대기").status_code == 429
        assert request(140, "범위 밖").status_code == 422
        assert client.get("areas/jobs/unknown").status_code == 404
        release.set()
        for job, expected in [(a, "ready"), (b, "failed")]:
            until = monotonic() + 5
            while True:
                state = client.get("areas/jobs/" + job["id"]).json()["job"]["state"]
                if state != "running" or monotonic() >= until:
                    break
                sleep(.01)
            assert state == expected
        assert request(126.6, "재시도").json()["job"]["id"] != b["id"]
        body = dict(lon=126.53, lat=33.49, width_km=1.2, height_km=1.2, name="제주")
        _, _, extent = study_window(body)
        areas.catalog = lambda: [dict(id="installed", name="설치됨", available=True, bounds=extent)]
        cached = client.post("areas/prepare", json=body).json()["job"]
        assert (cached["state"], cached["area_id"]) == ("ready", "installed")
    finally:
        release.set()
        geo.close()
