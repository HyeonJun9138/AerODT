"""VehicleTwin model exchange across the configuration API, runtime and flight log."""

import json
import asyncio
import os
from types import SimpleNamespace
from pathlib import Path
import xml.etree.ElementTree as ET

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.python.vdt_kfds import available
from communication.web import flight_session
from digital_twin.model_library.vdt_configuration import describe_model, materialize, resolve_setup
from digital_twin.model_library.vdt_kp2 import Kp2Definition, Table, definition
from user_application.apps.web_dashboard.domains.uam.kp2_flight import VehicleVdtFlights
from user_application.apps.web_dashboard.domains.uam.vehicle_vdt import vehicle_vdt_router

ROOT = Path(__file__).resolve().parents[3]
KFDS = pytest.param("kfds", marks=pytest.mark.skipif(not available(), reason="optional local KFDS binding"))


class ProcessProbe:
    """Exercise the same small interface as a live flight, without loading an aircraft."""
    def __init__(self, output, fail=False):
        if fail:
            raise ValueError("bad configuration")
        self.output = output
        self.logger = SimpleNamespace(run_id=str(os.getpid()))
        self.profile = {"mass_kg": 17.}
        self.time = 0.
        self.playback_speed = 1
        self.clear_input()

    def clear_input(self):
        self.axis = 0.

    def set_input(self, value):
        self.axis = value["forward"]

    def snapshot(self):
        tick = round(self.time / .04)
        return dict(time_s=self.time, axis=self.axis, pid=os.getpid(), phase="flying",
                    camera_imu=[tick], mission={"index": int(tick >= 3)})

    def instruments(self):
        return {"pid": os.getpid()}

    def action(self, name, value):
        if name != "playback_speed":
            raise ValueError("bad action")
        self.playback_speed = value

    def capture(self, frame):
        self.captured = frame["time_s"]

    def step(self, dt):
        self.time += dt
        return self.snapshot()

    def close(self, error):
        self.output.write_text(json.dumps([os.getpid(), self.time, error, getattr(self, "captured", None)]))


def test_process_owns_a_flight_until_it_closes_and_recovers_after_a_rejected_input(tmp_path):
    from communication.web.flight_process import open_flight_process

    a = open_flight_process(ProcessProbe, tmp_path / "a")
    try:
        b = open_flight_process(ProcessProbe, tmp_path / "b")
        try:
            first = a.snapshot()
            assert len({os.getpid(), first["pid"], b.snapshot()["pid"]}) == 3
            assert a.instruments()["pid"] == int(a.logger.run_id) == first["pid"]
            assert a.profile["mass_kg"] == 17.
            a.action("playback_speed", 8)
            with pytest.raises(ValueError, match="bad action"):
                a.action("bogus", None)
            a.set_input({"forward": .6})
            assert a.step(.04)["axis"] == .6
            a.capture(first)
            a.clear_input()
            assert a.step(.04)["axis"] == 0.
            assert b.snapshot()["time_s"] == 0.
            assert (a.playback_speed, b.playback_speed) == (8, 1)
        finally:
            b.close()
    finally:
        a.close("cancelled")
    a.close()
    assert json.loads((tmp_path / "a").read_text()) == [first["pid"], .08, "cancelled", 0.]
    assert json.loads((tmp_path / "b").read_text())[1:] == [0., None, None]
    with pytest.raises(RuntimeError):
        a.step(.04)
    with pytest.raises(ValueError, match="bad configuration"):
        open_flight_process(ProcessProbe, tmp_path / "invalid", fail=True)


def test_accelerated_process_returns_one_packet_per_batch_and_keeps_recorders_per_step(tmp_path, monkeypatch):
    from communication.web import flight_session
    from communication.web.flight_process import open_flight_process

    flight = open_flight_process(ProcessProbe, tmp_path / "batch")
    received = []
    read_packet = flight.receive

    def count_packets():
        packet = read_packet()
        received.append(packet["time_s"])
        return packet

    class Recorder:
        def __getattr__(self, name):
            return getattr(flight, name)

        def step(self, dt):
            sample = flight.step(dt)
            recorded.append(sample["time_s"])
            return sample

    def advance(owner, previous):
        return asyncio.run(flight_session._accelerated_state(owner, previous, 8, budget_s=1.))

    try:
        initial = flight.snapshot()
        # A previous pose can include data that cannot cross the private pipe.
        initial["instruments"] = lambda: None
        monkeypatch.setattr(flight, "receive", count_packets)
        state = advance(flight, initial)
        assert state["camera_imu"] == [1, 2, 3]
        assert received == [.12]
        state = advance(flight, state)
        assert state["camera_imu"] == list(range(4, 12))
        assert received == pytest.approx([.12, .44])
        recorded = []
        advance(Recorder(), state)
        assert recorded == pytest.approx([n * .04 for n in range(12, 20)])
    finally:
        flight.close()


