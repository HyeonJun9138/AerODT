"""The vendored VDT delivery behind AeroDT's plant contract: untouched, flyable, and the same flight when accelerated.

These are the conformance tests project_support/tools/update_vdt.py runs after bringing a new delivery in.
"""

import importlib.util
import json
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "project_support/tools"))

import digital_twin.dynamics as dynamics  # noqa: E402
from digital_twin.dynamics.vdt import KafcController, VdtMission, VdtPlant, aircraft_ids, fast, read, snapshot  # noqa: E402
from digital_twin.dynamics.vdt.loader import VENDOR, manifest, vendor  # noqa: E402
import update_vdt  # noqa: E402

AIRCRAFT = aircraft_ids()


def test_the_vendored_copy_is_the_delivery_byte_for_byte():
    kept = manifest()
    assert update_vdt.describe(VENDOR)["files"] == kept["files"], "vendor/ was edited by hand or MANIFEST.json is stale"
    assert kept["aircraft"] == AIRCRAFT and AIRCRAFT
    assert not list(VENDOR.rglob("mission_ui")) and not list(VENDOR.rglob("*.zip")) and not list(VENDOR.rglob("logs"))


def test_a_delivery_is_described_and_compared(tmp_path):
    for name in ("dynamic/physic/fdm_6dof.py", "dynamic/physic/aircraft.py", "db/x1/0_initial.csv", "mission_ui/backend.py", "logs/a.csv"):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text("a", encoding="utf-8")
    (tmp_path / "setup.py").write_text('setup(name="dynamic", version="9.1.0")', encoding="utf-8")
    seen = update_vdt.describe(tmp_path)
    assert seen["aircraft"] == ["x1"] and seen["versions"]["dynamic"] == "9.1.0"
    assert sorted(seen["files"]) == ["db/x1/0_initial.csv", "dynamic/physic/aircraft.py", "dynamic/physic/fdm_6dof.py"]
    change = update_vdt.difference(dict(files={"dynamic/physic/aircraft.py": "0", "old.py": "1"}, aircraft=["x0"]), seen)
    assert change["changed"] == ["dynamic/physic/aircraft.py"] and change["removed"] == ["old.py"]
    assert change["aircraft_added"] == ["x1"] and change["aircraft_removed"] == ["x0"]
    with pytest.raises(SystemExit):
        update_vdt.describe(tmp_path / "db")


@pytest.mark.parametrize("aircraft", AIRCRAFT)
def test_an_aircraft_database_reads_as_an_aircraft(aircraft):
    data = read(aircraft)
    assert data.mass_kg > 1 and data.span_m > 0.5 and data.wing_area_m2 > 0 and data.chord_m > 0
    assert len(data.rotors) == 4 and sorted(rotor.tilt for rotor in data.rotors if rotor.tilt) == ["tilt_L", "tilt_R"]
    assert data.cells_in_series >= 1 and data.cells_in_parallel >= 1 and data.battery_energy_wh > 100
    assert {"throttle1", "tilt_L", "ail", "lrv", "rrv"} <= set(data.actuators)


@pytest.mark.parametrize("aircraft", AIRCRAFT)
def test_the_plant_holds_a_hover_under_the_delivery_controller(aircraft):
    plant = VdtPlant(aircraft)
    assert isinstance(plant, dynamics.Plant) and plant.engine == "vdt_python"
    plant.reset(altitude_m=10.0, heading_deg=90.0)
    start = plant.state()
    assert start.time_s == 0 and start.altitude_m == 10.0 and start.attitude_rad[2] == pytest.approx(1.5707963)
    control = KafcController(plant)
    control.fly(control.hold(altitude_m=10.0, heading_deg=90.0), 20.0)
    state = plant.state()
    assert state.time_s == pytest.approx(20.0, abs=1e-6)
    assert abs(state.altitude_m - 10.0) < 0.5 and not state.on_ground
    assert abs(state.position_ned_m[0]) < 1.0 and abs(state.position_ned_m[1]) < 1.0
    battery = plant.telemetry()["battery"]
    assert 0.5 < battery["soc"] < 1.0 and battery["voltage"] > 0
    # The delivery's time histories stay empty: a long flight costs no more memory than a short one.
    assert len(plant.fdm.log.get("time", [])) <= 1
    assert all(not rotor["eps"].log.get("time", []) for rotor in plant.fdm.aircraft.rotors.values())


