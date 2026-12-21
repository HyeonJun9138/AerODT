"""The visual position fix (intelligence/training/drone_urban/visual_fix, 영상 위치 보정): the campus-wide flights it learns from, the
learning material put together, and the filter's dead reckoning. Training and the browser are not run here.

These need PyTorch and OpenCV: run them with the training environment's Python (data/workspace/environment/
urban_training). Elsewhere they are skipped.
"""
import argparse
import json

import numpy as np
import pytest

torch = pytest.importorskip("torch")
cv2 = pytest.importorskip("cv2")

from intelligence.training.drone_urban.visual_fix import dataset, geo, localize, matcher, record_flights  # noqa: E402

DATA = geo.ROOT / "data/workspace/datasets/drone_urban/20261213-visual-fix"


def test_learning_flights_keep_away_from_the_unseen_block_and_unseen_flights_keep_inside_it():
    floor = record_flights.lowest_height()
    first = {}
    for run in record_flights.plan():
        first.setdefault(run["split"], run)
    assert set(first) == {"train", "test", "unseen"}
    for split, run in first.items():
        poses = list(record_flights.flight_poses(dict(run, seconds=40.), floor))
        site = np.array([[p["north_m"] + geo.LAUNCH_NE[0], p["east_m"] + geo.LAUNCH_NE[1]] for p in poses])
        if split == "unseen":
            assert all(record_flights.in_box(s, record_flights.UNSEEN) for s in site)
        else:
            assert not any(record_flights.in_box(s, record_flights.UNSEEN, record_flights.MARGIN - 5) for s in site)
            assert all(record_flights.in_box(s, record_flights.REGION) for s in site)
        heights = np.array([p["altitude_m"] for p in poses])
        assert (heights >= floor(site[:, 0], site[:, 1]) - .01).all(), "never under 10 m above a campus building"
        times = np.array([p["time_s"] for p in poses])
        assert np.allclose(np.diff(times), run["interval_s"], atol=1e-6)


def test_built_folders_are_merged_one_after_the_other(tmp_path):
    parts = []
    for k, (count, names) in enumerate(((3, ["a", "b"]), (2, ["c"]))):
        folder = tmp_path / f"part{k}"
        folder.mkdir()
        np.save(folder / "views.npy", np.full((count, 8, 8, 4), k + 1, np.uint8))
        poses = np.zeros((count, 8))
        poses[:, 7] = [i % len(names) for i in range(count)]
        np.save(folder / "poses.npy", poses)
        (folder / "frames.json").write_text(json.dumps(dict(runs=[dict(name=n, split="train") for n in names], size=8)))
        for name in ("map_photo.npy", "map_layers.npy"):
            np.save(folder / name, np.zeros((4, 4, 3), np.uint8))
        (folder / "map.json").write_text("{}")
        parts.append(str(folder))
    dataset.merge(argparse.Namespace(out=str(tmp_path / "all"), parts=parts))
    views = np.load(tmp_path / "all" / "views.npy")
    poses = np.load(tmp_path / "all" / "poses.npy")
    frames = json.loads((tmp_path / "all" / "frames.json").read_text())
    assert views.shape == (5, 8, 8, 4) and (views[:3] == 1).all() and (views[3:] == 2).all()
    assert [r["name"] for r in frames["runs"]] == ["a", "b", "c"]
    assert list(poses[:3, 7]) == [0, 1, 0] and list(poses[3:, 7]) == [2, 2], "later folders' runs are numbered on"


class _Flight:
    """A straight flight east over a textured ground, its north-up ground views cut from one picture."""

    def __init__(self, frames=24, side=96, metres=.25, step_m=.5, roof_at=None):
        rng = np.random.default_rng(0)
        ground = cv2.GaussianBlur(rng.random((300, 600)).astype(np.float32), (0, 0), 2.)
        ground = ((ground - ground.min()) / np.ptp(ground) * 255).astype(np.uint8)
        ground = np.repeat(ground[..., None], 3, 2)
        self.metres = metres
        self.views = np.zeros((frames, side, side, 4), np.uint8)
        self.poses = np.zeros((frames, 8))
        for k in range(frames):
            east = k * step_m
            # Over a roof close under the lens the picture moves several times as far as the ground (roof_at).
            seen = east + (6. if k == roof_at else 0.)
            x = int(round(100 + seen / metres))
            self.views[k, ..., :3] = ground[100:100 + side, x:x + side]
            self.views[k, ..., 3] = 255
            self.poses[k] = [0., east, 40., 90., 0., 0., k * .08, 0]


def test_the_filter_moves_with_the_inertial_step_where_the_picture_s_step_disagrees():
    flight = _Flight(roof_at=10)
    index = np.arange(len(flight.poses))
    rows = {row["k"]: row for row in localize.filter_steps(flight, [], index, 0, np.random.default_rng(1), particles=200)}
    truth = flight.poses[:, :2]
    assert not rows[5]["gated"] and abs(rows[5]["odometry"][1] - truth[5, 1]) < .3, "the picture's own step is used"
    assert rows[10]["gated"] and rows[11]["gated"], "the roof's step and the step back from it are both set aside"
    assert np.linalg.norm(rows[10]["odometry"] - truth[10]) > 4, "the picture alone jumps with the roof"
    assert np.linalg.norm(rows[10]["fused"] - truth[10]) < .5 and np.linalg.norm(rows[20]["mean"] - truth[20]) < 1.