def test_trim_follows_the_airframe_and_its_installed_clean_moment_table(tmp_path):
    a, c = "kp2a_v04", "kp2c_v21"
    original = definition(a).profile["reference_shift_chords"]
    assert original != 0 and definition(a).estimated_pitch_shift() == original
    assert definition(c).estimated_pitch_shift() == 0
    # Detached archived packages have no receipt. Imported banks can even have the same display name.
    for source, expected in ((a, original), (c, 0)):
        bank = dict(describe_model(source)["aerodb"], name="KP-2A")
        package = materialize(resolve_setup(a, dict(version=1, model=a, aerodb=bank)), tmp_path / source)
        model = Kp2Definition(a, package)
        assert model.estimated_pitch_shift() == expected
        assert model.estimated_pitch_shift(source) == expected


@pytest.mark.parametrize(('cost', 'expected'), [(.0005, 8), (.006, 3), (.03, 1)])
def test_fast_flight_keeps_fixed_steps_and_yields_to_load(monkeypatch, cost, expected):
    wall = [0.]
    calls = []
    class Flight:
        def step(self, seconds):
            calls.append(seconds)
            wall[0] += cost
            return {'time_s': len(calls)*seconds, 'phase': 'flying'}
    monkeypatch.setattr(flight_session, 'steady_seconds', lambda: wall[0])
    state = asyncio.run(flight_session._accelerated_state(Flight(), {'time_s':0, 'phase':'flying'}, 8))
    assert calls == [.04]*expected
    assert state['time_s'] == expected*.04


def test_accelerated_flight_keeps_every_imu_sample_and_stops_on_the_first_stage_change(monkeypatch):
    monkeypatch.setattr(flight_session, 'steady_seconds', lambda: 0.)
    frames = []

    class Flight:
        def step(self, seconds):
            i = len(frames) + 1
            frame = dict(time_s=seconds * i, phase="flying", camera_imu=[i],
                         mission=dict(index=1 if i < 3 else 2))
            frames.append(frame)
            return frame

    initial = dict(time_s=0., phase="flying", mission=dict(index=1), camera_imu=[0])
    state = asyncio.run(flight_session._accelerated_state(Flight(), initial, 8))
    assert state['time_s'] == .12 and state['mission']['index'] == 2
    assert state['camera_imu'] == [1, 2, 3]
    assert [frame["camera_imu"] for frame in frames] == [[1], [2], [3]]


def test_concurrent_browser_flights_have_independent_owners_and_no_coalesced_steps():
    import threading
    from fastapi import WebSocketDisconnect

    async def exercise():
        network = threading.get_ident()
        owners = {0: [], 1: []}
        ready = asyncio.Event()

        class Flight:
            logger = None

            def __init__(self, start):
                self.trace = owners[start["id"]]
                self.trace.append(threading.get_ident())
                self.t = 0.

            def clear_input(self):
                pass

            def snapshot(self):
                return dict(phase="flying", time_s=self.t)

            def step(self, dt):
                self.trace.append(threading.get_ident())
                self.t += dt
                return self.snapshot()

            def close(self, error):
                self.trace.append(threading.get_ident())

        class Socket:
            headers = {}

            def __init__(self, i):
                self.start = dict(type="start", id=i)
                self.frames = []
                self.stop = asyncio.Event()

            async def accept(self):
                pass

            async def receive_json(self):
                if self.start:
                    start, self.start = self.start, None
                    return start
                await self.stop.wait()
                raise WebSocketDisconnect()

            async def send_json(self, packet):
                assert threading.get_ident() == network
                self.frames.append(packet["frame"])
                if all(s.frames for s in sockets):
                    ready.set()
                await ready.wait()
                if packet["frame"] >= 3:
                    self.stop.set()

        sockets = [Socket(0), Socket(1)]
        await asyncio.wait_for(asyncio.gather(*(flight_session.serve_flight(s, Flight) for s in sockets)), 5.)
        assert all(s.frames[:4] == [0, 1, 2, 3] for s in sockets)
        assert all(len(trace) >= 5 and len(set(trace)) == 1 for trace in owners.values())
        assert len({network, owners[0][0], owners[1][0]}) == 3

    asyncio.run(exercise())


