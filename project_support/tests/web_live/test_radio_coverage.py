"""Radio planning regressions on surveyed-height stand-ins with known link budgets."""
import json
import math

import pytest

from digital_twin.simulation import radio_coverage as radio


def flat(n=9):
    return {"bounds": [127, 37, 127.02, 37.02], "rows": n, "cols": n,
            "terrain_m": [11.] * n**2, "building_m": [0.] * n**2}


def site(key="station", **changes):
    return {"id": key, "preset": "lte", "height_m": 60, "lon": 127, "lat": 37.01,
            "frequency_mhz": 1000, "bandwidth_mhz": 10, "eirp_dbm": 40, **changes}


def run(area=None, sites=None, **changes):
    return radio.analyze(flat() if area is None else area, [site()] if sites is None else sites,
                         {"service": "lte", "altitude_m": 60, "probe": [127.02, 37.01],
                          "min_sinr_db": 5, "sensitivity_dbm": -105, "noise_figure_db": 5, **changes})


def test_free_space_and_thermal_budget_at_exact_unsnapped_probe():
    probe = [127.0193, 37.0093]
    point = run(probe=probe)["probe"]
    east = math.radians(probe[0] - 127) * math.cos(math.radians(37.01)) * 6371008.8
    north = math.radians(probe[1] - 37.01) * 6371008.8
    distance = math.hypot(east, north)
    assert point["distance_m"] == pytest.approx(distance, rel=.002)
    loss = 20 * math.log10(4 * math.pi * distance * 1e9 / 299792458)
    assert point["fspl_db"] == pytest.approx(loss, abs=.03)
    assert point["rx_dbm"] == pytest.approx(40-loss, abs=.03)
    assert point["diffraction_db"] == 0 and point["los"] and point["covered"]
    assert point["noise_dbm"] == pytest.approx(-98.98, abs=.03)
    assert point["sinr_db"] == pytest.approx(point["rx_dbm"]-point["noise_dbm"], abs=.02)
    assert point["interference_dbm"] is None
    assert point["profile"][0]["ray_m"] == point["profile"][-1]["ray_m"] == 71


@pytest.mark.parametrize("surface,kind", [("terrain_m","terrain"),("building_m","building")])
def test_obstacle_profile_distinguishes_ridge_and_roof_and_height_restores_los(surface,kind):
    area = flat()
    for row in range(9):
        area[surface][row*9 + 4] += 95
    blocked = run(area)["probe"]
    assert blocked["obstacle"]["kind"] == kind
    assert blocked["obstacle"]["clearance_m"] < -30 and blocked["los"] is False
    assert blocked["diffraction_db"] > 15
    assert blocked["rx_dbm"] < run()["probe"]["rx_dbm"] - 15
    clear = run(area, [site(height_m=220)], altitude_m=220)["probe"]
    assert clear["los"] and clear["diffraction_db"] == 0


def test_fresnel_loss_can_precede_loss_of_geometric_line_of_sight():
    area = flat()
    for row in range(9):
        area["terrain_m"][row*9+4] += 57
    link = run(area)["probe"]
    assert link["los"] and 0 < link["diffraction_db"] < 7
    assert link["obstacle"]["clearance_m"] > 0


def test_power_sums_in_linear_units_across_services_and_only_inside_band():
    one = run()["probe"]
    # NR is an interferer even though its waveform cannot serve the LTE receiver.
    other = site("B", preset="nr")
    full = run(sites=[site(), other, site("C", preset="vhf")])["probe"]
    assert full["interference_dbm"] == pytest.approx(one["rx_dbm"] + 10*math.log10(2), abs=.03)
    assert full["sinr_db"] == pytest.approx(-3.01, abs=.03)
    assert full["reason"] == "interference" and not full["covered"]
    half = run(sites=[site(), {**other, "frequency_mhz": 1005}])["probe"]
    shifted_power = one["rx_dbm"] - 20*math.log10(1005/1000)
    assert half["interference_dbm"] == pytest.approx(shifted_power-10*math.log10(2), abs=.02)
    separated = run(sites=[site(), {**other, "frequency_mhz": 1010}])["probe"]
    assert separated["sinr_db"] == one["sinr_db"]


def test_best_usable_channel_and_stable_tie_order():
    other = site("alternative", eirp_dbm=35, frequency_mhz=1200)
    strong = site("strong")
    jammer = site("overlap", preset="nr")
    selected = run(sites=[strong, jammer, other])["probe"]
    assert selected["site_id"] == "alternative" and selected["covered"]
    tied = [site("B"),site("A")]
    assert run(sites=tied)["probe"] == run(sites=tied[::-1])["probe"]