@pytest.mark.skipif(not (DATA / "views.npy").exists(), reason="the learning material is not on this computer")
def test_pseudo_views_never_come_from_the_unseen_block():
    # 2026-12-13: the morning's matchers drew pseudo views over the whole campus, the unseen block too, and the
    # afternoon's carried on from them: the unseen flights no longer tested ground the matcher had never seen.
    material = matcher.Material(DATA, "photo")
    rng = np.random.default_rng(0)
    centres = [view[1:] for view in (material.pseudo_view(rng) for _ in range(200)) if view is not None]
    assert len(centres) > 150
    for x, y in centres:
        site = material.frame.site(x + material.origin[0], y + material.origin[1])
        assert not record_flights.in_box(site, record_flights.UNSEEN, record_flights.MARGIN)


def test_the_inertial_step_s_growing_error_is_followed_and_taken_out():
    # 2026-12-13 evening: over roofs the picture's step was a few tenths of a metre wrong, under the 0.75 m gate, and
    # the inertial step itself was off by its velocity error; the bias rule follows that error while the two agree.
    # From GPS's loss the inertial step's error grows from nothing (an accelerometer bias of about 0.03 m/s2 is
    # 0.08 m an exposure after half a minute); over a roof the picture's step is twice the ground's for ten exposures.
    truth = np.tile([.5, 0.], (400, 1))
    inertial = truth + np.arange(400)[:, None] * np.array([3e-4, -2e-4])
    visual = truth.copy()
    visual[300:310] *= 2.2
    reckoning = localize.DeadReckoning("bias", .07, .07, .03)
    used = [reckoning.step(v, i, .9) for v, i in zip(visual, inertial)]
    assert np.allclose(reckoning.drift, inertial[399] - truth[399], atol=.02)
    for k in range(300, 310):
        step, sure, aside = used[k]
        assert aside and np.linalg.norm(step - truth[k]) < .03 and sure == .5
    old = localize.DeadReckoning("gate", .75)
    assert not old.step(visual[300], inertial[300], .9)[2], "the 0.75 m gate let the roof's step through"
    # An error that has already outgrown the band (a lock-out of the first bias rule) is followed back into it.
    late = localize.DeadReckoning("bias", .07, .07, .03)
    for _ in range(300):
        late.step(truth[0], truth[0] + np.array([.2, -.15]), .9)
    assert np.allclose(late.drift, [.2, -.15], atol=.01)
    assert not late.step(truth[0], truth[0] + np.array([.2, -.15]), .9)[2], "the picture's step is taken again"


def test_the_filter_moves_with_the_corrected_inertial_step_where_the_picture_s_step_disagrees():
    flight = _Flight(roof_at=10)
    index = np.arange(len(flight.poses))
    rows = {row["k"]: row for row in localize.filter_steps(flight, [], index, 0, np.random.default_rng(1), particles=200,
                                                          motion="bias", gate_m=.07, gate_rel=.07)}
    truth = flight.poses[:, :2]
    assert rows[10]["gated"] and rows[11]["gated"]
    assert np.linalg.norm(rows[10]["fused"] - truth[10]) < .5 and np.linalg.norm(rows[20]["mean"] - truth[20]) < 1.


def test_a_flight_keeps_its_light_and_colour_while_noise_and_shadows_change_every_exposure():
    from intelligence.training.drone_urban.visual_fix.appearance import LEVELS, AppearanceViews, appearance_change
    flight = _Flight()
    poses = flight.poses.copy()
    poses[12:, 7] = 1
    changed = AppearanceViews(flight.views, poses, "strong", seed=3)
    a, b = changed[2].astype(int), changed[3].astype(int)
    assert changed[2].shape == flight.views[2].shape and (changed[2][..., 3] == flight.views[2][..., 3]).all()
    assert not np.array_equal(changed[2], flight.views[2]), "the view is changed"
    assert np.array_equal(changed[2], changed[2]), "the same exposure is changed the same way every time"
    assert not np.array_equal(a, b), "noise and shadows differ between exposures"
    mean = lambda v: v[..., :3].mean()
    assert abs(mean(changed[2]) - mean(changed[3])) < abs(mean(changed[2]) - mean(changed[13])) + 25, "one flight, one light"
    gentle = np.abs(appearance_change(flight.views[2], "weak", np.random.default_rng(0), np.random.default_rng(1)).astype(int)
                    - flight.views[2].astype(int))[..., :3].mean()
    hard = np.abs(appearance_change(flight.views[2], "strong", np.random.default_rng(0), np.random.default_rng(1)).astype(int)
                  - flight.views[2].astype(int))[..., :3].mean()
    assert gentle < hard and set(LEVELS) == {"weak", "medium", "strong"}
