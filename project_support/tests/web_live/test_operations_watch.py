"""The shared monitor accepts no scenario commands and publishes only a whole day."""

import asyncio
import csv
import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.operations_watch_routes import create_operations_watch_router, watch_weather
from communication.web.simulation_workspace import _simulation_path
from digital_twin.model_library.uam_energy import energy_profile
from project_support.tools.build_aam_watch import DAY, publish
from project_support.tools.record_aam_region import recording_policy, recording_ports, write_dispatch


def test_watch_separates_connected_mixed_pads_without_rewriting_facilities_or_routes():
    pads = [dict(id=f"F{i}", role="both") for i in range(1, 5)]
    hub = dict(id="H", layout=dict(fatos=pads))
    schedule = dict(flights=[
        dict(origin="H", destination="B", departure_fato="F2", route_path=["fato:H:F2", "X", "B"]),
        dict(origin="H", destination="C", departure_fato="F3", route_path=["fato:H:F3", "X", "C"]),
        dict(origin="A", destination="H", arrival_fato="F4", route_path=["A", "Y", "fato:H:F4"]),
    ])
    links = [{"from": f"fato:H:{p['id']}", "to": "X"} for p in pads]
    links.extend({"from": "Y", "to": f"fato:H:{p['id']}"} for p in pads)
    assigned = recording_ports([hub], dict(links=links), schedule)[0]["layout"]["fatos"]
    assert [p['role'] for p in assigned] == ["landing", "takeoff", "takeoff", "landing"]
    assert all(p['role'] == 'both' for p in pads)
    assert recording_ports([hub], dict(links=links[:-1]), schedule) == [hub]
    assert schedule["flights"][-1]["route_path"] == ["A", "Y", "fato:H:F4"]


def test_seoul_watch_holds_the_second_arrival_on_stand_even_for_a_different_pad():
    from project_support.tests.web_live.test_entry_meter_per_fato import engine, two_pads

    original = dict(psu=dict(entry_per_fato=True, entry_spacing_s=150., arrival_sequence_policy="balanced"))
    e = engine(policy=recording_policy(original, "seoul"))
    try:
        a, b, f, g, first, second = two_pads(e)
        assert e.policy["psu"]["arrival_sequence_policy"] == "reserve"
        assert e.policy["psu"]["terminal_separation"]
        assert e._meter_arrival_entry(a, f, first, e.time_s)
        assert not e._meter_arrival_entry(b, g, second, e.time_s)
        # Taxi times differ by stand. It is the predicted landing gap that matters.
        slots = e._entry_forecasts
        touchdown = {k: v["entry_s"] + v["landing_offset_s"] for k, v in slots.items()}
        assert touchdown["G"] - touchdown["F"] >= 240
        assert slots["G"]["departure_s"] > e.time_s
        assert b.phase == "parked"
    finally:
        e.close()
    assert original["psu"]["entry_per_fato"] and original["psu"]["entry_spacing_s"] == 150.
    assert recording_policy(original, "ulsan") == recording_policy(original, "seoul", recover=True) == original
    assert recording_policy(dict(psu=dict(entry_spacing_s=450.)), "seoul")["psu"]["entry_spacing_s"] == 450.


def test_watch_plans_the_shared_gate_release_and_arrival_spacing_before_dispatch():
    from project_support.tools.record_aam_region import recording_planner

    policy = recording_policy({}, "seoul")
    planner = recording_planner(None, policy, None)
    plan = planner.plan(dict(route_study="example", traffic=dict(
        demand_mode="flights", daily_flights=180, seats=6, seed=7, start_minutes=390, end_minutes=920)))
    arrivals = {}
    for leg in plan["schedule"]["flights"]:
        arrivals.setdefault(leg["destination"], []).append(leg)
    assert any(len(legs) > 1 for legs in arrivals.values())
    for legs in arrivals.values():
        for field in ("off_block_s", "touchdown_s"):
            times = sorted(leg[field] for leg in legs)
            assert all(b - a >= policy["psu"]["entry_spacing_s"] for a, b in zip(times, times[1:]))