def test_playback_changes_only_the_browser_flight_that_requested_it(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    route = '/api/v1/uam/vehicle-twin/vdt/flight'
    start = dict(type='start', model='kp2c_v21', scenario='free',
                 setup=dict(version=1, model='kp2c_v21'))
    with TestClient(app) as client, client.websocket_connect(route) as a, client.websocket_connect(route) as b:
        for ws in (a, b):
            ws.send_json(start)
            assert ws.receive_json()['state']['playback_requested'] == 1
        a.send_json(dict(type='action', action='playback_speed', value=8))
        while (packet := a.receive_json())['state']['playback_requested'] != 8:
            pass
        first = packet['state']['time_s']
        intervals = []
        for _ in range(8):
            t = a.receive_json()['state']['time_s']
            intervals.append(round((t-first)/.04, 8))
            first = t
        assert all(1 <= n <= 8 and n == int(n) for n in intervals)
        assert b.receive_json()['state']['playback_requested'] == 1
        a.send_json(dict(type='action', action='playback_speed', value=True))
        while (packet := a.receive_json())['type'] != 'notice':
            pass
        assert '배속' in packet['message']
        a.send_json(dict(type='action', action='playback_speed', value=1))
        while (packet := a.receive_json())['state']['playback_requested'] != 1:
            pass
        assert a.receive_json()['state']['time_s']-packet['state']['time_s'] == pytest.approx(.04)


def test_transition_choices_are_acknowledged_per_vehicle_twin_session(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    route = '/api/v1/uam/vehicle-twin/vdt/flight'
    start = dict(type='start', model='kp2c_v21', scenario='free')
    with TestClient(app) as client, client.websocket_connect(route) as a, client.websocket_connect(route) as b:
        for ws in (a, b):
            ws.send_json(start)
            ready = ws.receive_json()
            modes = ready['instruments']['transition_modes']
            assert len(modes['forward']) == 7 and modes['forward'][0]['id'] == 'auto'
            assert len(modes['reverse']) == 8 and modes['reverse'][-1]['id'] == 'short_stop'
        a.send_json(dict(type='action', action='transition_mode', value=dict(direction='forward', mode='short_stop')))
        while (packet := a.receive_json())['type'] != 'notice':
            assert packet['state']['vdt']['control']['transition']['forward'] == 'auto'
        assert '틸트 시나리오' in packet['message']
        a.send_json(dict(type='action', action='transition_mode', value=dict(direction='reverse', mode='path')))
        while (transition := a.receive_json()['state']['vdt']['control']['transition'])['reverse'] != 'path':
            pass
        assert transition['active'] is None
        assert b.receive_json()['state']['vdt']['control']['transition']['reverse'] == 'auto'


@pytest.mark.parametrize("engine", ["python", KFDS])
def test_vehicle_twin_applies_selected_data_to_the_fdm_and_controller_and_isolates_runs(tmp_path, engine):
    a, c = "kp2a_v04", "kp2c_v21"
    bank = describe_model(a)["aerodb"]["coefficients"]["CL"]
    row, col = bank["rows"].index(0), bank["columns"].index(0)
    recipe = dict(version=1, model=c, aero=a, values={"mass":12, "soc":.83, "capacity":9, "inverter_current":65},
                  edits={"CL":{f"{row},{col}":.234}, "Cmq":{"0,0":-3.25}, "V_oc":{"0,0":2.95}})
    flights = VehicleVdtFlights(ROOT, tmp_path)
    request = dict(model=c, scenario="free", powertrain=engine)
    custom = flights.open(dict(request, setup=recipe))
    try:
        other = flights.open(request)
        try:
            runtime = custom.runtime
            assert runtime.model.tables["CL"](0, 0) == pytest.approx(.234)
            assert runtime.model.tables["CL"].grid == bank["rows"]
            assert runtime.fdm["aero/coefficient/Cmq"] == pytest.approx(-3.25)
            assert runtime.fdm["inertia/weight-lbs"] * .45359237 == pytest.approx(12, rel=2e-5)
            assert runtime.model.mass == 12 and other.runtime.model.mass == definition(c).mass
            assert runtime.model.battery.findtext("cell/capacity") == "9"
            assert all(d.imax == 65 for d in runtime.drives)
            xml = custom.logger.run_dir / "model_package" / "aircraft" / c / (c + ".xml")
            assert [float(n.text) for n in ET.parse(xml).findall("propulsion/engine/esc/CurrentMax")] == [65]*4
            assert other.runtime.model.tables["CL"].grid != bank["rows"]
            assert custom.snapshot()["vdt"]["battery"]["soc_pct"] == pytest.approx(83, abs=.01)
            assert other.snapshot()["vdt"]["battery"]["soc_pct"] == pytest.approx(100, abs=.01)
            receipt = custom.instruments()["setup"]
            assert receipt["aero_source"] == a and receipt["cell_edits"] == 3 and receipt["field_edits"] == 4
            assert json.loads((custom.logger.run_dir / "model_setup.json").read_text(encoding="utf-8")) == recipe
            assert not (other.logger.run_dir / "model_package").exists()
        finally:
            other.close()
    finally:
        custom.close()


def test_vehicle_twin_imports_numeric_grids_and_rejects_mismatched_or_invalid_data(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT,tmp_path))
    api = "/api/v1/uam/vehicle-twin/vdt"
    model = "kp2c_v21"
    with TestClient(app) as client:
        entry = client.get(api + "/config").json()
        assert [m["span_m"] for m in entry["models"]] == [10, 2]
        assert client.get(api+"/models/wrong").status_code == 404
        description = client.get(api+"/models/"+model).json()
        bank = description["aerodb"]
        bank["name"] = "계수 시험"
        bank["coefficients"]["CL"] = dict(rows=[-10,0,15],columns=[-5,5],values=[[.1,.2],[.3,.4],[.5,.6]])
        setup = dict(version=1,model=model,aerodb=bank)
        receipt = client.post(api+"/preview",json=setup).json()
        assert receipt["imported"] and receipt["aero_name"] == "계수 시험"
        assert not list(tmp_path.glob("logs/runs/*"))
        with client.websocket_connect(api+"/flight") as ws:
            ws.send_json(dict(type="start",model=model,scenario="free",setup=setup))
            ready = ws.receive_json()
            assert ready["instruments"]["setup"] == receipt
            edited_path = tmp_path/"logs/runs"/ready["run_id"]/"model_package"/"aircraft"/model/(model+".xml")
            table = Table(ET.parse(edited_path).find(".//function[@name='aero/coefficient/CL']/table"))
            assert table(0,0) == pytest.approx(.35)
        for patch in ({"aero":"../model"}, {"model":[]}, {"values":{"mass":-1}}, {"edits":{"CL":{"3,0":1}}},
                      {"edits":{"C_THRUST":{"0,0":0}}}, {"version":True}):
            assert client.post(api+"/preview",json=dict(setup, **patch)).status_code == 422
        bank["coefficients"]["CL"]["rows"] = [0,-10,15]
        assert client.post(api+"/preview",json=setup).status_code == 422
        with client.websocket_connect(api+"/flight") as ws:
            ws.send_json(dict(type="start",model="kp2a_v04",scenario="free",setup=setup))
            assert ws.receive_json()["type"] == "error"

def test_flight_tools_share_the_dashboard_workspace(tmp_path, monkeypatch):
    from user_application.apps.web_dashboard.application import create_app
    from user_application.apps.web_dashboard.domains import drone
    from user_application.apps.web_dashboard.domains.uam import vehicle_vdt

    used = {}

    def capture(name, router):
        def build(root, workspace, **options):
            used[name] = workspace
            return router(root, workspace, **options)
        return build

    monkeypatch.setattr(drone, "drone_router", capture("drone", drone.drone_router))
    monkeypatch.setattr(vehicle_vdt, "vehicle_vdt_router", capture("vdt", vehicle_vdt.vehicle_vdt_router))
    create_app({"workspace_directory": str(tmp_path), "cache_directory": str(tmp_path / "cache")}, sources=[])
    assert used == {"drone": tmp_path, "vdt": tmp_path}