def test_direction_beamwidth_and_downtilt_change_the_budget():
    forward = site(azimuth_deg=90, h_beam_deg=60, v_beam_deg=12, tilt_deg=0)
    east = run(sites=[forward])["probe"]
    west = run(sites=[{**forward,"azimuth_deg":270}])["probe"]
    down = run(sites=[{**forward,"tilt_deg":12}])["probe"]
    assert east["antenna_loss_db"] == pytest.approx(0, abs=.01)
    assert east["rx_dbm"]-west["rx_dbm"] == pytest.approx(30, abs=.02)
    assert east["rx_dbm"]-down["rx_dbm"] == pytest.approx(12, abs=.04)


@pytest.mark.parametrize("field,reason", [("terrain_m","unknown_terrain"),("building_m","unknown_building")])
def test_missing_samples_do_not_become_flat_ground_or_zero_interference(field,reason):
    area = flat()
    area[field][4*9+4] = None
    result = run(area)
    assert result["probe"]["reason"] == reason and result["probe"]["covered"] is None
    assert result["probe"]["rx_dbm"] is None
    assert 0 < result["summary"]["unknown"] < 81
    local = site(lon=127.0175)
    distant = site("D",preset="nr")
    assert run(area,[local,distant])["probe"]["covered"] is None
    assert run(area,[local,{**distant,"frequency_mhz":1100}])["probe"]["covered"]
    json.dumps(result, allow_nan=False)


def test_site_or_aircraft_inside_roof_has_no_outdoor_budget():
    for col in [0,8]:
        area = flat()
        area["building_m"][4*9+col] = 70
        link = run(area)["probe"]
        assert link["covered"] is None and link["reason"] == "indoor"


def test_short_corner_crossing_keeps_an_unknown_roof_in_the_path():
    area = flat()
    # y crosses the top of cell (3,4) at x=3.476, then x exits at 3.5.
    area["building_m"][4*9+3] = None
    result = run(area,[site(lat=37.02-1.31*.0025)],probe=[127.02,37.02-6.35*.0025])
    assert result["probe"]["reason"] == "unknown_building"


def test_grid_and_sampled_route_use_the_same_full_resolution_geometry_as_probe():
    area = flat(75)
    for row in range(75):
        area["building_m"][row*75 + 37] = 200
    route = [[127.001,37.01],[127.02,37.01]]
    result = run(area,route=route)
    assert 2 < len(result["route"]) <= 2048
    last = result["route"][-1]
    assert last["rx_dbm"] == result["probe"]["rx_dbm"]
    assert last["distance_m"] > 1500 and result["route"][0]["distance_m"] == 0
    index = (result["rows"]//2+1)*result["cols"]-1
    assert result["cells"][index]["rx_dbm"] == last["rx_dbm"]
    assert last["los"] is False and result["rows"] <= 65
    assert result["route_summary"]["total"] == len(result["route"])


def test_adsb_ground_receivers_are_passive_and_receive_the_aircraft_broadcast():
    rx1 = site("G1",preset="adsb",frequency_mhz=1090,bandwidth_mhz=2)
    rx2 = {**rx1,"id":"G2"}
    base = run(sites=[rx1],service="adsb")["probe"]
    pair = run(sites=[rx1,rx2],service="adsb")["probe"]
    assert pair == base and pair["interference_dbm"] is None
    changed = run(sites=[{**rx1, "eirp_dbm": 1}],service="adsb",aircraft_eirp_dbm=55)["probe"]
    assert changed["rx_dbm"] - base["rx_dbm"] == pytest.approx(4)
    tx = site(frequency_mhz=1090)
    assert run(sites=[tx,rx1])["probe"] == run(sites=[tx])["probe"]


def test_no_station_and_coincident_antennas_are_explicit():
    none = run(sites=[])
    assert none["summary"]["coverage_pct"] == 0 and none["probe"]["reason"] == "no_site"
    above = run(probe=[127,37.01],altitude_m=160)["probe"]
    assert above["distance_m"] == pytest.approx(100) and above["los"]
    colocated = run(probe=[127,37.01])["probe"]
    assert colocated["covered"] is None and colocated["reason"] == "near_field"


@pytest.mark.parametrize("alter", [
    lambda a,s,c: a.update(cols=12345), lambda a,s,c: a.update(terrain_m=[0]),
    lambda a,s,c: a["terrain_m"].__setitem__(0,True), lambda a,s,c: a.update(bounds=[0,-80,160,80]),
    lambda a,s,c: s.extend([site(str(i)) for i in range(16)]), lambda a,s,c: s.append(site()),
    lambda a,s,c: s[0].update(lon=0), lambda a,s,c: s[0].update(frequency_mhz=float("nan")),
    lambda a,s,c: c.update(probe=[200,0]), lambda a,s,c: c.update(route=[[127,37]]*129),
    lambda a,s,c: c.update(service="x"), lambda a,s,c: c.update(altitude_m=float("inf"))])
def test_malformed_and_unbounded_inputs_are_rejected_before_propagation(alter):
    a, s, c = flat(), [site()], {"service":"lte"}
    alter(a,s,c)
    with pytest.raises(ValueError):
        radio.validate_inputs(a,s,c)