@pytest.mark.parametrize("aircraft", AIRCRAFT)
def test_an_accelerated_flight_is_the_same_flight(aircraft):
    flown = []
    for accelerate in (False, True):
        plant = VdtPlant(aircraft, accelerate=accelerate)
        plant.reset(altitude_m=12.0, wind_ned_mps=(3.0, -2.0, 0.0))
        control = KafcController(plant)
        control.fly(control.hold(north_m=8.0, altitude_m=15.0), 6.0)
        flown.append((dict(plant.fdm.states), plant.telemetry()["battery"]["soc"], plant.accelerated))
    assert flown[0][2] == () and dict(flown[1][2]).get("table1D", 0) > 0 and dict(flown[1][2]).get("table2D", 0) > 0
    assert flown[0][:2] == flown[1][:2], "a speed-up changed the flight"


@pytest.mark.parametrize("aircraft", AIRCRAFT)
def test_aero_substages_only_share_surface_increments_within_one_physics_step(aircraft, monkeypatch):
    quick = VdtPlant(aircraft)
    quick.reset(altitude_m=100., wind_ned_mps=(-6., 2., .8))
    aero = quick.fdm.aircraft.aero
    calls = {"surface": [], "clean": []}

    def count(name, table):
        lookup = table.get_value

        def record(*args):
            calls[name].append(args)
            return lookup(*args)

        monkeypatch.setattr(table, "get_value", record)

    count("surface", aero.coeff["CMY"]["lrv"])
    count("clean", aero.coeff["CMY"]["clean"])
    for angle in (3., 3., -4.):
        quick.step({"lrv": angle})
    assert calls["surface"] == [(3.,), (3.,), (-4.,)]
    assert len(calls["clean"]) == 12
    assert len(set(calls["clean"])) > 3
    assert "get_coefficients" not in vars(aero)
    assert fast.surface_step(quick.fdm, {"files": {}}) is None
    # A failed integrator step must restore the supplier's direct evaluator.
    def stop(*_):
        raise ArithmeticError("probe")

    monkeypatch.setattr(aero.coeff["CMY"]["clean"], "get_value", stop)
    with pytest.raises(ArithmeticError, match="probe"):
        quick.step({"lrv": 5.})
    assert "get_coefficients" not in vars(aero)


def test_pmsm_intermediate_steps_advance_every_motor_and_the_battery_in_order(monkeypatch):
    import numpy as np

    # Only the reference pack takes log(0) when its thermal ratio underflows.
    # The strict division and equality checks below cover the accelerated path.
    options = dict(drive_substeps="auto", ground_substeps="auto")
    with np.errstate(divide="ignore"):
        raw = VdtPlant(AIRCRAFT[0], accelerate=False, **options)
    with np.errstate(divide="raise"):
        quick = VdtPlant(AIRCRAFT[0], **options)
    assert raw.drive_substeps == quick.drive_substeps > 1
    assert dict(quick.accelerated).get("pmsm_bus") == quick.drive_substeps - 1
    # A change to the shared bus logic must use the full supplier path until
    # its intermediate steps have been compared again.
    assert not fast.supports_pmsm_bus(quick.fdm.aircraft, {"files": {}})
    assert not fast.supports_pmsm_bus(VdtPlant(AIRCRAFT[1]).fdm.aircraft, manifest())

    bus = quick.fdm.aircraft.battery_bus
    currents = []
    original = bus.run

    def observe(current, **kwargs):
        currents.append(current)
        return original(current, **kwargs)

    monkeypatch.setattr(bus, "run", observe)
    for altitude in (75., 0.):
        for plant in (raw, quick):
            with np.errstate(divide="ignore" if plant is raw else "raise"):
                plant.reset(altitude_m=altitude, heading_deg=22., wind_ned_mps=(1., -3., -.2))
        for i in range(12):
            currents.clear()
            # Near the wheels each 2.5 ms step is already short enough for
            # the drive. In flight the PMSM alone subcycles at <= 4 ms.
            expected = quick.ground_substeps if quick.near_ground() else quick.drive_substeps
            for plant in (raw, quick):
                fdm = plant.fdm
                if i == 6:
                    fdm.failed_rotors.add(next(iter(fdm.aircraft.rotors)))
                if i == 8:
                    fdm.failed_rotors.clear()
                with np.errstate(divide="ignore" if plant is raw else "raise"):
                    plant.step(dict(throttle1=.42, throttle2=.37, throttle3=.49, throttle4=.4,
                                    tilt_L=90. - i, tilt_R=90. - 1.1 * i, lrv=1.))
            assert len(currents) == expected
            assert quick.fdm.states == raw.fdm.states
            for key in ("battery", "power", "prop"):
                np.testing.assert_equal(quick.fdm.vars[key], raw.fdm.vars[key])