def recorded_fleet(source, region, ids, rows):
    """Synthetic publisher fixture. Engine tests collect telemetry from native pilots."""
    path = source / "summary.json"
    summary = json.loads(path.read_text())
    schedule = summary["schedule"]
    schedule["flights"] = len(ids)
    engine = "native-fastphysics-simpleflight"
    summary["result"] = dict(flight_engine=engine, flights_completed=len(ids), parked=schedule["aircraft"],
                             airborne=0, active=0, holding=0, cancelled=0, pilot_failures=0)
    path.write_text(json.dumps(summary))
    start = schedule["window"]["start_s"]
    (source / "coverage.json").write_text(json.dumps(dict(region=region, start=start, end=start+DAY,
        rows=rows, flight_engine=engine, native_flights=len(ids))))
    (source / "native_flights.json").write_text(json.dumps(ids))
    legs = []
    with (source / "flights.csv").open() as file:
        for row in csv.DictReader(file):
            seats = int(row['seats'])
            h, m, s = map(int, row['planned_off_block'].split(':'))
            t = h*3600 + m*60 + s
            legs.append(dict(flight_id=row['flight_plan_id'], aircraft_id=row['aircraft_id'], seats=seats,
                             origin=row['origin'], destination=row['destination'], off_block_s=t+(t < start)*DAY,
                             asset_id=next((c['asset_id'] for c in schedule['by_seat_class'] if c['seats'] == seats), 'kp2a'),
                             required_departure_soc_pct=89.5))
    write_dispatch(source, dict(schedule_id=schedule['schedule_id'], flights=legs))
    events = source / "events.jsonl"
    retained = [json.loads(line) for line in events.read_text().splitlines() if '"energy"' not in line]
    arrivals = {e["flight_id"]: e["time_s"] for e in retained if e["kind"] == "in_block"}
    for leg in legs:
        identifier = leg['flight_id']
        for kind, pct, at in (("battery_flight_start", 90, leg["off_block_s"]),
                              ("battery_flight_end", 68, arrivals.get(identifier))):
            if at is not None:
                retained.append(dict(flight_id=identifier, kind=kind, phase="parked", time_s=at,
                    energy=dict(model_id=energy_profile(leg['seats'])['model_id'], soc_pct=pct, charge_state="disconnected",
                                flight_deficit_kwh=0)))
    events.write_text("\n".join(map(json.dumps, retained)))


def test_watch_recorder_keeps_observations_and_unassigned_ground_state():
    from io import StringIO
    from project_support.tools.record_aam_region import replay_pose
    from user_application.uam_mission.scenario_session import ScenarioRecorder

    craft = SimpleNamespace(airborne=True, telemetry=dict(rotor_radps=0., tilt_deg=42.1234, pitch_deg=1.,
                                                        roll_deg=-7., throttle=.5))
    pose = replay_pose(None, craft)
    assert pose == dict(rotor_radps=0., tilt_deg=42.123, pitch_deg=1., roll_deg=-7.)
    recorder = object.__new__(ScenarioRecorder)
    recorder._tracks = StringIO()
    recorder._proximity = SimpleNamespace(observe=lambda *args: None)
    recorder._write_track(15, [dict(aircraft_id="A1", flight_id="F1", phase="climb", latitude_deg=37,
                                    longitude_deg=127, altitude_m=290, heading_deg=120, speed_mps=10,
                                    holding=False, replay_pose=pose)])
    assert json.loads(recorder._tracks.getvalue())["replay_pose"] == pose
    craft.airborne, craft.ground = False, {}
    assert replay_pose(None, craft) == {"skid_carrier": None}
    craft.latitude, craft.longitude, craft.heading = 37., 127., 90.
    unit = SimpleNamespace(sample=lambda xy, hdg, d: dict(north_m=xy[0], east_m=xy[1], heading_deg=hdg, travel_m=d))
    craft.ground.update(carrier=unit, vertiport="A", distance_m=23.)
    engine = SimpleNamespace(_ground_xy=lambda port, ll: (1., 2.))
    assert replay_pose(engine, craft)["skid_carrier"] == dict(north_m=1., east_m=2., heading_deg=90., travel_m=23.)


