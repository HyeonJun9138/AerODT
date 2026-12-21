import math

import pytest

from digital_twin.simulation.facade_reflection import reflected_paths
from digital_twin.simulation.radio_coverage import analyze


def rectangle(key, left, bottom, right, top, height):
    return {"id":key, "height_m":height, "rings":[[
        [left,bottom], [right,bottom], [right,top], [left,top], [left,bottom]]]}


def study(wall_height=100):
    area = {"bounds":[0,0,.002,.002], "rows":21,"cols":21,
            "terrain_m":[14.]*441, "building_m":[0.]*441,
            "outlines":[rectangle("wall",.0004,.0012,.0016,.0016,wall_height)]}
    site = {"id":"site","preset":"lte","lon":.0003,"lat":.0005,"frequency_mhz":1000,
            "eirp_dbm":40,"bandwidth_mhz":10,"height_m":50}
    settings = {"service":"lte","probe":[.0017,.0005],"altitude_m":50,"reflection_loss_db":10}
    return area, site, settings


def reflect(area,site,settings):
    probe = analyze(area,[site],settings)["probe"]
    return reflected_paths(area,site,settings,probe)


def test_image_source_gives_finite_wall_point_excess_delay_and_power_reference():
    area,site,settings = study()
    result = reflect(area,site,settings)
    assert result["loss_db"] == 10 and len(result["paths"]) == 1
    ray = result["paths"][0]
    assert ray["building_id"] == "wall" and ray["point"] == pytest.approx([.001,.0012],abs=1e-8)
    assert ray["height_agl_m"] == pytest.approx(50,abs=.01)
    direct = math.radians(.0014)*6371008.8
    assert ray["distance_m"] == pytest.approx(math.sqrt(2)*direct,abs=.02)
    assert ray["excess_delay_ns"] == pytest.approx((math.sqrt(2)-1)*direct/299792458*1e9,abs=.1)
    assert ray["relative_db"] == pytest.approx(-10-10*math.log10(2),abs=.02)
    changed = reflect(area,site,dict(settings,reflection_loss_db=17))["paths"][0]
    assert changed["relative_db"] == pytest.approx(ray["relative_db"]-7,abs=.001)


def test_reflection_uses_direction_to_wall_for_ground_antenna_gain():
    area,site,settings = study()
    forward = reflect(area,dict(site,azimuth_deg=90,h_beam_deg=60),settings)["paths"][0]
    toward_wall = reflect(area,dict(site,azimuth_deg=45,h_beam_deg=60),settings)["paths"][0]
    assert toward_wall["relative_db"]-forward["relative_db"] == pytest.approx(13.5,abs=.02)


@pytest.mark.parametrize("height", [None,5,50])
def test_missing_low_or_grazing_roof_has_no_supported_reflection(height):
    assert reflect(*study(height))["paths"] == []


def test_narrow_obstructing_footprint_blocks_even_between_raster_samples():
    for h in [None,100]:
        area,site,settings = study()
        area["outlines"].append(rectangle("other",.000609,.000805,.000615,.00082,h))
        assert "wall" not in [p["building_id"] for p in reflect(area,site,settings)["paths"]]
    area["outlines"][1]["height_m"] = 1
    assert "wall" in [p["building_id"] for p in reflect(area,site,settings)["paths"]]


def test_terrain_or_unknown_along_the_reflected_leg_rejects_the_path():
    for field,value in [("terrain_m",95),("terrain_m",None),("building_m",None)]:
        area,site,settings = study()
        area[field][12*21+6] = value
        assert not reflect(area,site,settings)["paths"]


def test_solid_walls_occlude_and_courtyard_inner_faces_can_reflect():
    area,site,settings = study()
    building = rectangle("court",.0001,.0001,.0019,.0019,200)
    area["outlines"] = [building]
    assert not reflect(area,site,settings)["paths"]
    building["rings"].append(rectangle("hole",.0002,.0002,.0018,.0012,200)["rings"][0])
    rays = reflect(area,site,settings)["paths"]
    assert len(rays) == 3
    assert all(.0002-1e-8 <= p["point"][0] <= .0018+1e-8 for p in rays)


def test_no_outlines_and_clipped_edges_are_reported_without_invented_walls():
    area,site,settings = study()
    area["outlines"] = []
    assert reflect(area,site,settings)["paths"] == []
    area["outlines"] = [rectangle("clipped",.0003,.0012,.0017,.002,100)]
    result = reflect(area,site,settings)
    assert result["clipped_facades"] == 1 and result["checked_facades"] == 3


def test_rasterized_wall_does_not_swallow_the_reflection_point_in_free_air():
    area,site,settings = study()
    for row in range(4,10):
        for col in range(4,17):
            area["building_m"][row*21+col] = 100
    assert reflect(area,site,settings)["paths"][0]["building_id"] == "wall"


def test_oversized_footprint_never_silently_disappears_from_visibility_checks():
    area,site,settings = study()
    ring = [[.001 + .0002*math.cos(i/2050*2*math.pi), .001 + .0002*math.sin(i/2050*2*math.pi)]
            for i in range(2050)]
    area["outlines"].append({"id":"large","rings":[ring+[ring[0]]],"height_m":25})
    result = reflect(area,site,settings)
    assert result["status"] == "invalid_or_oversize_geometry" and not result["paths"]
