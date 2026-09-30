"""Terminal volumes require horizontal and vertical proximity at one point pair."""

from types import SimpleNamespace

from digital_twin.model_library.terminal_paths import conflict


def route(points, stage="descent"):
    return SimpleNamespace(phases=[SimpleNamespace(stage=stage, points=points)])


def test_overlapping_projections_and_altitude_ranges_need_one_close_point_pair():
    lower = route([(37.0, 127.0, 0.0), (37.001, 127.0, 100.0)])
    upper = route([(37.0, 127.0, 100.0), (37.001, 127.0, 200.0)])

    # The projected paths coincide and their altitude ranges touch at 100 m,
    # but the matching horizontal positions stay 100 m apart vertically.
    assert conflict(lower, "arrival", upper, "arrival", 20.0, 10.0) is None
    assert conflict(upper, "arrival", lower, "arrival", 20.0, 10.0) is None


def test_parallel_offset_paths_still_need_simultaneous_proximity():
    lower = route([(37.0, 127.0, 0.0), (37.001, 127.0, 100.0)])
    upper = route([(37.0, 127.0001, 100.0), (37.001, 127.0001, 200.0)])

    assert conflict(lower, "arrival", upper, "arrival", 20.0, 10.0) is None


def test_crossing_projection_is_not_enough_when_crossing_altitudes_differ():
    along = route([(37.0, 127.0, 0.0), (37.001, 127.0, 100.0)])
    across = route([(37.0005, 126.9995, 200.0),
                    (37.0005, 127.0005, 0.0)])

    assert conflict(along, "arrival", across, "arrival", 10.0, 10.0) is None


def test_crossing_at_matching_altitude_remains_a_conflict():
    along = route([(37.0, 127.0, 0.0), (37.001, 127.0, 100.0)])
    across = route([(37.0005, 126.9995, 50.0),
                    (37.0005, 127.0005, 50.0)])

    overlap = conflict(along, "arrival", across, "arrival", 10.0, 10.0)
    assert overlap["reason"] == "terminal_paths_overlap"
    assert overlap["horizontal_m"] == 0.0


def test_zero_vertical_tolerance_clips_to_the_matching_endpoint():
    sloping = route([(37.0, 127.0, 0.0), (37.001, 127.0, 100.0)])
    far_at_same_altitude = route([(37.001, 127.0, 0.0)] * 2)
    close_at_same_altitude = route([(37.001, 127.0, 100.0)] * 2)

    assert conflict(sloping, "arrival", far_at_same_altitude, "arrival", 20.0, 0.0) is None
    assert conflict(sloping, "arrival", close_at_same_altitude,
                    "arrival", 20.0, 0.0)["horizontal_m"] == 0.0


def test_degenerate_points_use_both_thresholds_at_the_same_pair():
    low = route([(37.0, 127.0, 0.0)] * 2)
    high = route([(37.0, 127.0, 100.0)] * 2)
    near = route([(37.0001, 127.0, 10.0)] * 2)

    assert conflict(low, "arrival", high, "arrival", 20.0, 10.0) is None
    assert conflict(low, "arrival", near, "arrival", 20.0, 10.0)
    assert conflict(low, "arrival", near, "arrival", 10.0, 10.0) is None


def test_vertical_segments_with_overlapping_height_and_nearby_xy_conflict():
    first = route([(37.0, 127.0, 0.0), (37.0, 127.0, 100.0)])
    second = route([(37.0001, 127.0, 50.0), (37.0001, 127.0, 150.0)])

    assert conflict(first, "arrival", second, "arrival", 20.0, 0.0)


def test_reported_horizontal_gap_is_minimum_after_altitude_clipping():
    sloping = route([(37.0, 127.0, 0.0), (37.001, 127.0, 100.0)])
    point = route([(37.001, 127.0, 20.0)] * 2)

    overlap = conflict(sloping, "arrival", point, "arrival", 80.0, 10.0)
    assert 77.0 < overlap["horizontal_m"] < 79.0
    assert conflict(sloping, "arrival", point, "arrival", 70.0, 10.0) is None


def test_missing_segment_geometry_stays_conservatively_conflicting():
    missing = route([(37.0, 127.0, 0.0)])
    present = route([(37.0, 127.0, 0.0), (37.001, 127.0, 100.0)])

    assert conflict(missing, "arrival", present, "arrival", 20.0, 10.0) == {
        "reason": "terminal_geometry_missing"
    }
