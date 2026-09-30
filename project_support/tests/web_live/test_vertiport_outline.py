"""The radial deck has one circular boundary without moving its operating nodes."""
import math

import pytest

from digital_twin.model_library.vertiport_layout import generate_layout, rotate, validate_definition


@pytest.mark.parametrize("heading", [0, 37])
def test_radial_boundary_is_one_circle_clear_of_every_operating_object(heading):
    layout = generate_layout(validate_definition({
        "name": "원형", "latitude": 37.5, "longitude": 127.0, "heading_deg": heading,
        "pattern": "radial", "gates": 8, "fatos": ["both"] * 4,
    }))
    platform = layout["platform"]
    outline = platform["outline_m"]
    assert len(outline) == 128
    centre = platform["outline_center_m"]
    radius = platform["outline_radius_m"]
    assert max(abs(math.dist(p, centre) - radius) for p in outline) < 0.002
    assert platform["size_m"][0] == pytest.approx(platform["size_m"][1], abs=0.002)
    for group, key in (("fatos", "safety_radius_m"), ("gates", "radius_m"), ("chargers", "radius_m")):
        for item in layout[group]:
            assert math.dist(item["center_m"], centre) + item[key] < radius
    for edge in layout["edges"]:
        for point in edge["points_m"]:
            assert math.dist(point, centre) + edge["width_m"] / 2 < radius
    for run in layout["barrier"]["runs_m"]:
        assert all(abs(math.dist(p, centre) - (radius - layout["barrier"]["inset_m"])) < .2 for p in run)
    assert platform["corners_m"] and layout["schema_version"] >= 3


def test_rectangular_layout_has_no_radial_outline():
    layout = generate_layout(validate_definition({
        "name": "직사각", "latitude": 37.5, "longitude": 127.0,
        "gates": 6, "fatos": ["takeoff", "landing"],
    }))
    assert "outline_m" not in layout["platform"]
