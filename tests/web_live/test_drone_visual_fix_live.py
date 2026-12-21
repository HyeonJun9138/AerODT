"""The reality view's GPS 끊김 시험 on the server: where the down lens's pictures put the aircraft once GPS is lost,
placed by the visual position fix in a process of its own on the urban training Python
(platform/server/web_dashboard/visual_fix_process.py, intelligence/inference/drone/visual_fix_view.py).

The server's own refusals are checked anywhere. The worker's round trip needs the urban training Python and the
installed package (models/visual_models/visual_fix_v1 and the maps it names); the filter against
a recorded flight also needs PyTorch and OpenCV here (run with that Python) and the recorded flight. Without them those
are skipped.
"""
import json
from pathlib import Path

import numpy as np
import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from user_application.apps.web_dashboard.visual_fix_process import (
    VisualFixBusy, VisualFixProcess, VisualFixUnavailable, add_visual_fix_routes)

ROOT = Path(__file__).resolve().parents[2]
TRAINING_PYTHON = ROOT / "data/workspace/environment/urban_training/Scripts/python.exe"
PACKAGE = ROOT / "models/visual_models/visual_fix_v1"
FLIGHT = ROOT / "data/workspace/datasets/drone_urban/20261212-generative-view/test_24_low_crossing_day"
POSE = dict(time_s=21.0, heading_deg=200., pitch_deg=1., roll_deg=-1., altitude_m=7., north_m=12., east_m=-330.)


def installed():
    return VisualFixProcess(package=PACKAGE).describe()["ready"]


def down_lens_jpegs(count, every=2, lost_s=20.):
    """A recorded flight's down lens pictures (the top right of each lens atlas) as the page sends them, with the
    flight's poses in site metres, from `lost_s` on."""
    import cv2
    from intelligence.training.drone_urban.visual_fix import geo
    rows = []
    metas = [json.loads(line) for line in (FLIGHT / "meta.jsonl").read_text().splitlines() if line.strip()]
    kept = [m for m in metas if m["time_s"] >= lost_s and m["pose"]["altitude_m"] >= 3][::every][:count]
    for meta in kept:
        atlas = cv2.imread(str(FLIGHT / "frames" / f"{meta['frame']:06d}_lenses.jpg"))
        ok, jpeg = cv2.imencode(".jpg", atlas[0:448, 448:896], [cv2.IMWRITE_JPEG_QUALITY, 92])
        north, east = geo.site_of_pose(meta["pose"])
        rows.append((jpeg.tobytes(), dict(time_s=meta["time_s"], north_m=north, east_m=east,
                                          **{k: meta["pose"][k] for k in ("heading_deg", "pitch_deg", "roll_deg", "altitude_m")})))
    return rows


class Stub:
    """A visual fix that answers as it is told to."""

    def __init__(self):
        self.calls, self.raise_ = [], None

    def describe(self):
        return dict(ready=True, loaded=False)

    def step(self, session, jpeg, **pose):
        self.calls.append((session, len(jpeg), pose))
        if self.raise_:
            raise self.raise_
        return dict(north=pose["north_m"], east=pose["east_m"], error_m=0., spread_m=.5, offset_m=[0., 0.])

    def end(self, session):
        self.calls.append((session, "end"))
        return dict(ended=True)


def client_of(fix):
    app, router = FastAPI(), APIRouter()
    add_visual_fix_routes(router, fix)
    app.include_router(router, prefix="/api/v1/drone")
    return TestClient(app)


def test_without_a_package_nothing_is_ready_and_nothing_is_placed(tmp_path):
    process = VisualFixProcess(package=tmp_path / "none")
    assert process.describe()["ready"] is False
    with pytest.raises(VisualFixUnavailable):
        process.step("flight-1", b"\xff\xd8\xff\xe0", **{k: v for k, v in POSE.items()})