def test_publish_and_read_day(tmp_path):
    output = tmp_path / "public"
    app = FastAPI()
    app.include_router(create_operations_watch_router(output, lambda: asyncio.sleep(0, result=None)))
    client = TestClient(app)
    base = "/api/v1/aam-watch"
    assert not _simulation_path(base + "/clock")
    assert client.get(base + "/clock").status_code == 503
    assert client.get(base + "/weather").status_code == 503
    start = 23400
    schedule = dict(window={"start_s": start}, schedule_id="demo", aircraft=1, by_seat_class=[])
    (tmp_path / "summary.json").write_text(json.dumps({"schedule": schedule}))
    (tmp_path / "flights.csv").write_text(
        "flight_plan_id,aircraft_id,seats,origin,destination,planned_off_block,actual_off_block,actual_touchdown,touchdown_delay_s\n"
        "F1,A1,4,A,B,23:58:00,23:58:10,00:01:00,90\n")
    facilities = tmp_path / "ports.json"
    facilities.write_text(json.dumps(dict(vertiports=[dict(id=p, name=p, latitude=37, longitude=127) for p in "AB"])))
    path = tmp_path / "tracks.jsonl"
    row = dict(flight_id="F1", phase="cruise", lat=37, lon=127, alt=300, hdg=90, spd=40, battery_pct=88.2)
    points = [dict(t=start+t, **row) for t in (0, 299, 300, 301)]
    points[2]["replay_pose"] = dict(pitch_deg=1., roll_deg=-4., tilt_deg=90., rotor_radps=139., unrelated="private")
    points.append(dict(row, phase="gate_in", t=DAY+89, replay_pose={"skid_carrier": None}))
    path.write_text("\n".join(map(json.dumps, points)))
    (tmp_path / "events.jsonl").write_text(json.dumps(dict(kind="in_block", flight_id="F1", time_s=DAY+90, stand="G1")))
    recorded_fleet(tmp_path, "seoul", ["F1"], len(points))
    revision = publish(tmp_path, facilities, output)
    clock = client.get(base + "/clock")
    assert clock.json()["revision"] == revision and clock.headers["cache-control"] == "no-store"
    url = base + "/" + revision
    day = client.get(url + "/day").json()
    assert len(day["airborne"]) == 1440 and day["airborne"][5] == 1
    assert day["flights"][0]["arrival"] == DAY + 60
    first, second = client.get(url + "/0"), client.get(url + "/1")
    assert first.json()["0"][-3:] == second.json()["0"]
    assert first.json()["0"][2][8] == dict(pitch_deg=1., roll_deg=-4., tilt_deg=90., rotor_radps=139.)
    assert client.get(url + "/210").json()["0"][-1][8] == {"skid_carrier": None}
    assert first.headers["content-encoding"] == "gzip" and "immutable" in first.headers["cache-control"]
    assert client.get(url + "/288").status_code == client.get(url + "/tracks").status_code == 404
    assert client.post(base + "/clock").status_code == 405
    assert day["flights"][0]["asset"] == "kp2a"
    assert day["flights"][0]["stand_energy"] == [[DAY+90, 68, "disconnected"]]
    # A valid landing and a complete native roster cannot waive a depleted
    # battery, missing measurement or invalid departure on even a single leg.
    ledger = tmp_path / "flights.csv"
    header, row_data = ledger.read_text().splitlines()
    for values in ("0,0", "68,0.002", "nan,0", ",0"):
        ledger.write_text(f"{header},battery_min_pct,energy_deficit_kwh\n{row_data},{values}\n")
        with pytest.raises(ValueError, match="battery.*F1"):
            publish(tmp_path, facilities, output)
        assert client.get(base + "/clock").json()["revision"] == revision
    ledger.write_text(f"{header}\n{row_data}\n")
    for invalid in (0, 0.4, -1, 101, None, float('nan'), True):
        path.write_text("\n".join(map(json.dumps, [*points[:2], dict(points[2], battery_pct=invalid), *points[3:]])))
        with pytest.raises(ValueError, match="battery.*F1"):
            publish(tmp_path, facilities, output)
        assert client.get(base + "/clock").json()["revision"] == revision
    path.write_text("\n".join(map(json.dumps, points)))
    events = tmp_path / "events.jsonl"
    original = list(map(json.loads, events.read_text().splitlines()))
    for patch in (dict(soc_pct=89.4), dict(model_id="stale"), dict(flight_deficit_kwh=.02)):
        changed = [dict(e, energy={**e['energy'], **patch}) if e["kind"] == "battery_flight_start" else e
                   for e in original]
        events.write_text("\n".join(map(json.dumps, changed)))
        with pytest.raises(ValueError, match="battery.*F1"):
            publish(tmp_path, facilities, output)
        assert client.get(base + "/clock").json()["revision"] == revision
    events.write_text("\n".join(map(json.dumps, original[:-1])))
    with pytest.raises(ValueError, match="battery.*F1"):
        publish(tmp_path, facilities, output)
    events.write_text("\n".join(json.dumps(dict(e, phase="gate_in")) for e in original))
    with pytest.raises(ValueError, match="battery.*F1"):
        publish(tmp_path, facilities, output)
    events.write_text("\n".join(map(json.dumps, original)))
    path.write_text("\n".join(json.dumps(dict(p, phase="gate_in")) for p in points))
    with pytest.raises(ValueError, match="Missing airborne battery"):
        publish(tmp_path, facilities, output)
    assert client.get(base + "/clock").json()["revision"] == revision
    path.write_text(json.dumps(dict(t=start, **row)))
    with pytest.raises(ValueError, match="Incomplete regional record"):
        publish(tmp_path, facilities, output)
    assert client.get(base + "/clock").json()["revision"] == revision
    (tmp_path / "dispatch.json").unlink()
    with pytest.raises(ValueError, match="Missing battery dispatch"):
        publish(tmp_path, facilities, output)
    assert client.get(base + "/clock").json()["revision"] == revision


