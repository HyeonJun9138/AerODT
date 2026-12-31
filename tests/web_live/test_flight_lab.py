"""Public, per-owner contract and repeatable concept-model acceptance checks."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import secrets
import struct

from fastapi.testclient import TestClient
import numpy as np
import pytest

from data.simulation.electric_designs import ElectricDesigns
from data.simulation.workspace_seed import seed_simulation_workspace
from models.packages.electric_lab.design import design, family, geometry, presets, report
from engine.runtime.electric_lab.motion import ElectricFlight
from server.simulation_host.research_pin import configure
from server.web_dashboard.application import create_app
from solutions.aam.aircraft_design import desain
from solutions.aam.aircraft_analysis import trials
from solutions.aam.aircraft_analysis.hangar import Hangar

LAB = "/api/v1/flight-lab/"
ROOT = Path(__file__).resolve().parents[2]
ALTO = presets()[0]["design"]
QUAD = next(row["design"] for row in presets() if row["id"] == "nori")


@pytest.fixture
def dashboard(tmp_path):
    seed_simulation_workspace(tmp_path, ROOT / "data/simulation/examples/seoul_uam")
    pin = f"{secrets.randbelow(10000):04}"
    path = tmp_path / "settings/research_pin.json"
    configure(path, pin)
    app = create_app(dict(workspace_directory=str(tmp_path), cache_directory=str(tmp_path / "cache"),
                          research_pin_file=str(path), vworld_prefetch_radius_m=0, airspace_enabled=False,
                          physical_uam_url="", celestrak_enabled=False), sources=())
    app.state.test_pin = pin
    return app


def client(app):
    c = TestClient(app)
    assert c.get("/").status_code == 200
    return c


@pytest.mark.parametrize("row", presets(), ids=lambda row: row["id"])
def test_layout_missions_and_hover_hold(row):
    d = row["design"]
    r = report(d)
    g = r["geometry"]
    count, tilt, pusher = family()["layouts"][d["airframe"]]
    assert r["ready"] and r["thrust_weight"] > 1
    assert len(g["motors"]) == count + int(pusher)
    assert sum(m["tilt"] for m in g["motors"]) == tilt
    assert min(g["inertia"]) > 0
    test = trials.trial(d, {"wind": 5})
    result, end = test["result"], test["frames"][-1]
    assert result["passed"], result
    assert result["cruise_mps"] == pytest.approx(d["cruise_mps"], rel=.1)
    assert result["pad_error_m"] < 1 and result["peak_cross_m"] < 5
    assert end["grounded"] and end["impact_mps"] < 1.5
    assert 0 < end["battery_pct"] < 100
    assert (100-end["battery_pct"])*10*d["battery_kwh"] == pytest.approx(end["energy_wh"])
    assert len(test["frames"]) == round(end["time_s"]*10)
    assert max(f["tilt_deg"] for f in test["frames"]) > 45 if tilt else not any(
        f["tilt_deg"] for f in test["frames"])


def test_only_grade_height_at_hover_and_fail_honestly():
    landing = trials.trial(ALTO, {"case": "landing"})
    assert landing["result"]["passed"] and landing["result"]["rms_m"] < .2
    assert landing["frames"][-1]["altitude_m"] == 0
    failure = trials.trial(QUAD, {"case": "oei", "motor": 3})
    assert not failure["result"]["passed"]
    assert failure["frames"][-1]["failed_motor"] == 2
    assert all(s["rotors_rpm"][2] == 0 for s in failure["frames"] if s["stage"] == "oei")
    with pytest.raises(ValueError):
        trials.trial(QUAD, {"case": "transition"})
    with pytest.raises(ValueError):
        trials.trial(QUAD, {"case": "oei", "motor": 5})
    assert not report(design(dict(ALTO, diameter_m=5)))["ready"]


@pytest.mark.parametrize("row", [p for p in presets() if family()["layouts"][p["design"]["airframe"]][2]])
def test_pusher_loss_is_exercised_and_graded_under_load(row):
    d = row["design"]
    index = next(i for i, m in enumerate(geometry(d)["motors"]) if m["pusher"])
    trial = trials.trial(d, {"case": "oei", "motor": index+1})
    active = [s for s in trial["frames"] if s["stage"] == "cruise"]
    lost = [s for s in trial["frames"] if s["stage"] == "oei"]
    assert active[-1]["rotors_rpm"][index] > 0
    assert active[-1]["north_mps"] == pytest.approx(d["cruise_mps"], rel=.10)
    assert lost and all(s["failed_motor"] == index and s["rotors_rpm"][index] == 0 for s in lost)
    assert all(s["target_mps"] >= d["cruise_mps"] for s in lost)
    final = sum(s["north_mps"] for s in lost[-30:])/len(lost[-30:])
    assert trial["result"]["cruise_mps"] == pytest.approx(final)
    if final < .9*d["cruise_mps"]:
        assert not trial["result"]["passed"]


def test_design_controller_has_stable_step_and_finite_energy(dashboard):
    a = ElectricFlight(ALTO)
    b = ElectricFlight(ALTO)
    for _ in range(10):
        a.step(0, 0, 2, 0, .1)
    b.step(0, 0, 2, 0, 1.)
    assert a.observe() == b.observe()
    assert a.observe()["altitude_m"] > 0
    b.close()
    with pytest.raises(ValueError):
        b.step(0, 0, 0, 0, .1)
    c = client(dashboard)
    response = c.post(LAB+"tune", json={"design": ALTO}, headers={"Accept": "application/x-ndjson"})
    assert response.status_code == 200 and response.headers["content-type"].startswith("application/x-ndjson")
    *events, final = [json.loads(s) for s in response.iter_lines()]
    tuning = final["result"]
    assert [e["completed"] for e in events] == list(range(1,33))
    scenes = ["step","gust","landing","mission"]
    assert [(e["candidate"],e["case"]) for e in events] == [(i,s) for i in range(1,9) for s in scenes]
    assert all(e["total"] == 32 for e in events)
    assert tuning["runs"] == 32 and tuning["dt_s"] == .02 and tuning["simulated_s"] > 900
    assert len({tuple(c["gains"].values()) for c in tuning["candidates"]}) == 8
    assert tuning["candidates"][tuning["selected"]]["eligible"]
    assert [pair["case"] for pair in tuning["comparisons"]] == scenes
    for pair in tuning["comparisons"]:
        assert pair["after"]["passed"]
        for m in (pair["after"],pair["before"]):
            assert len(m["plot"]) > 40 and m["plot"][0][0] == 0 and m["energy_wh"] > 0
            assert all(a[0]<b[0] for a,b in zip(m["plot"],m["plot"][1:]))
    assert tuning["comparisons"][-1]["after"]["stages"] == ["takeoff","transition","cruise","reverse","landing"]
    assert tuning["comparisons"][-1]["after"]["max_tilt_deg"] > 60
    assert tuning["after"] <= tuning["before"] and tuning["evaluations"] == 8
    assert tuning["design"]["mtow_kg"] == ALTO["mtow_kg"]
    for goal in ("hover", "range", "reserve"):
        study = trials.recommend(ALTO, {"goal": goal})
        assert study["evaluations"] > 3 and report(study["design"])["ready"]


@pytest.mark.parametrize("updates", [
    {"shell": "kp2a"}, {"shell": "../outside"}, {"shell": []}, {"name": "<img>"}, {"name": " "}, {"owner": "fake"}, {"area_m2": 0}, {"accent": "a"},
    {"airframe": "jet"}, {"motor_kw": float("nan")}, {"seats": 1.5}, {"mtow_kg": True},
    {"body_style": "../outside"}, {"blade_set": None}, {"blade_set": "camera"},
    {"body_style": "kp2a", "seats": 0}, {"body_style": "kp2a", "airframe": "vtol-front-tiltrotor", "shell": "kp2a"},
])
def test_design_rejects_invalid_spec(updates):
    with pytest.raises(ValueError):
        design(dict(ALTO, **updates))


def test_simultaneous_revision_writes(tmp_path):
    repo = ElectricDesigns(tmp_path / "test.sqlite")
    first = repo.save("one", ALTO)

    def update(_):
        try:
            return repo.save("one", QUAD, first["id"])["revision"]
        except FileExistsError:
            return 0

    with ThreadPoolExecutor(max_workers=3) as pool:
        assert sorted(pool.map(update, range(3))) == [0, 0, 2]
    assert repo.read("one", first["id"])["design"] == ALTO
    assert repo.current("two") == []
    for n in range(21):
        repo.record("one", first["id"], {"n": n})
    assert [v["n"] for v in repo.tests("one", first["id"])] == list(range(20, 0, -1))


def test_the_flights_of_a_shape_are_found_behind_many_of_other_shapes(tmp_path):
    # Three other shapes were tried on the way, twenty flights each, and the first one was taken again: its own flights were gone.
    repo = ElectricDesigns(tmp_path / "shapes.sqlite")
    hangar = Hangar(repo)
    hangar.owner.set("one")
    saved = repo.save("one", ALTO)
    for n in range(5):
        repo.record("one", saved["id"], dict(n=n))
    for span_m in (13., 14., 15.):
        saved = repo.save("one", dict(ALTO, span_m=span_m), saved["id"])
        for _ in range(20):
            repo.record("one", saved["id"], dict(n=99))
    saved = repo.save("one", dict(ALTO, accent="#cc3344"), saved["id"])
    assert [row["n"] for row in hangar.tests(saved["id"])] == [4, 3, 2, 1, 0]


@pytest.mark.parametrize("aircraft", [ALTO, {k:v for k,v in QUAD.items() if k!="shell"},
                                      next(p["design"] for p in presets() if p["id"]=="kp2a")],
                         ids=["passenger", "drone", "joined"])
def test_name_reads_left_to_right_on_both_sides_of_the_model(aircraft):
    from models.electric_visual import Shape
    decals = [(pos, uv) for _, paint, pos, _, _, uv in Shape(aircraft).parts if paint == "stencil"]
    assert len(decals) == 2
    for pos, uv in decals:
        # Seen from +Z the screen right vector is +X. Both reverse at -Z.
        left, right = uv[:, 0].argmin(), uv[:, 0].argmax()
        assert (pos[right, 0] - pos[left, 0]) * pos[left, 2] > 0
        assert pos[uv[:, 1].argmin(), 1] > pos[uv[:, 1].argmax(), 1]


def test_shared_visuals_are_immutable_and_scoped(dashboard):
    a, b = client(dashboard), client(dashboard)
    assert a.get(LAB+"catalog").json()["can_save"]
    model = a.post(LAB+"save", json={"design": ALTO}).json()
    key, uri = model["id"], model["model_url"]
    glb = a.get(uri)
    assert glb.content[:4] == b"glTF" and "no-store" in glb.headers["cache-control"]
    assert a.get(uri, headers={"sec-fetch-mode": "navigate"}).status_code == 404
    length, = struct.unpack_from("<I", glb.content, 12)
    doc = json.loads(glb.content[20:20+length])
    names = {node.get("name") for node in doc["nodes"]}
    assert all(m["node"] in names for m in model["propellers"])
    assert all(m["name"] in names for m in model["tilt"]["nodes"])
    assert a.get(model["preview_url"]).content.startswith(b"\x89PNG")
    assert a.post(LAB+"portrait", json={"design": ALTO}).content.startswith(b"\x89PNG")
    for url in (uri, model["preview_url"], LAB+f"designs/{key}/tests"):
        assert b.get(url).status_code == 404
    assert b.get(LAB+"designs").json() == []
    assert b.post(LAB+"archive", json={"id": key}).status_code == 404
    assert b.post(LAB+"save", json={"id": key, "design": ALTO}).status_code == 404
    assert key not in b.get("/api/v1/drone/config").text
    assert key in a.get("/api/v1/drone/config").text
    assert key in a.get("/api/simulation/plans/options").text
    assert key not in b.get("/api/simulation/plans/options").text
    body = dict(visual_asset_id=key, from_vertiport="VP001", to_vertiport="VP002", passengers=1)
    plan = a.post("/api/simulation/plans/preview", json=body).json()["plan"]
    assert plan["aircraft"]["electric_visual"]["model_url"] == uri
    assert b.post("/api/simulation/plans/preview", json=body).status_code >= 400
    test = a.post(LAB+"trial", json=dict(id=key, design=ALTO, options={"case": "landing"}))
    assert test.json()["recorded"] and a.get(LAB+f"designs/{key}/tests").json()[0]["result"]["passed"]
    second = a.post(LAB+"save", json={"design": QUAD, "id": key}).json()
    assert second["revision"] == 2 and second["root"] == key
    assert a.post(LAB+"save", json={"design": QUAD, "id": key}).status_code == 409
    assert a.post(LAB+"archive", json={"id": second["id"]}).is_success
    assert a.get(LAB+"designs").json() == []
    assert a.get(uri).content == glb.content


def test_drone_socket_keeps_owner_across_worker_thread(dashboard):
    c = client(dashboard)
    model = c.post(LAB+"save", json={"design": ALTO}).json()
    with c.websocket_connect("/api/v1/drone/flight") as ws:
        ws.send_json(dict(type="start", model=model["id"], family="multirotor", scenario="free", mode="normal"))
        assert ws.receive_json()["type"] == "ready"
        ws.send_json(dict(type="action", action="takeoff"))
        for _ in range(25):
            sample = ws.receive_json()["state"]
            if sample["altitude_m"] > .1:
                break
        assert sample["altitude_m"] > .1
        assert len(sample["rotors_rpm"]) == len(geometry(ALTO)["motors"])


def test_external_programs_cannot_be_selected_by_client(dashboard, monkeypatch):
    c = client(dashboard)
    monkeypatch.setattr(desain, "installation", lambda: None)
    assert not c.get(LAB+"catalog").json()["desain"]
    assert c.post(LAB+"optimize", json=dict(design=ALTO, options={"python": "invalid"})).status_code == 422
    assert c.post(LAB+"save", json=dict(design=ALTO), headers={"origin": "https://other.invalid"}).status_code == 403
    assert c.post(LAB+"examine", json=dict(design=ALTO, invalid="A"*16384)).status_code == 413
    assert c.post(LAB+"examine", json=dict(design=ALTO, options={"temp": -800})).status_code == 422


def test_only_research_features_require_pin(dashboard):
    a, b = client(dashboard), client(dashboard)
    unlock = "/api/v1/research/unlock"
    api = "/api/landing-assist/catalog"
    assert a.get(api).status_code == 403
    assert a.get(LAB+"catalog").status_code == 200
    assert a.post(unlock, json={"pin": "test"}).status_code == 403
    assert a.post(unlock, json={"pin": dashboard.state.test_pin}).json() == {"open": True}
    assert a.get(api).status_code == 200 and b.get(api).status_code == 403
    tab = {"X-AeroDT-Workspace": "t1"}
    assert a.get(api, headers=tab).status_code == 403
    assert a.post(unlock, json={"pin": dashboard.state.test_pin}, headers=tab).is_success
    assert a.get(api, headers=tab).status_code == 200
    assert a.post("/api/v1/research/lock", json={}, headers=tab).json() == {"open": False}
    assert a.get(api, headers=tab).status_code == 403
    assert a.get(api).status_code == 200
    wrong = f"{(int(dashboard.state.test_pin)+1)%10000:04}"
    for _ in range(5):
        assert b.post(unlock, json={"pin": wrong}).status_code == 403
    assert b.post(unlock, json={"pin": dashboard.state.test_pin}).status_code == 429


def test_signed_in_owner_survives_a_second_browser_and_isolated_on_logout(tmp_path, dashboard, monkeypatch):
    from server.simulation_host.desktop import local_portal
    monkeypatch.delenv("AERODT_MAIL_FILE", raising=False)
    local = "http://127.0.0.1:8767"
    server = local_portal(dashboard, tmp_path, 8767)
    credentials = secrets.token_hex(16) + "a1!"
    accounts = ["pilot@example.test", "observer@example.test"]

    def browser():
        return TestClient(server, base_url=local, headers={"Origin": local}, client=("127.0.0.1", 3427),
                          follow_redirects=False)

    def login(c, index):
        reply = c.post("/account/login", data={"username": accounts[index], "password": credentials})
        assert reply.status_code == 303
        assert c.get("/api/health", headers={"X-AeroDT-Workspace": "t0"}).headers["x-aerodt-member"] == "native"

    with browser() as c:
        for email in accounts:
            assert c.post("/account/join", data=dict(name="Flight test", email=email, password=credentials,
                                                      confirm=credentials)).status_code == 200
        login(c, 0)
        first = c.post(LAB+"save", json={"design": QUAD}).json()
        assert c.post("/api/v1/research/unlock", json={"pin": dashboard.state.test_pin}).status_code == 200
        assert c.post("/account/logout").status_code == 303
        login(c, 1)
        assert c.get(LAB+"designs", headers={"X-AeroDT-Design-Owner": accounts[0]}).json() == []
        assert c.get("/api/landing-assist").status_code == 403
        assert c.get(first["model_url"], headers={"referer": local+"/"}).status_code == 404
        assert c.post("/account/logout").status_code == 303
    with browser() as other:
        login(other, 0)
        assert other.get(LAB+"designs").json()[0]["id"] == first["id"]
        assert other.get(first["model_url"], headers={"referer": local+"/"}).content.startswith(b"glTF")
        assert other.get("/api/landing-assist").status_code == 403



def test_flight_lab_from_seoul_preview_to_charge_has_one_pose_and_one_clock(dashboard):
    from solutions.aam.aircraft_analysis.route import fly
    browser = client(dashboard)
    model = browser.post(LAB+"save", json={"design": ALTO}).json()
    request = dict(visual_asset_id=model["id"], from_vertiport="VP001", to_vertiport="VP002", passengers=2)
    endpoint = "/api/simulation/plans/preview"
    assert not browser.post(endpoint, json=dict(request, control_mode="manual")).is_success
    plan = browser.post(endpoint, json=request).json()["plan"]
    predicted = plan["totals"].copy()
    assert len(plan["aircraft"]["electric_visual"]["label_bounds"]["profile"]) > 10
    run = fly(plan, ALTO, rate_hz=5)
    summary = run["summary"]
    assert summary["engine"] == "electric_6dof"
    assert summary["max_tilt_deg"] > 60
    assert summary["impact_mps"] < 1.5 and summary["touchdown_error_m"] < .9
    assert 0 < summary["battery_min_pct"] < 100
    assert summary["max_cross_track_m"] < 25
    assert plan["totals"]["flight_duration_s"] == pytest.approx(predicted["flight_duration_s"], rel=.1)
    assert plan["totals"]["energy_kwh"] == pytest.approx(predicted["energy_kwh"], rel=.2)
    assert plan["totals"]["duration_s"] > plan["totals"]["flight_duration_s"]
    assert run["states"][-1]["stage"] == "charge"
    for a, b in zip(run["states"], run["states"][1:]):
        assert b["t"] > a["t"]
        assert b["distance_done_m"] >= a["distance_done_m"]
        if b["engine"] != a["engine"]:
            assert abs((b["heading_deg"]-a["heading_deg"]+180)%360-180) < 2



@pytest.mark.parametrize("asset", ["kp2a", "kp2a_skid", "kp2c", "nori", "porter", "compact"])
def test_stock_aircraft_mask_and_drive_pivots(asset):
    from models.electric_visual import Shape
    source = next(row["design"] for row in presets() if row["id"] == asset)
    variants = [source, dict(source, wing_height=.55, wing_pct=50., dihedral_deg=7.)]
    models = [Shape(d) for d in variants]
    for model in models:
        nodes = {p["name"]: p for p in model.nodes}
        for i, m in enumerate(model.g["motors"]):
            mount = nodes[f"Tilt_{i}"]
            assert mount["translation"] == pytest.approx([m["x"],m["z"],m["y"]])
            fan = next(index for index in mount["children"] if model.nodes[index]["name"] == f"Rotor_{i}")
            positions = np.concatenate([v for node, _, v, _, _, _ in model.parts if node == fan])
            radial = np.hypot(positions[:,0],positions[:,2])
            assert 2*radial.max() == pytest.approx(source["diameter_m"], rel=.035)
        for node, _, v, n, f, _ in model.parts:
            assert np.isfinite(v).all() and np.isfinite(n).all()
            assert f.min()>=0 and f.max()<len(v) and v.shape==n.shape
        if not model.g["wing"]:
            plate = [(v,uv) for _,paint,v,_,_,uv in model.parts if paint=="stencil"]
            assert len(plate)==1
            v,uv = plate[0]
            assert np.ptp(v[:,1]) < 1.e-7 and np.ptp(uv,axis=0) == pytest.approx([1.,1.])
        else:
            assert "JoinedWing" in nodes and "LiftBoom" in nodes
    if not source["area_m2"]:
        return

    def part(model, role):
        return np.concatenate([v for node,paint,v,_,_,_ in model.parts if model.nodes[node]["name"] == role])

    # Lowering the wing must not tear the roof, leave the booms behind or
    # displace the undercarriage. The upper rear tail saddle stays in place.
    a, b = models
    for i,m in enumerate(a.g["motors"]):
        shift = b.g["motors"][i]["z"] - m["z"]
        assert np.allclose(part(b,"LiftBoom")[:,1]-part(a,"LiftBoom")[:,1],shift)
    for model in models:
        assert part(model,"Airframe")[:,1].min() == pytest.approx(-model.g["clearance_m"],abs=.008)
    def main_hull(model):
        return max((v for node,paint,v,_,_,_ in model.parts if not node and paint=="shell"),key=len)
    assert np.allclose(main_hull(a), main_hull(b))
    assert not np.allclose(part(a,"JoinedWing"),part(b,"JoinedWing"))
    if source["seats"]:
        def glass(model):
            return sum(np.linalg.norm(np.cross(v[f[:,1]]-v[f[:,0]], v[f[:,2]]-v[f[:,0]]),axis=1).sum()/2
                       for _,paint,v,_,f,_ in model.parts if paint=="canopy")
        assert .3*glass(a) < glass(b) < glass(a)*.99


def test_tuning_rejects_a_gain_that_only_fixes_one_manoeuvre():
    from solutions.aam.aircraft_analysis.tuning import guarded
    ok = dict(passed=True, score=1., peak_deg=7., height_rms_m=.3, impact_mps=.3, energy_wh=5.)
    base = [ok]*4
    for failure in ({"passed": False}, {"impact_mps": .66}, {"peak_deg": 16.}, {"height_rms_m": 1.1},
                    {"energy_wh": 6.}, {"score": 1.5}):
        assert not guarded(base, [dict(ok,score=0.),ok,ok,dict(ok,**failure)])


def test_failed_tuning_stream_ends_with_one_error(dashboard):
    c = client(dashboard)
    response = c.post(LAB+"tune", json={"design": dict(ALTO, shell="bad")},
                      headers={"Accept":"application/x-ndjson"})
    assert list(response.json()) == ["error"]
    assert c.post(LAB+"tune",json={"design": dict(ALTO, shell="bad")}).status_code == 422



def test_records_on_the_same_tick_are_kept_in_the_correct_scope(tmp_path, monkeypatch):
    from datetime import datetime
    from data.simulation import electric_designs

    class Frozen(datetime):
        @classmethod
        def now(cls, tz):
            return cls(2026, 1, 1, 0, 0, tzinfo=tz)

    monkeypatch.setattr(electric_designs, "datetime", Frozen)
    db = ElectricDesigns(tmp_path / "simultaneous.sqlite")
    a = db.save("a",ALTO)["id"]
    b = db.save("b",ALTO)["id"]
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda i: db.record("a",a,dict(n=i)), range(14)))
    db.record("b",b,dict(n=33))
    rows = db.tests("a",a)
    assert sorted(r["n"] for r in rows) == list(range(14))
    assert all(l["saved"] > r["saved"] for l,r in zip(rows,rows[1:]))
    assert db.tests("b",b)[0]["saved"] == rows[-1]["saved"]


def _blade_hits(triangles, hub, normal, radius):
    """Intersect static triangles with a rotor plane, excluding its spinner."""
    relative = triangles-hub
    heights = relative[:,:,0]*normal[0] + relative[:,:,1]*normal[1]
    crossings = (heights.min(axis=1)<=0) & (heights.max(axis=1)>=0)
    if not crossings.any():
        return False
    v, h = relative[crossings], heights[crossings]
    other = [1,2,0]
    delta = h-h[:,other]
    mask = (h*h[:,other]<=0) & (np.abs(delta)>1.e-12)
    fraction = h / np.where(mask,delta,1.)
    points = v+fraction[:,:,None]*(v[:,other]-v)
    # The closest point can be inside the segment even when both endpoints
    # lie outside the blade sweep. Include the actual tip chord and sweep.
    ix = np.arange(len(points))
    p = points[ix,mask.argmax(axis=1)]
    edge = points[ix,2-mask[:,::-1].argmax(axis=1)]-p
    along = -np.sum(p*edge,axis=1)/np.maximum(1.e-20,np.sum(edge*edge,axis=1))
    minimum = np.linalg.norm(p+edge*np.clip(along,0,1)[:,None],axis=1)
    beyond_hub = np.any(mask & (np.linalg.norm(points,axis=2)>.105*radius),axis=1)
    return np.any(beyond_hub & (minimum<1.008*radius))


@pytest.mark.parametrize("asset", [row["id"] for row in presets()])
def test_rotor_sweeps_clear_the_wing_boom_tail_and_parking_plane(asset):
    from models.electric_visual import Shape
    source = next(row["design"] for row in presets() if row["id"] == asset)
    designs = [source]
    if asset in ("kp2a", "kp2a_skid"):
        for layout in family()["layouts"]:
            variant = dict(source, airframe=layout, body_style=asset)
            variant.pop("shell")
            designs.append(design(variant))
    if asset in ("terra","han"):
        designs.append(dict(source,wing_height=.55,wing_pct=50.,dihedral_deg=7.))
    if asset in ("orion","mira"):
        designs.append(dict(source,wing_height=.62,sweep_deg=20.,dihedral_deg=7.))
    for d in designs:
        craft = Shape(d)
        stationary = np.concatenate([v[f] for node,paint,v,_,f,_ in craft.parts
                                     if not craft.nodes[node]["name"].startswith(("Rotor_","Tilt_"))
                                     and paint not in ("stencil","bezel","panel_line")])
        lo, hi = stationary.min(1), stationary.max(1)
        r = d["diameter_m"]/2
        for i,m in enumerate(craft.g["motors"]):
            pivot = np.array([m["x"],m["z"],m["y"]])
            a, b = m.get("shaft_x_m",0.), m["disk_up_m"]
            bound = np.hypot(abs(a)+1.01*r,b)
            triangles = stationary[((lo<pivot+bound)&(hi>pivot-bound)).all(1)]
            angles = range(91) if m["tilt"] else [90 if m["pusher"] else 0]
            for angle in angles:
                c, s = np.cos(np.deg2rad(angle)), np.sin(np.deg2rad(angle))
                hub = pivot + [a*c+b*s,b*c-a*s,0.]
                if angle==0 or not m["tilt"]:
                    assert hub[1]-1.008*r*s > -craft.g["clearance_m"], (i,angle)
                assert not _blade_hits(triangles,hub,(s,c),r), (i,angle)

def test_optimize_stream_verifies_editable_geometry_before_ranking(dashboard, monkeypatch):
    checked = []
    monkeypatch.setattr(desain, "installation", lambda: (ROOT, ROOT/"python"))
    def solve(command, work, env, payload, progress):
        if "verify" in payload:
            items = payload["verify"]
            checked.extend(items)
            if progress:
                progress(dict(phase="verify", completed=1, total=1))
            return [dict(ld=7., score=-4., feasible=False)]
        d = payload["design"]
        if progress:
            progress(dict(phase="generate", completed=2, total=2))
        return [dict(metrics=dict(ld=6., score=1., feasible=True,step=0),design=d),
                dict(metrics=dict(ld=9., score=4., feasible=True,step=1),design=dict(d,span_m=d["span_m"]*1.01))]
    monkeypatch.setattr(desain,"_solve",solve)
    c = client(dashboard)
    res = c.post(LAB+"optimize",json={"design": ALTO},headers={"Accept":"application/x-ndjson"})
    start, end, done = [json.loads(line) for line in res.text.splitlines()]
    assert start["phase"]=="generate" and end["phase"]=="verify"
    assert done["result"]["design"]==ALTO
    assert done["result"]["history"][1]["score"]==-4.
    assert checked[0]["report"]["geometry"]==geometry(checked[0]["design"])
    assert c.post(LAB+"optimize",json={"design": ALTO}).json()==done["result"]


@pytest.mark.parametrize("asset", ["compact","nori","porter"])
def test_rotor_study_planform_uses_library_stations(asset):
    d = next(row["design"] for row in presets() if row["id"]==asset)
    study = trials.recommend(d, {})
    for side, aircraft in (("before",d), ("after",study["design"])):
        assert study[side]["stations"]==[[p["x"],p["y"]] for p in geometry(aircraft)["motors"]]


@pytest.mark.parametrize("az,el,vector", [(0,0,(-4,0,0)), (180,0,(4,0,0)), (-90,0,(0,4,0)),
                                         (90,0,(0,-4,0)), (30,90,(0,0,4)), (0,-90,(0,0,-4))])
def test_flight_wind_source_and_range(az, el, vector):
    opts = dict(wind_speed_mps=4, wind_azimuth_deg=az, wind_elevation_deg=el)
    assert trials.trial_wind(opts)[0] == vector
    for key, bad in [("wind_speed_mps", -1), ("wind_speed_mps", 14.1), ("wind_elevation_deg", 91),
                     ("wind_azimuth_deg", -181), ("wind_speed_mps", True), ("wind_elevation_deg", float("nan"))]:
        with pytest.raises(ValueError):
            trials.trial_wind({**opts, key: bad})


def test_flight_vector_is_in_the_integrator_and_sampled_with_each_drive():
    opts = dict(case="takeoff", height=5)
    old = trials.trial(QUAD, dict(opts, wind=4))
    side = trials.trial(QUAD, dict(opts, wind_speed_mps=4, wind_azimuth_deg=-90))
    assert old == side
    steady = trials.trial(QUAD, opts)
    down = trials.trial(QUAD, dict(opts, wind_speed_mps=3, wind_elevation_deg=90))
    f, calm = (x["frames"][20] for x in (down,steady))
    assert f["wind_ned_mps"] == (0.,0.,3.)
    assert f["airspeed_mps"] == pytest.approx(np.hypot(f["speed_mps"],f["climb_mps"]+3.))
    assert f["power_kw"] != pytest.approx(calm["power_kw"])
    assert f["rotor_thrust_n"] != pytest.approx(calm["rotor_thrust_n"])
    assert np.mean(f["rotor_induced_mps"]) == pytest.approx(f["downwash_mps"])
    assert side["frames"][20]["east_m"] != pytest.approx(calm["east_m"])


def test_flight_gust_keeps_direction_and_oei_is_unpowered():
    gust = trials.trial(QUAD, dict(case="gust", height=5, wind_speed_mps=2, wind_azimuth_deg=45,
                                    wind_elevation_deg=30))
    samples = [f for f in gust["frames"] if f["stage"] == "gust"]
    assert len(samples) >= 66
    for i, f in enumerate(samples):
        assert f["wind_ned_mps"] == pytest.approx(np.array([-(3/8)**.5,-(3/8)**.5,.5])*(9 if 20<=i<65 else 2))
    failed = trials.trial(QUAD, dict(case="oei", height=5, motor=2))["frames"]
    assert all(f["rotor_thrust_n"][1] == f["rotor_induced_mps"][1] == 0 for f in failed if f["stage"] == "oei")


@pytest.mark.parametrize("north_wind,demand,braking", [(-6.,20.,False),(6.,14.,True)])
def test_electric_brake_follows_ground_speed_command(north_wind, demand, braking):
    sim = ElectricFlight(ALTO, altitude=20, wind_ned_mps=(north_wind,0.,0.))
    sim.velocity[0]=20.
    sim.advance(sim.DT,(demand,0.,0.,0.))
    assert bool(sim.brake>0) is braking


def test_vertical_wind_changes_trim_without_moving_altitude_target():
    d=next(row["design"] for row in presets() if row["id"]=="kp2a")
    traces=[]
    for elevation in (-90,90):
        run=trials.trial(d,dict(case="cruise",wind_speed_mps=3,wind_elevation_deg=elevation))
        last=run["frames"][-1]
        assert last["target_m"]==20
        traces.append(last["pitch_deg"])
    assert traces[1]>traces[0]+3.


def test_trial_http_wind_and_recorded_conditions(dashboard):
    c = client(dashboard)
    assert c.get(LAB+"catalog").json()["directional_wind"]
    saved = c.post(LAB+"save", json=dict(design=QUAD)).json()
    params = dict(wind_speed_mps=5,wind_azimuth_deg=45,wind_elevation_deg=20,height=8)
    req = dict(id=saved["id"],design=QUAD,options=dict(case="takeoff",**params))
    response = c.post(LAB+"trial",json=req)
    assert response.status_code == 200
    sample = response.json()["frames"][-1]
    assert sample["wind_ned_mps"] == pytest.approx(trials.trial_wind(params)[0])
    assert len(sample["rotor_thrust_n"]) == len(sample["rotor_induced_mps"]) == 4
    data = c.get(LAB+"designs/"+saved["id"]+"/tests").json()
    assert data[0]["options"] == params
    req["options"]["wind_speed_mps"]=20
    assert c.post(LAB+"trial",json=req).status_code in (400,422)
    assert len(c.get(LAB+"designs/"+saved["id"]+"/tests").json()) == 1


def test_controller_queue_is_fifo_private_idempotent_and_recoverable(tmp_path):
    from data.simulation.controller_queue import ControllerQueue
    from data.simulation.electric_designs import ElectricDesigns
    from contextlib import closing
    store = ElectricDesigns(tmp_path/"study.sqlite")
    q = ControllerQueue(store.path)
    a = store.save("a",ALTO)
    b = store.save("b",QUAD)
    first = q.enqueue("a",a)
    assert q.enqueue("a",a)==first
    second = q.enqueue("b",b)
    assert [r["id"] for r in q.list_for("a")["jobs"]]==[first]
    job=q.claim()
    assert job["id"]==first and not q.claim()
    assert q.list_for("b")["jobs"][0]["position"]==2
    assert q.update(job,progress=dict(total=320,completed=3))
    with closing(q.open()) as db,db:
        db.execute("UPDATE controller_study SET touched=0 WHERE status='running'")
    retry=ControllerQueue(store.path).claim()
    assert retry["id"]==first and retry["lease"]!=job["lease"]
    assert not q.update(job,status="failed")
    assert q.update(retry,status="done",result={"runs":320})
    assert q.claim()["id"]==second
    assert q.result("a",first)["aircraft"]==a["id"]
    with pytest.raises(LookupError):
        q.result("b",first)


def test_study_requires_owned_saved_revision_and_exposes_only_own_results(dashboard):
    a,b=client(dashboard),client(dashboard)
    model=a.post(LAB+"save",json={"design":QUAD}).json()
    job=a.post(LAB+"qualify",json={"id":model["id"],"owner":"other"}).json()
    assert job["runs"]==320
    assert b.get(LAB+"controllers").json()["jobs"]==[]
    assert b.post(LAB+"qualify",json={"id":model["id"]}).status_code==404
    assert b.get(LAB+"controllers/"+job["id"]).status_code==404
    a.post(LAB+"save",json={"id":model["id"],"design":QUAD}).raise_for_status()
    assert a.post(LAB+"qualify",json={"id":model["id"]}).status_code==409


def test_study_uses_fresh_holdout_cases_and_cannot_buy_a_failed_landing():
    from solutions.aam.aircraft_analysis.qualification import study, COUNT, HOLDOUT, SEARCH
    seen=[]
    def evaluate(d,case,params):
        seen.append((d["response"],case))
        failure=(case,params) in HOLDOUT and case=="landing" and d["response"]!=QUAD["response"]
        return dict(case=case,passed=not failure,reason="settling" if failure else None,
                    duration_s=2,score=2.-d["response"],impact_mps=.2,peak_deg=10.,height_rms_m=.1,energy_wh=1.)
    progress=[]
    out=study(QUAD,progress.append,evaluate)
    assert len(seen)==out["runs"]==COUNT*len(SEARCH)+4*len(HOLDOUT)
    assert [e["completed"] for e in progress]==list(range(1,321))
    assert len({tuple(r["gains"].values()) for r in out["candidates"]})==COUNT
    assert out["design"]["response"]==QUAD["response"]
    assert all(row["passed"] for row in out["checks"])


def test_controller_reports_are_addressed_by_membership_only(monkeypatch):
    from types import SimpleNamespace
    from hashlib import blake2s
    from communication.web.simulation_host import mail
    from server.simulation_host.desktop import controller_letter
    sent=[]
    monkeypatch.setattr(mail,"deliver",lambda settings,message:sent.append(message))
    access=SimpleNamespace(members=SimpleNamespace(directory=lambda:[
        ("one@example.test","1","seat1"),("two@example.test","2","seat2")]),
        mail_settings=lambda:dict(sender="host@example.test"))
    owner=lambda s:blake2s(s.encode(),digest_size=16).hexdigest()
    job=dict(name="DEMO",revision=2,owner=owner("member:seat2"))
    assert controller_letter(access,job,dict(checks=[],selected=None,runs=320,elapsed_s=140))=="sent"
    assert str(sent[0]["To"])=="two@example.test" and sent[0].is_multipart()
    assert controller_letter(access,dict(job,owner=owner("developer:shared")),None)=="shared"
    assert len(sent)==1


def test_developer_shelf_is_shared_but_not_a_member_shelf(tmp_path,dashboard,monkeypatch):
    from server.simulation_host.desktop import local_portal
    monkeypatch.delenv("AERODT_MAIL_FILE",raising=False)
    origin="http://127.0.0.1:8767"
    portal=local_portal(dashboard,tmp_path,8767)
    def dev():
        c=TestClient(portal,base_url=origin,headers={"Origin":origin},client=("127.0.0.1",3427),follow_redirects=False)
        assert c.post("/account/developer").status_code==303
        c.get("/")
        return c
    a,b=dev(),dev()
    key=a.post(LAB+"save",json={"design":QUAD}).json()["id"]
    assert b.get(LAB+"catalog").json()["shared"]
    assert b.get(LAB+"designs").json()[0]["id"]==key
    assert client(dashboard).get(LAB+"designs").json()==[]
    a.close()
    b.close()


def test_practice_takeoff_reversal_braking_and_landing_share_the_lab_controller():
    from solutions.aam.aircraft_analysis.pilot_check import check
    for d in (QUAD,next(p["design"] for p in presets() if p["id"]=="kp2a")):
        result=check(d,heading=-65.,wind=(1.2,-2.,.4))
        assert result["passed"] and result["max_mps"]>3
        assert result["stop_mps"]<.5 and result["impact_mps"]<.6


@pytest.mark.parametrize("row", presets(), ids=lambda p: p["id"])
def test_design_glb_packs_local_finishes_and_vertex_channels(row):
    from models.electric_visual import Shape
    payload = Shape(row["design"]).glb()
    length, = struct.unpack_from("<I", payload, 12)
    doc = json.loads(payload[20:20+length])
    assert len(payload) == struct.unpack_from("<I", payload, 8)[0]
    assert all("uri" not in img and doc["bufferViews"][img["bufferView"]]["byteLength"] > 0
               for img in doc["images"])
    sources = {}
    colors = False
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            attrs = p["attributes"]
            count = doc["accessors"][attrs["POSITION"]]["count"]
            assert count and doc["accessors"][p["indices"]]["count"] > 0
            assert all(doc["accessors"][idx]["count"] == count for idx in attrs.values())
            colors |= "COLOR_0" in attrs
            mat = doc["materials"][p["material"]]
            if "extras" in mat:
                sources[mat["extras"]["sourceMaterial"]] = mat
            for group in (mat, mat["pbrMetallicRoughness"], mat.get("extensions", {}).get("KHR_materials_clearcoat", {})):
                for key, ref in group.items():
                    if key.endswith("Texture"):
                        assert "TEXCOORD_0" in attrs
                        assert doc["textures"][ref["index"]]["source"] < len(doc["images"])
    assert sources
    if row["id"] == "kp2a":
        blade = sources["KP2A_satin_carbon_blade"]
        assert colors and "baseColorTexture" in blade["pbrMetallicRoughness"]
        assert "KHR_materials_clearcoat" in blade["extensions"]
        assert {"KP2A_gear_chrome", "KP2A_wheel_alloy", "Premium_leather"} <= sources.keys()
        assert sources["MI_Glass_Windshield_Tinted"]["alphaMode"] == "BLEND"


@pytest.mark.parametrize("body", ["kp2a", "kp2a_skid", "cruise", "urban", "tilt"])
def test_modular_cabin_keeps_ground_contact_and_design_inertia(body):
    from models.electric_visual import Shape
    stock = next(p["design"] for p in presets() if p["id"] == "kp2a")
    bare = dict(stock, airframe="hexarotor-x")
    bare.pop("shell")
    model = Shape(design(dict(bare, body_style=body)))
    assert model.g == geometry(design(bare))
    gear = [v for i, _, v, *_ in model.parts if model.nodes[i]["name"] == "Gear"]
    assert min(v[:,1].min() for v in gear) == pytest.approx(-model.g["clearance_m"], abs=.002)
    assert any(model.nodes[i]["name"] == "Interior" for i, *_ in model.parts)
    assert len([1 for _, paint, *_ in model.parts if paint == "stencil"]) == 2


@pytest.mark.parametrize("asset,blades", [
    ("nori","kp2a"), ("kp2a","kp2c"), ("kp2c","tilt"), ("terra","urban"), ("porter","urban"),
])
def test_blade_swap_preserves_hub_axis_and_diameter(asset, blades):
    from models.electric_visual import Shape
    source = next(row["design"] for row in presets() if row["id"] == asset)
    model = Shape(design(dict(source, blade_set=blades)))
    assert model.g == geometry(source)
    for i, motor in enumerate(model.g["motors"]):
        fan = next(j for j,node in enumerate(model.nodes) if node["name"] == f"Rotor_{i}")
        offset = model.nodes[fan].get("translation", [0.,0.,0.])
        assert offset[0] == pytest.approx(motor.get("shaft_x_m", 0.))
        parts = [(paint,v) for j,paint,v,*_ in model.parts if j == fan]
        blade = np.vstack([v for paint,v in parts if model.finishes[paint][0] == blades])
        assert 2*np.hypot(blade[:,0],blade[:,2]).max() == pytest.approx(source["diameter_m"])
        assert abs(blade[:,1].mean()+offset[1]-motor["disk_up_m"]) < .04*source["diameter_m"]
        if asset in ("kp2c", "porter", "nori"):
            assert any(paint == "stock_Prop_hub" for paint, _ in parts)


def test_cabin_and_blade_selection_survive_save_and_reopen(dashboard):
    user = client(dashboard)
    options = user.get(LAB+"catalog").json()["visual_parts"]
    assert "kp2a_skid" in options["body_style"] and "urban" in options["blade_set"]
    d = design(dict(ALTO, body_style="kp2a_skid", blade_set="urban"))
    saved = user.post(LAB+"save", json={"design": d}).json()
    assert user.get(LAB+"designs").json()[0]["design"] == d
    data = user.get(saved["model_url"]).content
    meta = json.loads(data[20:20+struct.unpack_from("<I", data, 12)[0]])
    labels = {m.get("extras", {}).get("sourceMaterial") for m in meta["materials"]}
    assert "NASA_Livery_Blade" in labels and "KP2A_SKID_rubber" in labels
    assert "KP2A_satin_carbon_blade" not in labels
    assert user.get(saved["preview_url"]).content.startswith(b"\x89PNG")


def _vertical_skin(vertices, triangles, x, z):
    """Intersect a vertical ray with the rendered triangles, in GLB metres."""
    a,b,c = vertices[triangles].transpose(1,0,2)
    v,w = b-a,c-a
    det = v[:,0]*w[:,2]-v[:,2]*w[:,0]
    ok = np.abs(det)>1.e-12
    dx,dz = x-a[:,0],z-a[:,2]
    u = (dx*w[:,2]-dz*w[:,0])/np.where(ok,det,1.)
    t = (dz*v[:,0]-dx*v[:,2])/np.where(ok,det,1.)
    hits = ok & (u>=-1.e-8) & (t>=-1.e-8) & (u+t<=1.+1.e-8)
    return (a[:,1]+u*v[:,1]+t*w[:,1])[hits]


@pytest.mark.parametrize("asset", ["kp2a","kp2a_skid","alto","han","mira","terra","orion","kite"])
def test_boom_skin_overlaps_wing_box_without_a_pylon(asset):
    from models.electric_visual import Shape
    source = next(row["design"] for row in presets() if row["id"] == asset)
    if asset.startswith("kp2a"):
        source = dict(source,airframe="vtol-quad-pusher",body_style=asset)
        source.pop("shell")
    designs = [source, dict(source,wing_height=.62,dihedral_deg=7.,sweep_deg=14.,incidence_deg=4.)]
    if asset == "kp2a":
        # Both motors can be forward of the wing box, or aft of it.
        designs.extend([dict(source,wing_pct=24.,dihedral_deg=-4.,sweep_deg=-10.),
                        dict(source,wing_pct=65.,dihedral_deg=12.,sweep_deg=24.,airframe="vtol-front-tiltrotor")])
    for d in designs:
        craft = Shape(design(d))
        wing, spars, sockets = [], [], []
        for node,paint,v,_,f,_ in craft.parts:
            role = craft.nodes[node]["name"]
            if role == "MainWing" and paint == "shell":
                wing.append((v,f))
            if role == "Mounts" and paint == "rim":
                sockets.append(v)
            # Only the long, motor-carrying skin qualifies. A short post
            # filling a gap must not make the contact check pass.
            if role == "Mounts" and paint == "shell" and np.ptp(v[:,0])>.5*craft.g["chord_m"]:
                spars.append((v,f))
        stations = {m["y"] for m in craft.g["motors"] if not m["pusher"]}
        for z in stations:
            chord = craft.g["chord_m"]*(1.28-1.12*abs(z)/d["span_m"])
            quarter = craft.g["wing_x_m"]-abs(z)*np.tan(np.deg2rad(d["sweep_deg"]))
            v,f = min(spars,key=lambda part: abs(np.mean(part[0][:,2])-z))
            # The stock rail tapers slightly, but its axis must be straight.
            lo, hi = v.min(0), v.max(0)
            depth = hi[1]-lo[1]
            for along in (.12,.28,.50,.72,.88):
                section = _vertical_skin(v,f,lo[0]+along*(hi[0]-lo[0]),z)
                assert len(section) >= 2
                assert abs(section.min()+section.max()-lo[1]-hi[1]) < .05*depth
            for m in craft.g["motors"]:
                if m["y"] != z:
                    continue
                # The original tilt axle sits just beyond the end cap, and
                # the fixed motor sits on top. Actual metal must bridge the
                # joint, with the shaft inside the bearing at its real height.
                fittings = [p for p in sockets if p[:,0].min()<m["x"]<p[:,0].max()
                            and p[:,1].min()<m["z"]<p[:,1].max() and abs(p[:,2].mean()-z)<depth]
                assert any(np.all((p>lo)&(p<hi),axis=1).any() for p in fittings), (asset,z,m["x"])
                if m["tilt"]:
                    assert min(abs(lo[0]-m["x"]),abs(hi[0]-m["x"])) < .20*depth
                else:
                    assert lo[0]<m["x"]<hi[0]
                    assert abs(m["z"]-hi[1]) < .03*depth
            for fraction in (.28,.35,.43):
                x = quarter+(.25-fraction)*chord
                skin = np.concatenate([_vertical_skin(p,faces,x,z) for p,faces in wing])
                rail = _vertical_skin(v,f,x,z)
                assert len(skin)>=2 and len(rail)>=2, (asset,z,fraction)
                overlap = min(skin.max(),rail.max())-max(skin.min(),rail.min())
                assert overlap > .2*min(np.ptp(rail),np.ptp(skin)), (asset,z,fraction,overlap)


def test_planned_electric_aircraft_can_fly_the_departure_gusts(dashboard):
    from solutions.aam.aircraft_analysis.route import fly
    browser = client(dashboard)
    model = browser.post(LAB+"save", json={"design": ALTO}).json()
    station = dict(version=1, temperature_c=15, pressure_hpa=1013.25, wind_north_mps=0,
                   wind_east_mps=-3, rain_mm_h=0, snow_water_mm_h=0)
    request = dict(visual_asset_id=model["id"], from_vertiport="VP001", to_vertiport="VP002", passengers=2,
                   flight_weather=station, wind_profile="veer")
    plan = browser.post("/api/simulation/plans/preview", json=request).json()["plan"]
    summary = fly(plan, ALTO, rate_hz=1)["summary"]
    assert summary["engine"] == "electric_6dof"
    assert summary["wind_profile"] == "veer" and summary["flight_weather"] == station