def test_only_jpegs_with_a_finite_pose_reach_the_worker(tmp_path):
    process = VisualFixProcess(package=PACKAGE, python=tmp_path / "no_python.exe")
    if not process.manifest():
        pytest.skip("No visual fix package installed")
    with pytest.raises(ValueError):
        process.step("flight-1", b"GIF89a", **POSE)
    with pytest.raises(ValueError):
        process.step("flight-1", b"\xff\xd8\xff\xe0", **dict(POSE, heading_deg=float("nan")))
    # A good picture goes on to the worker, which this Python cannot start.
    with pytest.raises(VisualFixUnavailable):
        process.step("flight-1", b"\xff\xd8\xff\xe0", **POSE)
    assert process.process is None


def test_the_route_places_only_same_site_jpegs_of_a_named_flight():
    fix = Stub()
    client = client_of(fix)
    url = "/api/v1/drone/urban/visual-fix"
    query = dict(POSE, session="0a1b2c-1", start=1)
    jpeg = b"\xff\xd8\xff\xe0" + bytes(64)
    assert client.get(url).json()["ready"] is True
    answer = client.post(url, params=query, content=jpeg, headers={"content-type": "image/jpeg"})
    assert answer.status_code == 200 and answer.headers["cache-control"] == "no-store"
    assert answer.json()["spread_m"] == .5
    session, size, pose = fix.calls[-1]
    assert session == "0a1b2c-1" and size == len(jpeg) and pose["start"] is True and pose["heading_deg"] == 200.
    assert client.post(url, params=query, content=jpeg, headers={"content-type": "image/png"}).status_code == 415
    assert client.post(url, params=query, content=jpeg, headers={"content-type": "image/jpeg",
                                                                  "sec-fetch-site": "cross-site"}).status_code == 403
    assert client.post(url, params=query, content=jpeg, headers={"content-type": "image/jpeg",
                                                                  "origin": "https://elsewhere.example"}).status_code == 403
    for bad in ("", "a/b", "x" * 81, "a b"):
        assert client.post(url, params=dict(query, session=bad), content=jpeg,
                           headers={"content-type": "image/jpeg"}).status_code == 422
    assert client.post(url, params={k: v for k, v in query.items() if k != "altitude_m"}, content=jpeg,
                       headers={"content-type": "image/jpeg"}).status_code == 422
    for error, status in ((VisualFixBusy("busy"), 429), (VisualFixUnavailable("none"), 503), (ValueError("bad"), 422)):
        fix.raise_ = error
        assert client.post(url, params=query, content=jpeg, headers={"content-type": "image/jpeg"}).status_code == status
    assert client.delete(url, params={"session": "0a1b2c-1"}).json() == {"ended": True}


def test_the_simulated_inertial_unit_drifts_as_the_offline_test_s():
    pytest.importorskip("torch")
    pytest.importorskip("cv2")
    from intelligence.training.drone_urban.visual_fix import localize
    from intelligence.inference.drone.visual_fix_view import InertialDrift
    times = np.cumsum(np.r_[0., np.random.default_rng(3).uniform(.05, .3, 200)])
    batch = localize.inertial_drift(times, np.random.default_rng(11))
    live = InertialDrift(np.random.default_rng(11))
    stream = np.array([live.at(t) for t in times])
    assert np.allclose(stream, batch, rtol=0, atol=1e-12)


