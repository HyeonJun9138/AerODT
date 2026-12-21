"""Landing assist over HTTP (ADR 20261123_uam_landing_assist): same-origin only, frames as compressed planes,
jobs that run one at a time and can be stopped."""
import base64
import time
import zlib

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.landing_assist_routes import create_landing_assist_router, wire_frame
from solutions.aam.flight_simulation.landing_assist.lab import LandingAssistLab


@pytest.fixture()
def client(tmp_path):
    lab = LandingAssistLab(tmp_path)
    app = FastAPI()
    app.include_router(create_landing_assist_router(lab))
    yield TestClient(app), lab
    lab.close()


def planes(text):
    return zlib.decompress(base64.b64decode(text))


def wait_for(check, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        value = check()
        if value:
            return value
        time.sleep(.2)
    raise AssertionError("timed out")


def test_the_catalog_names_the_site_sensors_scenarios_checks_and_models(client):
    http, _ = client
    body = http.get("/api/landing-assist/catalog").json()
    assert body["schema_version"] == 1
    assert body["site"]["latitude"] == pytest.approx(37.52479) and body["site"]["heading_deg"] == 53.0
    assert [item["id"] for item in body["sensors"]][:2] == ["nose_down", "belly"]
    assert "crew_on_pad" in [item["id"] for item in body["scenarios"]]
    assert [item["id"] for item in body["checks"]] == ["detect", "false_alarm", "unknown", "position", "latency", "decision"]
    assert body["models"][0]["id"] == "rule" and body["grid"] == {"size": 64, "cell_m": 1., "origin_m": -32.}


def test_an_episode_streams_frames_whose_planes_have_the_grid_size(client):
    http, _ = client
    started = http.post("/api/landing-assist/episodes", json={"scenario": "debris"}).json()
    assert started["total"] > 300 and started["times"]["decision_s"] < started["times"]["touchdown_s"]
    chunk = wait_for(lambda: (lambda c: c if c["ready"] >= 5 else None)(
        http.get(f"/api/landing-assist/episodes/{started['id']}/frames?start=0&count=5").json()))
    frame = chunk["frames"][0]
    assert len(planes(frame["grid"]["state"])) == 64 * 64 and len(planes(frame["grid"]["probability"])) == 64 * 64
    points = np.frombuffer(planes(frame["points"]), "<i2")
    assert len(points) == frame["point_count"] * 3
    assert frame["guidance"]["status"] in ("clear", "occupied", "unconfirmed")
    assert {item["id"] for item in frame["sensors"]} == {"nose_down", "belly", "left", "right", "vertiport_lidar"}
    assert http.get("/api/landing-assist/episodes/nope/frames").status_code == 404


def test_requests_from_another_origin_are_refused(client):
    http, _ = client
    for path in ("/api/landing-assist/episodes", "/api/landing-assist/training", "/api/landing-assist/verification"):
        assert http.post(path, json={}, headers={"Origin": "http://evil.example"}).status_code == 403
    assert http.post("/api/landing-assist/jobs/x/stop", headers={"Origin": "http://evil.example"}).status_code == 403


def test_bad_requests_are_told_so(client):
    http, _ = client
    assert http.post("/api/landing-assist/episodes", json={"scenario": "nope"}).status_code == 422
    assert http.post("/api/landing-assist/episodes", content=b"{", headers={"Content-Type": "application/json"}).status_code == 422
    assert http.post("/api/landing-assist/episodes", content=b"x" * 20000).status_code == 413
    assert http.post("/api/landing-assist/episodes", json=[1]).status_code == 422
    assert http.get("/api/landing-assist/jobs/none").status_code == 404
    assert http.get("/api/landing-assist/models/la-../x").status_code == 404


def test_training_is_a_job_that_one_at_a_time_and_ends_with_a_listed_model(client):
    http, _ = client
    job = http.post("/api/landing-assist/training", json={"episodes": 4, "epochs": 3, "seed": 3, "deep": False}).json()
    assert job["state"] == "running" and job["kind"] == "training"
    assert http.post("/api/landing-assist/training", json={}).status_code == 409
    done = wait_for(lambda: (lambda j: j if j["state"] != "running" else None)(http.get(f"/api/landing-assist/jobs/{job['id']}").json()), 240)
    assert done["state"] == "done" and done["result"]["id"].startswith("la-") and done["run_id"]
    assert any(row["stage"] == "cells" for row in done["history"])
    models = http.get("/api/landing-assist/models").json()["models"]
    assert [item["id"] for item in models] == [done["result"]["id"]]
    assert http.get(f"/api/landing-assist/models/{done['result']['id']}").json()["metrics"]["cells"]["learned"]["count"] > 0


def test_a_job_can_be_stopped(client):
    http, _ = client
    job = http.post("/api/landing-assist/training", json={"episodes": 8, "epochs": 20, "deep": False}).json()
    assert http.post(f"/api/landing-assist/jobs/{job['id']}/stop").json()["id"] == job["id"]
    stopped = wait_for(lambda: (lambda j: j if j["state"] != "running" else None)(http.get(f"/api/landing-assist/jobs/{job['id']}").json()), 120)
    assert stopped["state"] == "stopped"


def test_wire_frame_rounds_floats_and_keeps_numpy_out_of_json():
    frame = {"index": 3, "t": .6000001, "pose": {"x": np.float64(1.23456), "phase": "approach", "grounded": np.bool_(False)},
             "state": np.zeros(4096, np.uint8), "probability": np.zeros(4096, np.uint8), "height": np.zeros(4096, np.uint8),
             "sources": np.zeros(4096, np.uint8), "evidence": np.full(4096, 9, np.uint8),
             "generated_height": np.zeros(4096, np.uint8), "generated_share": np.zeros(4096, np.uint8),
             "ai": {"returns": np.int64(12), "ms": {"cells": np.float64(1.23456)}},
             "points": np.array([[1.234, 2., .5]], np.float32),
             "point_sources": np.array([1], np.uint8), "objects": [{"x": np.float32(1.5), "track": np.int64(2)}],
             "guidance": {"clearance": None, "coverage": np.float64(float("inf"))}, "sensors": [], "alerts": [],
             "truth": {"pad_occupied": np.bool_(True), "hazards": [1], "objects": [], "occupied": np.zeros(4096, bool)}}
    wire = wire_frame(frame)
    assert wire["pose"]["x"] == 1.235 and wire["pose"]["grounded"] is False
    assert wire["objects"][0] == {"x": 1.5, "track": 2}
    assert wire["guidance"]["coverage"] is None
    assert wire["ai"] == {"returns": 12, "ms": {"cells": 1.23}}
    assert planes(wire["grid"]["evidence"]) == bytes([9]) * 4096 and len(planes(wire["grid"]["generated_share"])) == 4096
    assert np.frombuffer(planes(wire["points"]), "<i2").tolist() == [123, 200, 50]


def test_the_trainer_is_reported_without_being_looked_for_at_start_up(client):
    http, lab = client
    lab.trainer = lambda: {"deep": True, "environment": "some_env"}
    assert http.get("/api/landing-assist/trainer").json() == {"deep": True, "environment": "some_env"}
    assert "trainer" not in http.get("/api/landing-assist/catalog").json()


def test_an_episode_says_what_stack_it_is_flown_with(client):
    http, _ = client
    started = http.post("/api/landing-assist/episodes", json={"scenario": "clear"}).json()
    assert started["model"]["id"] == "rule" and started["model"]["bev"] is False and started["model"]["flow"] is False
    assert started["model"]["cell_mode"] == "cell"