def test_a_lookup_that_answers_differently_is_not_taken():
    table = vendor().LookupTable()
    table.set_data([0.0, 1.0, 2.0], [0.0, 10.0, 15.0])
    assert fast.conforms(table, fast.FAST["table1D"])
    assert not fast.conforms(table, lambda t, x, y=None: fast.FAST["table1D"](t, x, y) + 1e-9)
    table.set_data([0.0, 2.0, 1.0], [0.0, 10.0, 15.0])
    assert not fast.conforms(table, fast.FAST["table1D"])


@pytest.mark.parametrize("aircraft", AIRCRAFT)
def test_each_battery_uses_its_own_cell_curves_without_changing_the_interpolated_values(aircraft):
    quick = VdtPlant(aircraft)
    cell = quick.fdm.aircraft.battery_bus.cell
    assert dict(quick.accelerated).get("cell") == 5
    for name in ("get_ocv", "get_VocTb", "get_R0", "get_CTh", "get_RTh"):
        get = getattr(cell, name)
        original = getattr(type(cell), name)
        for soc in [-1., *cell.soc_values, 2., *(x/333 for x in range(333))]:
            assert get(soc) == original(cell, soc)
    # The motor can be replaced in a local copy of the model. A changed
    # electrical limit must not be hidden behind an earlier scalar lookup.
    for rotor in quick.fdm.aircraft.rotors.values():
        motor = rotor["eps"].motor
        if not hasattr(motor, "_positive_db_value"):
            continue
        assert dict(quick.accelerated).get("motor_limits") == 4
        for value, expected in ((None, float("inf")), (-2., float("inf")), (7.5, 7.5)):
            motor.db["current_peak"] = value
            assert motor._positive_db_value("current_peak") == expected


def test_scalar_vector_products_are_local_to_each_accelerated_plant():
    import numpy as np

    original = np.cross
    with np.errstate(divide="ignore"):
        raw = VdtPlant(AIRCRAFT[0], accelerate=False)
    quick = VdtPlant(AIRCRAFT[0])
    assert np.cross is original
    assert dict(quick.accelerated).get("cross3") == 3 + len(quick.fdm.aircraft.gears)
    assert raw.fdm.run_dynamic.__func__ is type(raw.fdm).run_dynamic
    assert raw.fdm.aircraft.get_propulsion_forces.__func__ is type(raw.fdm.aircraft).get_propulsion_forces
    assert raw.fdm.aircraft.aero.get_forces_and_moments.__func__ is type(raw.fdm.aircraft.aero).get_forces_and_moments
    rng = np.random.default_rng(738)
    for a, b in rng.normal(size=(200, 2, 3)):
        assert fast.cross3(a, b).tobytes() == original(a, b).tobytes()
    for dtype in (np.float32, np.int64, np.float64):
        values = np.arange(18, dtype=dtype).reshape(6, 3)
        np.testing.assert_equal(fast.cross3(values, values[0]), original(values, values[0]))
        np.testing.assert_equal(fast.cross3(values.T, values.T, axis=0), original(values.T, values.T, axis=0))
        assert fast.cross3(values[1], values[2]).dtype == original(values[1], values[2]).dtype


def test_rotor_axis_endpoints_keep_the_delivered_rounding_and_signed_zero():
    import numpy as np

    quick = VdtPlant(AIRCRAFT[0])
    propulsion = quick.fdm.aircraft.get_propulsion_forces
    local = propulsion.__func__.__globals__["np"]
    for name, dtype, full in (("radians", float, 90.), ("cos", np.float64, np.pi/2),
                              ("sin", np.float64, np.pi/2)):
        original, operation = getattr(np, name), getattr(local, name)
        assert operation is not original
        angles = [0., -0., full, np.nextafter(full, 0.), -full, .5 * full]
        for angle in angles:
            assert operation(dtype(angle)).tobytes() == original(dtype(angle)).tobytes()
        values = np.asarray(angles, dtype=np.float32)
        out = np.empty_like(values)
        assert operation(values, out=out) is out
        np.testing.assert_array_equal(out, original(values))