def test_a_step_is_judged_in_the_recorded_flights_exposure_terms_and_moved_in_metres(monkeypatch):
    """The dead reckoning's limits (localize.DeadReckoning) are an exposure's of the recorded flights, 0.08 s; the page
    sends a picture every 0.12 to 0.25 s. With `exposure_s` each step is judged as the offline filter would judge the
    same motion at its own rate, and the particles move by it in metres."""
    pytest.importorskip("torch")
    pytest.importorskip("cv2")
    from types import SimpleNamespace
    from intelligence.training.drone_urban.visual_fix import localize
    from intelligence.inference.drone import visual_fix_view as live
    judged = []

    class Reckoning(localize.DeadReckoning):
        def step(self, visual, inertial, response):
            judged.append((visual.copy(), inertial.copy()))
            return super().step(visual, inertial, response)
    picture_step = np.array([.75, 0.])
    monkeypatch.setattr(localize, "DeadReckoning", Reckoning)
    monkeypatch.setattr(localize, "odometry_step", lambda previous, current, metres: (picture_step.copy(), .9))
    monkeypatch.setattr(localize, "weigh", lambda *args, **kwargs: [])
    view = np.zeros((160, 160, 4), np.uint8)
    settings = dict(particles=50, motion="bias", gate_m=.07, gate_rel=.07, bias_alpha=.03, bias_clip=.05,
                    noise=[.1, .3, .2], lost_after=8, search_every=5, min_peak=0.)
    tracks = {}
    for exposure_s in (None, .08):
        fix = SimpleNamespace(settings=dict(settings, exposure_s=exposure_s), fixes=[], metres=.237, searcher=None)
        track = tracks[exposure_s] = live.Track(fix, view, np.array([0., 0.]), 10., seed=0)
        # 0.16 s on, the aircraft has gone 0.9 m north; its picture reads 0.75 m.
        answer = track.step(view, np.array([.9, 0.]), 10.16, True)
        tracks[exposure_s] = (track, answer)
    (literal, said_literal), (scaled, said_scaled) = tracks[None], tracks[.08]
    # Judged as it is, the picture's step is 0.15 m off: more than 0.07 m and 7% of 0.9 m, so it is set aside.
    assert said_literal["gated"] is True and abs(literal.fused[0] - .9) < .01
    # In 0.08 s terms it is 0.075 m off a 0.45 m step, within 0.07 m and 7%: the picture's step, back in metres.
    visual, inertial = judged[-1]
    assert np.allclose(visual, [.375, 0.]) and abs(inertial[0] - .45) < .005
    assert said_scaled["gated"] is False and np.allclose(scaled.fused, [.75, 0.])


def test_only_a_filter_spread_wide_looks_wide_when_its_matches_stay_unsure(monkeypatch):
    """With `search_spread` the windows round the usual one are searched only while the particles are spread that far
    (localize.filter_steps): a filter sure where it is does not follow a marginal match forty metres off (2026-12-13,
    a 39 m jump for 0.3 s under a strong change of the ground's look)."""
    pytest.importorskip("torch")
    pytest.importorskip("cv2")
    from types import SimpleNamespace
    from intelligence.training.drone_urban.visual_fix import localize
    from intelligence.inference.drone import visual_fix_view as live
    looked = []

    def wide_search(searcher, view, centre, rings=1):
        looked.append(np.array(centre))
        return np.array([40., 0.]), .214, 1.
    monkeypatch.setattr(localize, "odometry_step", lambda previous, current, metres: (np.zeros(2), .9))
    # Every match unsure: its likelihood peaks under 0.1.
    monkeypatch.setattr(localize, "weigh", lambda *args, **kwargs: [("photo", None, None, None, None, .05)])
    monkeypatch.setattr(localize, "wide_search", wide_search)
    view = np.zeros((160, 160, 4), np.uint8)
    settings = dict(particles=200, motion="bias", gate_m=.07, gate_rel=.07, bias_alpha=.03, bias_clip=.05,
                    noise=[.1, .3, .2], lost_after=8, search_every=5, min_peak=0., exposure_s=.08)

    def fly(search_spread, start_spread_m=None):
        looked.clear()
        fix = SimpleNamespace(settings=dict(settings, search_spread=search_spread), fixes=[], metres=.237,
                              searcher=object())
        track = live.Track(fix, view, np.array([0., 0.]), 10., seed=0)
        if start_spread_m:
            track.pf = localize.ParticleFilter(np.array([0., 0.]), start_spread_m, 200, np.random.default_rng(1))
        # The aircraft hovers where GPS was lost; ten pictures 0.16 s apart, all unsure.
        return [track.step(view, np.array([0., 0.]), 10. + .16 * k, True) for k in range(1, 11)][-1]
    # As before: the tenth unsure match in a row looks wide, and half the particles go forty metres off.
    last = fly(None)
    assert len(looked) == 1 and last["searched"] is True and last["error_m"] > 10.
    # Sure where it is (about a metre of spread), the filter stays.
    last = fly(4.)
    assert not looked and last["searched"] is False and last["spread_m"] < 4. and last["error_m"] < 1.
    # Spread wider than that, it looks wide.
    last = fly(4., start_spread_m=5.)
    assert len(looked) == 1 and last["searched"] is True