def test_end_of_service_requires_in_block_and_keeps_late_ground_moves(tmp_path):
    output = tmp_path / "public"
    start = 23400
    schedule = dict(window={"start_s": start, "end_s": 79000}, schedule_id="late",
                    aircraft=2, by_seat_class=[])
    (tmp_path / "summary.json").write_text(json.dumps(dict(schedule=schedule, result=dict(active=2))))
    (tmp_path / "flights.csv").write_text(
        "flight_plan_id,aircraft_id,seats,origin,destination,planned_off_block,actual_off_block,actual_touchdown,touchdown_delay_s\n"
        "F1,A1,4,A,B,21:59:00,21:59:01,00:01:00,90\n"
        "F2,A2,4,A,B,21:58:00,21:58:10,,\n"
        "F3,A1,4,B,A,00:30:00,00:30:00,00:40:00,0\n"
        "F4,A2,4,B,A,01:00:00,,,\n")
    facilities = tmp_path / "ports.json"
    facilities.write_text(json.dumps(dict(vertiports=[dict(id=p, name=p, latitude=37, longitude=127) for p in "AB"])))
    events = [dict(kind="carrier_dispatch", time_s=79130, flight_id="F1", equipment="A-K01", vertiport="A"),
              dict(kind="carrier_parked", time_s=79214, flight_id="F1", equipment="A-K01"),
              dict(kind="in_block", time_s=DAY+120, flight_id="F1", stand="G2"),
              dict(kind="stand_cleared", time_s=DAY+1810, flight_id="F3", stand="G2")]
    (tmp_path / "events.jsonl").write_text("\n".join(map(json.dumps, events)))
    records = [(79141, "F1", "gate_out", 30), (DAY+60, "F1", "landing", 52),
               (DAY+119, "F1", "gate_in", 51), (DAY+2410, "F3", "gate_in", 30),
               (DAY+7200, "F2", "hold", 92)]
    (tmp_path / "tracks.jsonl").write_text("\n".join(json.dumps(dict(
        t=t, flight_id=f, phase=phase, lat=37, lon=127, alt=alt, hdg=90, spd=0, battery_pct=68))
        for t, f, phase, alt in records))
    recorded_fleet(tmp_path, "seoul", ["F1", "F2", "F3", "F4"], len(records))
    with pytest.raises(ValueError, match="incomplete"):
        publish(tmp_path, facilities, output)
    assert not (output / "current").exists()
    # Complete the original four flights, including the one still waiting.
    plan = tmp_path / "flights.csv"
    plan.write_text(plan.read_text().replace("21:58:10,,", "21:58:10,00:02:00,0")
                    .replace("01:00:00,,,", "01:00:00,01:00:00,02:01:00,0"))
    events.extend([dict(kind="in_block", time_s=DAY+180, flight_id="F2", stand="G3"),
                   dict(kind="in_block", time_s=DAY+2411, flight_id="F3", stand="G1"),
                   dict(kind="in_block", time_s=DAY+7300, flight_id="F4", stand="G1")])
    (tmp_path / "events.jsonl").write_text("\n".join(map(json.dumps, events)))
    with pytest.raises(ValueError, match="Multiple aircraft"):
        publish(tmp_path, facilities, output)
    events[-1]["stand"] = "G2"
    (tmp_path / "events.jsonl").write_text("\n".join(map(json.dumps, events)))
    records[-1] = (DAY+7299, "F4", "gate_in", 30)
    records.insert(3, (DAY+179, "F2", "gate_in", 51))
    records.extend([(DAY+120, "F2", "landing", 52), (DAY+2150, "F3", "cruise", 300),
                    (DAY+6600, "F4", "cruise", 300)])
    records.sort()
    recorded_fleet(tmp_path, "seoul", ["F1", "F2", "F3", "F4"], len(records))
    (tmp_path / "tracks.jsonl").write_text("\n".join(json.dumps(dict(
        t=t, flight_id=f, phase=phase, lat=37, lon=127, alt=alt, hdg=90, spd=0, battery_pct=68))
        for t, f, phase, alt in records))
    (tmp_path / "native_flights.json").write_text(json.dumps(["F1", "F2", "F3"]))
    with pytest.raises(ValueError, match="Missing native telemetry"):
        publish(tmp_path, facilities, output)
    recorded_fleet(tmp_path, "seoul", ["F1", "F2", "F3", "F4"], len(records))
    metadata = tmp_path / "summary.json"
    data = json.loads(metadata.read_text())
    data["result"]["flight_engine"] = "kinematic-rehearsal"
    metadata.write_text(json.dumps(data))
    with pytest.raises(ValueError, match="FastPhysics"):
        publish(tmp_path, facilities, output)
    assert not (output / "current").exists()
    recorded_fleet(tmp_path, "seoul", ["F1", "F2", "F3", "F4"], len(records))
    revision = publish(tmp_path, facilities, output)
    import gzip
    def read(key):
        return json.loads(gzip.decompress((output / revision / f"{key}.json.gz").read_bytes()))
    day = read("day")
    assert day["last_in_block"] == DAY + 7300
    assert day["ports"]["A"]["deck_m"] == 30 and day["ports"]["B"]["deck_m"] == 51
    assert [f["id"] for f in day["flights"]] == ["F1", "F2", "F3", "F4"]
    assert day["flights"][0]["released_at"] == DAY + 1810
    assert day["flights"][0]["transfers"]["gate_out"] == dict(equipment="A-K01", start=79130, end=79214)
    assert day["flights"][0]["stand_pose"] == [127, 37, 90]
    assert read((DAY + 60 - start)//300)["0"][-1][-1] == 7
    assert read((DAY + 7800 - start)//300) == {}
    assert not any(day["airborne"][(DAY+7300-start)//60:])


def test_shared_seoul_report():
    requests = []

    async def fetch():
        requests.append(1)
        return [1]

    async def run():
        read = watch_weather(SimpleNamespace(fetch=fetch), lambda raw, now: {"points": raw})
        assert await asyncio.gather(read(), read()) == [{"points": [1]}] * 2
        assert len(requests) == 1

    asyncio.run(run())


def test_weather_changes_at_quarter_hour_even_when_first_read_just_before_rollover(monkeypatch):
    clock = SimpleNamespace(now=899, monotonic=lambda: 42)
    clock.time = lambda: clock.now
    monkeypatch.setattr("communication.web.domains.uam.operations_watch_routes.time", clock)
    requests = []

    async def fetch():
        requests.append(clock.now)
        if clock.now == 1800:
            raise OSError("temporary outage")
        return [clock.now]

    async def run():
        read = watch_weather(SimpleNamespace(fetch=fetch), lambda raw, now: {"points": raw})
        assert (await read())["points"] == [899]
        clock.now = 900
        assert await asyncio.gather(read(), read()) == [{"points": [900]}] * 2
        clock.now = 1800
        assert (await read()) == {"points": [900], "refresh_failed": True}
        clock.now = 1801
        assert (await read())["refresh_failed"]
        clock.monotonic = lambda: 103
        assert await read() == {"points": [1801]}
        assert requests == [899, 900, 1800, 1801]

    asyncio.run(run())


def test_two_networks_share_the_clock_but_not_aircraft_routes_weather_or_overnight_gaps(tmp_path):
    output = tmp_path / "public"
    app = FastAPI()
    app.include_router(create_operations_watch_router(
        output, lambda: asyncio.sleep(0, result={"city": "seoul"}),
        ulsan_weather=lambda: asyncio.sleep(0, result={"city": "ulsan"})))
    client = TestClient(app)
    base = "/api/v1/aam-watch"
    assert client.get(base + "/weather").json()["city"] == "seoul"
    assert client.get(base + "/weather?region=ulsan").json()["city"] == "ulsan"
    assert client.get(base + "/weather?region=other").status_code == 422
    facilities = tmp_path / "ports.json"
    facilities.write_text(json.dumps(dict(vertiports=[
        dict(id=p, name=p, latitude=lat, longitude=lon)
        for ports, lat, lon in (("AB", 37, 127), ("CD", 35, 129)) for p in ports])))
    start = 23400
    for region, ports, lat, lon, asset in (("seoul", "AB", 37, 127, "kp2a"), ("ulsan", "CD", 35, 129, "other")):
        source = tmp_path / region
        source.mkdir()
        schedule = dict(window={"start_s": start}, schedule_id=region, aircraft=1,
                        by_seat_class=[dict(seats=4, asset_id=asset)])
        (source / "summary.json").write_text(json.dumps({"schedule": schedule}))
        (source / "flights.csv").write_text(
            "flight_plan_id,aircraft_id,seats,origin,destination,planned_off_block,actual_off_block,actual_touchdown,touchdown_delay_s\n"
            f"F1,A1,4,{ports[0]},{ports[1]},06:30:00,06:30:10,06:36:00,30\n")
        row = dict(flight_id="F1", phase="cruise", lat=lat, lon=lon, alt=300, hdg=90, spd=40, battery_pct=88.2)
        times = (0, 300) if region == "seoul" else (298, 300)
        points = [dict(t=start+t, **row) for t in times]
        points.append(dict(row, phase="gate_in", t=start+419))
        (source / "tracks.jsonl").write_text("\n".join(map(json.dumps, points)))
        (source / "events.jsonl").write_text(json.dumps(dict(kind="in_block", flight_id="F1", time_s=start+420, stand="G1")))
        recorded_fleet(source, region, ["F1"], len(points))
    coverage = source / "coverage.json"
    revision = publish(tmp_path / "seoul", facilities, output, ulsan=source)
    url = base + "/" + revision
    day = client.get(url + "/day").json()
    assert day["aircraft"] == 2
    assert day["regions"]["ulsan"]["ports"] == ["C", "D"]
    assert [f["id"] for f in day["flights"]] == ["F1", "USN-F1"]
    assert [f["aircraft"] for f in day["flights"]] == ["A1", "USN-A1"]
    assert [f["asset"] for f in day["flights"]] == ["kp2a", "other"]
    assert day["airborne"][5] == 2 and day["regions"]["ulsan"]["airborne"][5] == 1
    assert day["airborne"] == [a + b for a, b in zip(*(r["airborne"] for r in day["regions"].values()))]
    assert client.get(url + "/1").json()["1"][0][1] == 1290000000
    assert "1" not in client.get(url + "/287").json()
    coverage.write_text(json.dumps(dict(json.loads(coverage.read_text()), rows=4)))
    with pytest.raises(ValueError, match="Incomplete regional record"):
        publish(tmp_path / "seoul", facilities, output, ulsan=source)
    assert client.get(base + "/clock").json()["revision"] == revision

    # A real carry-over flight is still part of this recording. The
    # shorter region is closed, and must never replay its opening flights.
    late = start + DAY + 410
    points[-1]["t"] = late - 1
    (source / "tracks.jsonl").write_text("\n".join(map(json.dumps, points)))
    (source / "events.jsonl").write_text(json.dumps(dict(kind="in_block", flight_id="F1",
                                                        time_s=late, stand="G1")))
    recorded_fleet(source, "ulsan", ["F1"], len(points))
    coverage.write_text(json.dumps(dict(json.loads(coverage.read_text()), rows=3, end=late)))
    extended = publish(tmp_path / "seoul", facilities, output, ulsan=source)
    url = base + "/" + extended
    after = client.get(url + "/day").json()
    assert after["last_in_block"] == late
    assert after["playback_seconds"] == DAY + 600
    assert len(after["airborne"]) == len(after["regions"]["seoul"]["airborne"]) == 1450
    assert after["flights"][1]["in_block"] == late
    assert set(client.get(url + "/289").json()) == {"1"}
    coverage.write_text(json.dumps(dict(json.loads(coverage.read_text()), end=late-5)))
    with pytest.raises(ValueError):
        publish(tmp_path / "seoul", facilities, output, ulsan=source)
    assert client.get(base + "/clock").json()["revision"] == extended
    # A mixed fleet can assign no rotations to a particular reserve aircraft.
    # It must still occupy a separate stand at the end of this very recording.
    coverage.write_text(json.dumps(dict(json.loads(coverage.read_text()), end=late)))
    summary = json.loads((source / "summary.json").read_text())
    summary["schedule"].update(aircraft=2, by_aircraft_model=[dict(aircraft=2, used_aircraft=1)])
    summary["result"]["parked"] = 2
    (source / "summary.json").write_text(json.dumps(summary))
    with pytest.raises(ValueError, match="standby"):
        publish(tmp_path / "seoul", facilities, output, ulsan=source)
    final = dict(summary=dict(time_s=late), aircraft=[
        dict(aircraft="A1", phase="parked", port="D", stand="G1", done=1),
        dict(aircraft="A2", phase="parked", port="D", stand="G1", done=0)])
    status = source / "status.json"
    status.write_text(json.dumps(final))
    with pytest.raises(ValueError, match="standby"):
        publish(tmp_path / "seoul", facilities, output, ulsan=source)
    final["aircraft"][1]["stand"] = "G2"
    status.write_text(json.dumps(final))
    revision = publish(tmp_path / "seoul", facilities, output, ulsan=source)
    day = client.get(base + "/" + revision + "/day").json()
    assert day["regions"]["ulsan"]["standby_aircraft"] == 1
    assert day["regions"]["ulsan"]["aircraft"] == 1
    assert day["aircraft"] == 2 and len(day["flights"]) == 2

