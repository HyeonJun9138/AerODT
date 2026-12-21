"""The photographic repainting of the 3D scene (intelligence/training/drone_urban/photoreal_view.py): what it is given and how it is
checked. The diffusion model itself is not run here.

These need PyTorch and OpenCV: run them with the training environment's Python
(data/workspace/environment/urban_training). Elsewhere they are skipped.
"""
from pathlib import Path

import numpy as np
import pytest

pytest.importorskip("torch")
cv2 = pytest.importorskip("cv2")
from PIL import Image, ImageDraw  # noqa: E402

from intelligence.training.drone_urban.photoreal_view import (CITY_SCENE, CITY_TOP_SCENE, HOLD, LIGHT, ROAD_USER, SIZE, STYLE,  # noqa: E402
                                               WATER, agreement, class_outlines, fit, grown, hold_shares, outlines,
                                               parse_plan, road_users, saved_path, scene_classes)


def test_a_picture_is_fitted_to_the_model_s_size_without_stretching():
    wide = Image.new("RGB", (640, 360), (10, 20, 30))
    ImageDraw.Draw(wide).rectangle((300, 160, 339, 199), fill=(250, 250, 250))  # a square in the middle
    fitted = fit(wide)
    assert fitted.size == SIZE and SIZE[0] % 64 == 0 and SIZE[1] % 64 == 0
    rows, columns = np.where(np.asarray(fitted)[:, :, 0] > 128)
    assert abs((rows.max() - rows.min()) - (columns.max() - columns.min())) <= 2, "a square stays a square"
    assert abs((rows.min() + rows.max()) / 2 - SIZE[1] / 2) < 3 and abs((columns.min() + columns.max()) / 2 - SIZE[0] / 2) < 3
    assert fit(Image.new("RGB", (896, 512))).size == SIZE


def test_outlines_are_white_on_black_where_the_picture_changes():
    picture = Image.new("RGB", SIZE, (40, 40, 40))
    ImageDraw.Draw(picture).rectangle((400, 300, 599, 449), fill=(220, 220, 220))
    edges = np.asarray(outlines(picture))
    assert edges.shape == (SIZE[1], SIZE[0], 3) and set(np.unique(edges)) <= {0, 255}
    assert (edges[:, :, 0] == edges[:, :, 2]).all()
    assert edges[300:450, 398:403].any() and not edges[350:400, 450:550].any(), "the border, not the inside"


def test_road_users_are_where_the_scene_differs_from_the_empty_one():
    empty = Image.new("RGB", (200, 100), (90, 120, 90))
    scene = empty.copy()
    ImageDraw.Draw(scene).rectangle((50, 40, 69, 59), fill=(200, 30, 30))  # a car
    scene.putpixel((150, 50), (200, 30, 30))  # one pixel of noise is not a road user
    near, users = road_users(scene, empty, grow=3)
    assert users[45, 60] and not users[50, 150]
    assert near[37, 60] and not near[30, 60], "the outline around a road user is counted with it"


def test_agreement_counts_edges_found_again_nearby():
    a = np.zeros((50, 50, 3), np.uint8)
    a[10, 10:40] = 255
    moved = np.roll(a, 2, axis=0)
    gone = np.roll(a, 6, axis=0)
    assert agreement(a, a) == (1., 1.)
    assert agreement(a, moved, reach=2) == (1., 1.)
    assert agreement(a, gone, reach=2) == (0., 0.)
    half = np.zeros((50, 50), bool)
    half[:, :25] = True
    kept, true = agreement(a, moved, where=half)
    assert kept == 1. and true == 1.


def test_the_scene_s_class_map_is_read_back_class_by_class(tmp_path):
    # As the capture page writes it: sixteen times the class in red, at the flight scene's own size.
    labels = np.zeros((512, 896), np.uint8)
    labels[:, 600:] = WATER
    labels[300:340, 400:420] = ROAD_USER
    red = (labels * 16).astype(np.uint8)
    Image.fromarray(np.stack([red, np.zeros_like(red), np.zeros_like(red)], 2)).save(tmp_path / "classes.png")
    read = scene_classes(tmp_path / "classes.png")
    assert read.shape == (SIZE[1], SIZE[0]) and set(np.unique(read)) == {0, WATER, ROAD_USER}
    assert read[465, 615] == ROAD_USER and read[100, 1300] == WATER and read[100, 100] == 0
    assert set(np.unique(scene_classes(tmp_path / "classes.png")[440:500, 590:640])) <= {0, ROAD_USER}, "no blended classes"
    held = grown(read == ROAD_USER, 6)
    assert held.sum() > (read == ROAD_USER).sum() and held[465, 615]