@pytest.mark.parametrize("aircraft", AIRCRAFT)
def test_battery_log_limit_and_contact_loads_match_reference_with_strict_division(aircraft):
    import numpy as np

    # The reference log of a heat-transfer ratio that underflows to 0 is
    # -inf. Its limiting cooling term is zero. No other division is exempt.
    with np.errstate(divide="ignore"):
        raw = VdtPlant(aircraft, accelerate=False)
        raw.reset()
    with np.errstate(divide="raise"):
        quick = VdtPlant(aircraft)
        quick.reset()
        for i in range(90):
            commands = {f"throttle{j}": .1 + .005*i for j in range(1, 5)}
            with np.errstate(divide="ignore"):
                raw.step(commands)
            quick.step(commands)
            assert raw.fdm.states == quick.fdm.states
            assert raw.fdm.vars["battery"] == quick.fdm.vars["battery"]
            assert raw.fdm.vars["gear"]["wow"] == quick.fdm.vars["gear"]["wow"]
        assert np.geterr()["divide"] == "raise"


def test_live_propulsion_channels_match_the_delivery_without_recording_a_history():
    import numpy as np

    aircraft = AIRCRAFT[0]
    slow, quick = (VdtPlant(aircraft, accelerate=s) for s in (False, True))
    assert dict(quick.accelerated).get("channels") == 4
    assert dict(quick.accelerated).get("finite", 0) >= 4
    for v in (0., 1e-14, -2e15, float("inf"), float("-inf"), float("nan"), np.float64(3.)):
        assert fast.scalar_finite(v) == np.isfinite(v)
    values = np.array([0, np.inf, 1, np.nan])
    np.testing.assert_equal(fast.scalar_finite(values), np.isfinite(values))
    for rotor in quick.fdm.aircraft.rotors.values():
        motor = rotor["eps"].motor
        sanitize = getattr(motor, "_sanitize_positive", None)
        if sanitize:
            for value in (None, "", 1.2, -2., np.nan, np.inf, "26.4"):
                assert sanitize(value) == type(motor)._sanitize_positive(value)
    for plant in (slow, quick):
        plant.reset(altitude_m=15., wind_ned_mps=(2., -1., -.5))
    for i in range(20):
        for plant in (slow, quick):
            plant.step(dict(throttle1=.2, throttle2=.3, throttle3=.15, throttle4=.23,
                            tilt_L=90. - i, tilt_R=90. - 1.1 * i))
        assert slow.fdm.states == quick.fdm.states
        for key, rotor in slow.fdm.aircraft.rotors.items():
            eps = quick.fdm.aircraft.rotors[key]["eps"]
            np.testing.assert_equal(eps.vars, rotor["eps"].vars)
            assert not eps.log


def test_an_edited_database_is_flown_from_a_copy(tmp_path):
    aircraft = AIRCRAFT[0]
    original = read(aircraft)
    weight = (original.path / "2_weight.csv").read_bytes()
    heavier = weight.replace(f"mtow,{original.mass_kg:.4f}".encode(), f"mtow,{original.mass_kg * 1.1:.4f}".encode())
    assert heavier != weight
    copy = snapshot(aircraft, tmp_path / "db", {"2_weight.csv": heavier})
    assert read(aircraft, copy).mass_kg == pytest.approx(original.mass_kg * 1.1, rel=1e-4)
    assert (original.path / "2_weight.csv").read_bytes() == weight
    assert VdtPlant(aircraft, database=copy).data.mass_kg > original.mass_kg
    with pytest.raises(ValueError):
        snapshot(aircraft, tmp_path / "other", {"../outside.csv": b"x"})


def test_the_delivery_mission_executor_takes_off():
    aircraft = "kp2b_v23" if "kp2b_v23" in AIRCRAFT else AIRCRAFT[-1]
    plant = VdtPlant(aircraft)
    mission = VdtMission(plant)
    mission.start(json.loads((VENDOR / "missions/sample_vtol.json").read_text(encoding="utf-8")))
    while plant.time_s < 8.0:
        mission.step()
    assert plant.state().altitude_m > 5.0 and mission.status()["running"]


def test_every_engine_and_controller_of_the_catalog_is_where_it_says():
    listed = dynamics.catalog()
    for identifier, entry in listed["engines"].items():
        assert (dynamics.ROOT / entry["home"]).exists(), identifier
        assert importlib.util.find_spec(entry["module"]) is not None, identifier
        assert set(entry["controllers"]) <= set(listed["controllers"]), identifier
    for identifier, entry in listed["controllers"].items():
        assert (dynamics.ROOT / entry["home"]).exists(), identifier
    for vehicle, bindings in listed["vehicles"].items():
        for bound in bindings.values():
            assert bound["engine"] in listed["engines"], vehicle
            assert bound.get("controller", None) in (None, *listed["engines"][bound["engine"]]["controllers"]), vehicle
    assert dynamics.binding("vdt.kp2a", "next")["model"] in AIRCRAFT
    with pytest.raises(ValueError):
        dynamics.plant("native_rigid_body")