@pytest.mark.skipif(not TRAINING_PYTHON.is_file() or not installed() or not FLIGHT.is_dir(),
                    reason="Needs the urban training Python, the visual fix package and the recorded flight")
def test_pictures_go_through_the_worker_line_by_line_and_a_flight_s_filter_is_let_go(tmp_path):
    pytest.importorskip("cv2")
    process = VisualFixProcess(python=TRAINING_PYTHON, package=PACKAGE, log=tmp_path / "worker.log")
    try:
        rows = down_lens_jpegs(4)
        answers = [process.step("test-flight-1", jpeg, start=k == 0, **pose) for k, (jpeg, pose) in enumerate(rows)]
        assert answers[0]["started"] is True and answers[0]["error_m"] < .05
        assert all(set(a) >= {"north", "east", "offset_m", "spread_m", "error_m", "inertial_error_m", "ms"} for a in answers)
        assert [a["steps"] for a in answers] == [0, 1, 2, 3]
        described = process.describe()
        assert described["loaded"] is True and described["device"] in ("cuda", "cpu")
        assert process.end("test-flight-1")["ended"] is True
        # Without its filter the flight's next picture is refused, and the page starts again from there.
        jpeg, pose = rows[-1]
        with pytest.raises(ValueError, match="Unknown session"):
            process.step("test-flight-1", jpeg, **dict(pose, time_s=pose["time_s"] + .2))
        # A picture that is not one is refused, and the worker goes on.
        with pytest.raises(ValueError, match="Invalid picture"):
            process.step("test-flight-2", b"\xff\xd8\xff" + bytes(8), start=True, **pose)
        assert process.step("test-flight-2", jpeg, start=True, **pose)["started"] is True
    finally:
        process.close()
    assert process.process is None


@pytest.mark.skipif(not installed() or not FLIGHT.is_dir(), reason="Needs the visual fix package and the recorded flight")
def test_the_live_filter_keeps_a_recorded_flight_within_a_metre_or_so_where_the_inertial_unit_drifts_off():
    pytest.importorskip("torch")
    pytest.importorskip("cv2")
    import base64
    from intelligence.inference.drone.visual_fix_view import LiveFix
    fix = LiveFix(PACKAGE)
    # The package moves its particles and looks wide as the offline filter's final settings (2026-12-13 evening).
    keys = ("motion", "gate_m", "gate_rel", "bias_alpha", "bias_clip", "exposure_s", "search_spread")
    assert {k: fix.settings[k] for k in keys} == dict(
        motion="bias", gate_m=.07, gate_rel=.07, bias_alpha=.03, bias_clip=.05, exposure_s=.08, search_spread=4.)
    fix_errors, inertial = [], []
    for k, (jpeg, pose) in enumerate(down_lens_jpegs(180)):
        answer = fix.handle(dict(session="replay", start=k == 0, seed=0, time_s=pose["time_s"],
                                 truth=[pose["north_m"], pose["east_m"]], picture=base64.b64encode(jpeg).decode(),
                                 pose={key: pose[key] for key in ("heading_deg", "pitch_deg", "roll_deg", "altitude_m")}))
        fix_errors.append(answer["error_m"])
        inertial.append(answer["inertial_error_m"])
    fix_errors = np.array(fix_errors)
    # 2026-12-13: photo-all alone on test_24 from 20 s, six pictures a second, 0.4 to 0.6 m on average; final-clean
    # with the bias dead reckoning in 0.08 s terms, 0.2 to 0.3 m.
    assert fix_errors.mean() < 1. and np.quantile(fix_errors, .95) < 2.
    assert fix_errors[-1] < inertial[-1]