def test_each_class_is_held_for_its_own_share_of_the_steps():
    labels = np.array([[0, 6, 15], [7, 5, 3]], np.uint8)
    shares = hold_shares(labels, {**HOLD, 6: .35})
    assert shares[0, 0] == 0, "the sky is repainted freely"
    assert [shares[0, 2], shares[1, 0], shares[0, 1]] == pytest.approx([HOLD[ROAD_USER], HOLD[WATER], .35])
    assert shares[1, 2] == 0, "a class without a share is not held"
    assert set(HOLD) == {ROAD_USER, WATER}, "by default only road users and water keep the 3D picture"
    assert parse_plan("15:0.7,6:0.35") == {15: .7, 6: .35} and parse_plan("") == {}
    assert parse_plan(",".join(f"{label}:{share}" for label, share in HOLD.items())) == HOLD


def test_every_lighting_of_the_flights_has_a_prompt():
    from intelligence.training.drone_urban.generative_view_capture import plan
    assert {run["lighting"] for run in plan()} <= set(LIGHT)


def test_the_map_s_viewpoints_are_where_the_reality_view_looks_from():
    # The operator's reconstruction is painted from the reality view's map (drone_street_scene.js): the pairs the
    # student learns it from are seen from there too.
    import math
    import random
    from intelligence.training.drone_urban.generative_view_capture import TOP_SCENE, map_view
    pose = dict(north_m=-40., east_m=12., altitude_m=7., heading_deg=90.)  # flying east at 7 m
    follow = map_view("follow", pose, random.Random(1))
    assert follow["target"] == pytest.approx([12 + 9 + .58 * 7, .53 * 7, 40.]), "the point looked at leads the aircraft"
    east, up, south = (eye - at for eye, at in zip(follow["position"], follow["target"]))
    assert up == pytest.approx(24) and math.hypot(east, south) == pytest.approx(36), "24 m above and 36 m behind it"
    assert math.degrees(math.atan2(-east, south)) == pytest.approx(96), "behind the flight, turned 6 degrees"
    assert follow["fov_deg"] == 46.
    rng = random.Random(4)
    for _ in range(200):
        view = map_view("orbit", pose, rng)
        offset = [eye - at for eye, at in zip(view["position"], view["target"])]
        assert 12.9 < math.hypot(*offset) < 80.1 and offset[1] > 0 and 34 <= view["fov_deg"] <= 52
        top = map_view("top", pose, rng)
        assert top["target"][1] == 0 and 35 <= top["position"][1] <= 140 and top["position"][0] == top["target"][0]
        assert 0 < top["position"][2] - top["target"][2] < .02, "a hair to the south: north is at the top, as on the map"
    assert "straight down" in TOP_SCENE


def test_in_the_city_look_a_building_is_held_to_its_outline_and_not_to_its_blurred_facade():
    # 2026-12-12 evening: the photograph should not copy the simulation's blurred facade photographs but give the
    # building real windows and materials; it keeps where the building is and its strong lines.
    picture = Image.new("RGB", (160, 120), (120, 120, 120))
    pen = ImageDraw.Draw(picture)
    for left in range(50, 110, 8):
        pen.rectangle((left, 30, left + 3, 34), fill=(135, 135, 135))   # faint blurred windows
    pen.rectangle((40, 20, 120, 100), outline=(250, 250, 250), width=2)  # the building's own corner lines
    labels = np.full((120, 160), 6, np.uint8)
    labels[22:99, 42:119] = 5
    pen.rectangle((10, 105, 30, 115), fill=(135, 135, 135))  # the same faint mark on the ground
    edges = np.asarray(class_outlines(picture, labels, low=5, high=12))[:, :, 0] > 0
    plain = np.asarray(outlines(picture, low=5, high=12))[:, :, 0] > 0
    assert plain[28:37, 52:108].any() and not edges[28:37, 52:108].any(), "the facade texture is not traced"
    assert edges[18:24, 60:100].any(), "the building's own lines are"
    assert edges[103:118, 8:32].any(), "outside buildings the picture's own edges are kept"
    assert edges[21:24, 60:100].any() or edges[97:100, 60:100].any(), "and where the classes meet"


def test_the_city_look_names_any_city_and_fits_the_text_encoders():
    for scene in (CITY_SCENE, CITY_TOP_SCENE):
        assert "Seoul" not in scene and "campus" not in scene
        assert len(f"{scene}, {max(LIGHT.values(), key=len)}, {STYLE}".split()) < 60, "under 77 tokens with its light"
    assert saved_path(Path("run"), 12, "city896").name == "000012_city896.jpg"
    assert saved_path(Path("run"), 12).name == "000012_photo896.jpg"

