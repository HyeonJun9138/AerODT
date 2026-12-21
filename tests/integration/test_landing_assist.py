"""Landing assist (ADR 20261123_uam_landing_assist): the deck, the sensors, the observation grid, the pad
judgement, training and verification, end to end on small runs."""
import json
import tempfile
from pathlib import Path

import numpy as np
import pytest

from intelligence.prediction.uam.landing_assist.cell_models import RuleCellModel
from intelligence.prediction.uam.landing_assist.guidance import (STALE_S, PadAreas, PadStatusFilter, advice, pad_status, sensing,
                                                         strong_evidence)
from intelligence.prediction.uam.landing_assist.mlp import Mlp
from intelligence.prediction.uam.landing_assist.observation_grid import FEATURES, GridSpec, ObservationGrid
from intelligence.prediction.uam.landing_assist.objects import ObjectTracker, clusters
from intelligence.prediction.uam.landing_assist.training import binary_metrics
from engine.simulation.landing_assist.approach import ApproachProfile
from engine.simulation.landing_assist.scenarios import SCENARIOS, build, random_scenario, scenario, with_conditions
from engine.simulation.landing_assist.sensors import Conditions, SensorRig, sweep
from engine.simulation.landing_assist.site import default_site
from solutions.aam.flight_simulation.landing_assist.episode import FRESH, OFF_DECK, Episode, EpisodeModels
from intelligence.prediction.uam.landing_assist import bev_net
from intelligence.prediction.uam.landing_assist.objects import class_votes, structure_height_map
from solutions.aam.flight_simulation.landing_assist.dataset import DatasetWriter, Evaluation, cell_samples, merge, write_split
from solutions.aam.flight_simulation.landing_assist.learning import ModelStore, find_trainer, train
from solutions.aam.flight_simulation.landing_assist.verification import evaluate, run_part, run_suite_parallel, summarise

SITE = default_site()
RIG = SensorRig.load()


def fly(spec_id, models=None, stride=1, conditions=None):
    spec = with_conditions(scenario(spec_id), conditions)
    episode = Episode(build(spec, SITE), SITE, RIG, models)
    return [frame for k, frame in enumerate(episode.frames()) if k % stride == 0]


def test_the_deck_is_laid_out_in_the_usual_proportions():
    pad = SITE.pad
    assert pad.tlof_radius_m == pytest.approx(.83 * 16 / 2)
    assert pad.fato_radius_m == pytest.approx(1.5 * 16 / 2)
    assert pad.safety_radius_m == pytest.approx(16.)
    assert {item.id for item in SITE.structures} >= {"rail_n", "pavilion", "lidar_pole", "windsock"}


def test_the_approach_decelerates_stops_over_the_pad_and_comes_down():
    approach = ApproachProfile()
    start, decision, descent = approach.pose(0), approach.pose(approach.decision_s), approach.pose(approach.descent_start_s + 3)
    assert start["x"] == pytest.approx(-400, abs=1) and start["z"] == pytest.approx(70, abs=1)
    assert decision["z"] == pytest.approx(approach.decision_height_m, abs=.2)
    assert abs(decision["x"]) < .5 and abs(decision["vx"]) < .3
    assert descent["z"] < approach.decision_height_m and descent["vz"] < -1
    landed = approach.pose(approach.duration_s)
    assert landed["grounded"] and landed["z"] == pytest.approx(0, abs=.05) and landed["phase"] == "landed"
    assert approach.duration_s > approach.touchdown_s > approach.descent_start_s > approach.decision_s


def test_wind_moves_the_vehicle_off_the_line_and_calm_does_not():
    calm, windy = ApproachProfile(wind_mps=0.), ApproachProfile(wind_mps=7., wind_phase=1.)
    t = windy.decision_s + 2
    assert abs(calm.pose(t)["y"]) < 1e-6
    assert max(abs(windy.pose(t + k)["y"]) for k in range(10)) > .3


def test_sensors_see_the_hazard_and_the_deck_and_not_through_a_fault():
    built = build(scenario("debris"), SITE)
    pose = built.approach.pose(built.approach.decision_s)
    rng = np.random.default_rng(0)
    sweeps, states = sweep(RIG, built.scene, pose, pose["t"], rng, Conditions(), SITE.pad)
    by_id = {item.sensor_id: item for item in sweeps}
    assert set(by_id) == {"nose_down", "belly", "left", "right", "vertiport_lidar"}
    belly = by_id["belly"]
    assert (belly.truth_ids == 1).any(), "the belly camera sees the debris on the pad"
    assert (belly.truth_ids == -1).any(), "and the deck round it"
    z = belly.points[:, 2]
    assert abs(np.median(z)) < .5 and z.min() > -SITE.pad.deck_height_m - .5, "the deck is at 0, the ground off its edge below it"
    faulty, _ = sweep(RIG, built.scene, pose, pose["t"], rng, Conditions(faults=("belly",)), SITE.pad)
    assert "belly" not in {item.sensor_id for item in faulty}
    lost, _ = sweep(RIG, built.scene, pose, pose["t"], rng, Conditions(link_lost=True), SITE.pad)
    assert "vertiport_lidar" not in {item.sensor_id for item in lost}
    assert {item.sensor_id for item in lost} >= {"belly", "nose_down"}


def test_fog_shortens_the_range_and_a_delay_delays_delivery():
    built = build(scenario("clear"), SITE)
    t = built.approach.decision_s - 3.
    pose = built.approach.pose(t)
    clear, _ = sweep(RIG, built.scene, pose, t, np.random.default_rng(1), Conditions(), SITE.pad)
    foggy, _ = sweep(RIG, built.scene, pose, t, np.random.default_rng(1), Conditions(fog=1.), SITE.pad)
    ranges = lambda sweeps: np.linalg.norm(next(item for item in sweeps if item.sensor_id == "nose_down").points
                                           - np.asarray(next(item for item in sweeps if item.sensor_id == "nose_down").origin), axis=1)
    assert ranges(foggy).max() <= .35 * 260 + 1 < ranges(clear).max()
    assert len(ranges(foggy)) < len(ranges(clear))
    late, _ = sweep(RIG, built.scene, pose, t, np.random.default_rng(1), Conditions(latency_s=.6), SITE.pad)
    assert all(item.delivered_s == pytest.approx(t + .6) for item in late if item.sensor_id != "vertiport_lidar")
    assert next(item for item in late if item.sensor_id == "vertiport_lidar").delivered_s == pytest.approx(t + .3)


def test_the_grid_keeps_what_was_seen_and_never_invents_what_was_not():
    grid = ObservationGrid(GridSpec(), frames=4, deck_bounds=SITE.pad.deck_bounds_m)
    assert not grid.seen().any()
    built = build(scenario("debris"), SITE)
    pose = built.approach.pose(built.approach.decision_s)
    sweeps, _ = sweep(RIG, built.scene, pose, pose["t"], np.random.default_rng(2), Conditions(), SITE.pad)
    grid.advance(pose["t"])
    for item in sweeps:
        grid.add(item, pose, RIG.envelope_radius_m)
    assert grid.seen().sum() > 200
    assert not grid.seen().all(), "the far corners of the grid were not looked at"
    features = grid.features(pose)
    assert features.shape == (GridSpec().count, len(FEATURES))
    assert np.isfinite(features).all()
    unseen = ~grid.seen()
    assert (features[unseen, FEATURES.index("frames_seen")] == 0).all()
    assert np.isinf(grid.age()[unseen]).all()


def test_the_rule_flags_raised_cells_and_ignores_the_flat_deck():
    rule = RuleCellModel()
    row = np.zeros((2, len(FEATURES)), np.float32)
    row[0, FEATURES.index("returns_log")] = np.log1p(12); row[0, FEATURES.index("frames_seen")] = .5
    row[0, FEATURES.index("persistence")] = 1.; row[0, FEATURES.index("elevated_share")] = .9; row[0, FEATURES.index("z_max")] = .6
    row[1, FEATURES.index("returns_log")] = np.log1p(12); row[1, FEATURES.index("frames_seen")] = .5
    row[1, FEATURES.index("z_max")] = .02
    assert rule.predict(row).tolist() == pytest.approx([.95, .05])


def test_clusters_group_connected_cells_and_the_tracker_keeps_numbers():
    mask = np.zeros(64 * 64, bool)
    for cell in (10 * 64 + 10, 10 * 64 + 11, 11 * 64 + 11, 40 * 64 + 40):
        mask[cell] = True
    groups = clusters(mask, 64)
    assert sorted(len(group) for group in groups) == [1, 3]
    tracker = ObjectTracker()
    first = tracker.update(0., [{"x": 3., "y": 2., "length_m": 1., "class": "person", "confidence": .9}])
    second = tracker.update(.2, [{"x": 3.2, "y": 2., "length_m": 1., "class": "person", "confidence": .9}])
    assert first[0]["track"] == second[0]["track"]
    assert second[0]["vx"] > 0
    other = tracker.update(.4, [{"x": 30., "y": 20., "length_m": 1., "class": "person", "confidence": .9}])
    assert other[0]["track"] != first[0]["track"]


def test_the_pad_status_needs_coverage_and_steadies_over_frames():
    grid = ObservationGrid(GridSpec(), frames=2, deck_bounds=SITE.pad.deck_bounds_m)
    areas = PadAreas(grid.centers, SITE.pad)
    probability = np.zeros(grid.spec.count, np.float32)
    seen = np.zeros(grid.spec.count, bool)
    fresh = np.zeros(grid.spec.count, bool)
    assert pad_status(areas, probability, fresh, seen)[0] == "unconfirmed"
    seen[:] = fresh[:] = True
    assert pad_status(areas, probability, fresh, seen)[0] == "clear"
    probability[areas.fato] = .9
    assert pad_status(areas, probability, fresh, seen)[0] == "occupied"
    steady = PadStatusFilter()
    assert [steady.update(s) for s in ("occupied", "clear", "occupied", "clear", "clear", "clear")] == \
        ["unconfirmed", "clear", "occupied", "occupied", "occupied", "clear"]
    assert advice("decision", "occupied") == "go_around" and advice("descent", "occupied") == "abort"
    assert advice("decision", "unconfirmed") == "hold" and advice("decision", "clear") == "land"


def test_an_empty_pad_is_cleared_and_a_hazard_is_found_before_the_decision():
    clear = fly("clear", stride=2)
    assert not any(frame["guidance"]["status"] == "clear" and frame["guidance"]["coverage"] < .95 for frame in clear), \
        "never clear on a pad that was not seen"
    decision = next(frame for frame in clear if frame["guidance"]["phase"] == "decision")
    assert decision["guidance"]["advice"] == "land"
    debris = fly("debris", stride=2)
    decision = next(frame for frame in debris if frame["guidance"]["phase"] == "decision")
    assert decision["truth"]["pad_occupied"]
    assert decision["guidance"]["status"] == "occupied" and decision["guidance"]["advice"] == "go_around"


def test_a_sensor_fault_is_shown_and_a_remembered_cell_is_marked_remembered():
    frames = fly("left_fault", stride=5)
    assert any(item["status"] == "fault" for item in frames[-1]["sensors"] if item["id"] == "left")
    assert any(a["text"].startswith("좌측") for frame in frames for a in frame["alerts"])
    state = frames[len(frames) // 2]["state"]
    assert set(np.unique(state)) >= {0, 1, 2, OFF_DECK} - {1} or FRESH in state


def test_the_mlp_learns_a_simple_rule_and_round_trips_through_a_file():
    rng = np.random.default_rng(0)
    x = rng.normal(size=(600, 3)).astype(np.float32)
    y = (x[:, 0] + .5 * x[:, 1] > 0).astype(np.float32)
    net = Mlp((3, 8, 1), seed=0)
    from intelligence.prediction.uam.landing_assist.mlp import Adam
    optimiser = Adam(net.weights, rate=1e-2)
    for _ in range(200):
        loss, grads = net.loss_and_grads(x, y)
        optimiser.apply(net.weights, grads)
    assert binary_metrics(net.forward(x), y)["accuracy"] > .95


def test_a_scenario_draws_the_same_objects_for_the_same_seed():
    a, b = random_scenario(7, SITE), random_scenario(7, SITE)
    assert a.describe() == b.describe()
    assert random_scenario(8, SITE).describe() != a.describe()


def test_every_named_scenario_builds_and_the_conditions_override_works():
    for spec in SCENARIOS:
        built = build(spec, SITE)
        assert built.scene.objects and built.approach.duration_s > 60
    changed = with_conditions(scenario("clear"), {"fog": 3, "faults": ["belly"], "link_lost": True})
    assert changed.conditions.fog == 1. and changed.conditions.faults == ("belly",) and changed.conditions.link_lost
    with pytest.raises(ValueError):
        scenario("no_such")


def test_training_runs_small_saves_a_model_that_loads_and_flies(tmp_path):
    store = ModelStore(tmp_path / "models/landing_assist")
    steps = []
    card = train(SITE, RIG, store, episodes=4, epochs=3, seed=5, progress=lambda stage, k, n, row: steps.append(stage),
                 workspace=tmp_path, deep=False)
    assert card["id"].startswith("la-") and {"data", "cells", "objects", "evaluate"} <= set(steps)
    assert card["metrics"]["cells"]["learned"]["count"] > 1000
    assert set(card["metrics"]["cells"]) == {"rule", "mlp", "learned"} and card["modes"]["cells"] == "cell"
    assert card["trainer"]["deep"] is False and card["metrics"]["generator"] is None
    assert not list((tmp_path / "models/landing_assist").glob("_staging-*")), "the staging folder is cleared away"
    assert [item["id"] for item in store.list()] == [card["id"]]
    pair = store.load(card["id"])
    frames = [f for k, f in enumerate(Episode(build(scenario("clear"), SITE), SITE, RIG, pair).frames()) if k % 8 == 0]
    assert frames and frames[-1]["guidance"]["phase"] in ("descent", "landed")
    with pytest.raises(ValueError):
        store.load("la-../../x")
    assert store.load("rule").cells.id == "rule"


def test_training_can_be_stopped():
    with tempfile.TemporaryDirectory() as folder:
        store = ModelStore(Path(folder) / "models/landing_assist")
        assert train(SITE, RIG, store, episodes=4, epochs=3, should_stop=lambda: True, workspace=Path(folder), deep=False) is None
        assert store.list() == []


def test_verification_checks_the_six_things_and_a_clear_pad_passes_the_decision():
    outcome = evaluate(Episode(build(scenario("clear"), SITE), SITE, RIG, EpisodeModels.rule()))
    assert set(outcome["checks"]) == {"detect", "false_alarm", "unknown", "position", "latency", "decision"}
    assert outcome["checks"]["unknown"]["passed"] is True
    assert outcome["checks"]["decision"]["passed"] is True and outcome["checks"]["decision"]["expected"] == "land"
    assert outcome["checks"]["decision"]["held_back"] is False, "it advised landing, it did not hold back"
    assert outcome["checks"]["detect"]["passed"] is None, "nothing to detect on an empty pad"
    hazard = evaluate(Episode(build(scenario("debris"), SITE), SITE, RIG, EpisodeModels.rule()))
    assert hazard["checks"]["decision"]["expected"] == "go_around"
    assert hazard["checks"]["latency"]["passed"] is True


# ---- the deck-wide networks and the generative one (bev_net.py)

def random_weights(layers, film=(), seed=0):
    rng = np.random.default_rng(seed)
    weights = {}
    for name, cin, cout, k, _ in layers:
        weights[name + ".w"] = (rng.standard_normal((cout, cin, k, k)) * (1.2 / np.sqrt(cin * k * k))).astype(np.float32)
        weights[name + ".b"] = np.zeros(cout, np.float32)
    for name, channels in film:
        weights[name + ".w"] = (rng.standard_normal((channels, 2 * bev_net.TIME_FREQUENCIES)) * .1).astype(np.float32)
        weights[name + ".b"] = np.zeros(channels, np.float32)
    return weights


def random_stack():
    bev = bev_net.BevNet(random_weights(bev_net.BEV_LAYERS), np.zeros(18, np.float32), np.ones(18, np.float32))
    flow = bev_net.SceneFlow(random_weights(bev_net.FLOW_LAYERS, bev_net.FLOW_FILM, seed=1), steps=2, samples=3)
    return EpisodeModels(RuleCellModel(), EpisodeModels.rule().objects, bev, flow, cell_mode="cell", class_mode="combined")


def test_the_numpy_convolution_is_the_sum_it_says_it_is():
    rng = np.random.default_rng(4)
    x = rng.standard_normal((2, 3, 6, 6)).astype(np.float32)
    w = rng.standard_normal((4, 3, 3, 3)).astype(np.float32)
    b = rng.standard_normal(4).astype(np.float32)
    padded = np.pad(x, ((0, 0), (0, 0), (1, 1), (1, 1)))
    for stride in (1, 2):
        got = bev_net.conv2d(x, w, b, stride)
        assert got.shape == (2, 4, 6 // stride, 6 // stride)
        for (n, o, i, j) in ((0, 0, 0, 0), (1, 3, 2, 1), (0, 2, 6 // stride - 1, 6 // stride - 1)):
            want = float(np.sum(padded[n, :, i * stride:i * stride + 3, j * stride:j * stride + 3] * w[o]) + b[o])
            assert got[n, o, i, j] == pytest.approx(want, rel=1e-4, abs=1e-4)
    one = bev_net.conv2d(x, w[:, :, :1, :1], b)
    assert one[1, 2, 3, 4] == pytest.approx(float(x[1, :, 3, 4] @ w[2, :, 0, 0] + b[2]), rel=1e-4, abs=1e-4)
    assert bev_net.upsample(x).shape == (2, 3, 12, 12) and bev_net.upsample(x)[0, 0, 1, 1] == x[0, 0, 0, 0]


def test_heights_are_coded_so_that_noise_near_the_deck_is_centimetres():
    h = np.array([0., .25, .5, 2., 5.])
    code = bev_net.encode_height(h)
    assert code[0] == -1 and code[2] == 0 and np.all(np.diff(code) > 0)
    assert bev_net.decode_height(code) == pytest.approx(h)
    assert bev_net.decode_height(np.array([-.8])) < .06, "a fifth of the way from empty is under six centimetres"
    assert bev_net.decode_height(np.array([5.])) < 10, "and nothing decodes to a tower"


def test_the_two_networks_answer_for_every_cell_and_describe_themselves():
    stack = random_stack()
    count = 64 * 64
    features = np.random.default_rng(0).random((count, 18)).astype(np.float32)
    flags = np.ones(count, bool)
    context = {"measured": flags, "fresh": flags, "seen": flags, "known": ~flags, "deck": flags,
               "radial": np.zeros(count, np.float32), "vehicle_height": 1., "vehicle_distance": np.zeros(count, np.float32)}
    probability, classes, height = stack.bev.predict(features, context)
    assert probability.shape == (count,) and classes.shape == (count, 5) and height.shape == (count,)
    assert np.all((probability >= 0) & (probability <= 1)) and classes.sum(axis=1) == pytest.approx(1, abs=1e-4)
    condition = stack.flow.condition({name: np.zeros(count, np.float32) for name in bev_net.FLOW_CONDITION})
    mean, share, spread = stack.flow.estimate(condition, np.random.default_rng(1))
    assert mean.shape == share.shape == spread.shape == (count,) and np.all(mean >= 0) and np.all((share >= 0) & (share <= 1))
    again = stack.flow.estimate(condition, np.random.default_rng(1))
    assert np.array_equal(mean, again[0]), "the same seed draws the same scene"
    described = bev_net.describe()
    assert described["bev"]["input"] == [26, 64, 64] and described["flow"]["input"] == [16, 64, 64]
    assert described["bev"]["parameters"] == bev_net.parameter_count(stack.bev.w)
    assert described["flow"]["parameters"] == bev_net.parameter_count(stack.flow.w)


def test_the_map_gives_each_cell_its_structures_height_and_cells_vote_on_a_kind():
    centers = ObservationGrid(GridSpec()).centers
    prior = structure_height_map(centers, SITE.describe()["structures"])
    assert prior.max() == pytest.approx(10.), "the lighting masts"
    assert prior[np.hypot(centers[:, 0], centers[:, 1]) < 10].max() == 0, "nothing of the map stands on the pad"
    votes = class_votes([[0, 1], [2]], np.array([[.7, .1, .1, .05, .05], [.6, .2, .1, .05, .05], [.1, .1, .1, .1, .6]], np.float32))
    assert votes.shape == (2, 5) and votes.sum(axis=1) == pytest.approx(1) and votes[0].argmax() == 0 and votes[1].argmax() == 4


def test_a_stack_with_both_networks_flies_and_marks_its_estimate_only_where_nothing_was_ever_seen():
    frames = [f for k, f in enumerate(Episode(build(scenario("crew_on_pad"), SITE), SITE, RIG, random_stack()).frames()) if k % 20 == 0]
    for frame in frames:
        shown = frame["generated_share"] > 0
        assert not (shown & (frame["state"] != 0)).any(), "only over cells no sensor has ever reached"
        assert not (shown & frame["known"]).any() and not (shown & (frame["state"] == OFF_DECK)).any()
        assert set(frame["ai"]["ms"]) == {"sensors", "grid", "cells", "objects", "generate"}
        assert frame["evidence"].shape == (4096,)
    assert frames[-1]["ai"]["cells_measured"] > 500


def test_the_landing_judgement_does_not_read_the_generative_estimate():
    plain = EpisodeModels.rule()
    drawn = random_stack()
    drawn.bev = None  # the same cells and kinds as the rule; only the estimate is added
    drawn.class_mode = "cluster"
    a = [f["guidance"] for k, f in enumerate(Episode(build(scenario("debris"), SITE), SITE, RIG, plain).frames()) if k % 10 == 0]
    b = [f["guidance"] for k, f in enumerate(Episode(build(scenario("debris"), SITE), SITE, RIG, drawn).frames()) if k % 10 == 0]
    assert [(g["status"], g["advice"], round(g["coverage"], 6)) for g in a] == [(g["status"], g["advice"], round(g["coverage"], 6)) for g in b]


def test_an_approach_is_written_whole_and_read_back_for_both_kinds_of_model(tmp_path):
    writer = DatasetWriter()
    for _ in Episode(build(random_scenario(41, SITE), SITE), SITE, RIG, EpisodeModels.rule(), seed=41, collect=writer).frames():
        pass
    count = writer.save(tmp_path / "ep_41.npz")
    with np.load(tmp_path / "ep_41.npz") as data:
        assert data["features"].shape == (count, 4096, 18) and data["features"].dtype == np.float16
        assert data["masks"].max() <= 7 and data["label_class"].min() >= -1 and data["label_class"].max() <= 4
        assert data["truth_height"].shape == (count, 4096) and data["prior_height"].shape == (4096,)
    assert 100 < count < 250, "a third of the frames, more of them near the deck"
    (x, y, w), (rows, classes) = cell_samples([tmp_path / "ep_41.npz"])
    assert x.shape[1] == 18 and len(x) == len(y) == len(w) and set(np.unique(w)) <= {1., 25.}
    assert rows.shape[1] == 10 and len(rows) == len(classes)
    for seed in (42, 43, 44):
        (tmp_path / f"ep_{seed}.npz").write_bytes((tmp_path / "ep_41.npz").read_bytes())
    split = write_split(tmp_path)
    assert split == {"train": ["ep_41.npz", "ep_42.npz", "ep_43.npz"], "held": ["ep_44.npz"]}


def test_an_evaluation_counts_each_way_of_judging_against_the_truth():
    counted = Evaluation()
    stack = random_stack()
    for k, _ in enumerate(Episode(build(scenario("cart_incursion"), SITE), SITE, RIG, stack, collect=counted).frames()):
        if k > 200:
            break
    result = merge([counted.result(), counted.result()])
    assert set(result["cells"]) == {"rule", "bev", "ensemble"}, "the per-cell model here is the rule itself"
    assert result["cells"]["rule"]["count"] == 2 * sum(counted.cells["rule"])
    assert {"rule", "cluster", "vote", "combined", "tracked"} <= set(result["objects"])
    assert set(result["generator"]) == {"generated_50", "generated_75", "generated_100", "height_error_m", "height_count"}
    assert result["generator"]["generated_100"]["count"] == result["generator"]["generated_50"]["count"]


def test_the_trainer_is_found_or_said_to_be_missing():
    found = find_trainer()
    assert found is None or Path(found).exists()


@pytest.mark.skipif(find_trainer() is None, reason="no environment with torch on this machine")
def test_the_whole_stack_trains_with_torch_and_its_numpy_forward_matches(tmp_path):
    store = ModelStore(tmp_path / "models/landing_assist")
    stages = []
    card = train(SITE, RIG, store, episodes=4, epochs=2, seed=9, progress=lambda stage, k, n, row: stages.append(stage), workspace=tmp_path)
    assert card["trainer"]["deep"] is True and {"bev", "flow"} <= set(stages)
    assert card["trainer"]["parity"]["bev"] < .02 and card["trainer"]["parity"]["flow"] < .02
    assert {"rule", "mlp", "bev", "ensemble", "learned"} == set(card["metrics"]["cells"])
    assert card["modes"]["generated_share"] in (.5, .75, 1.) and card["metrics"]["generator"]["generated"]["count"] > 0
    assert set(card["architecture"]) == {"bev", "flow", "cell", "object"}
    stack = store.load(card["id"])
    assert stack.bev is not None and stack.flow is not None and stack.cell_mode == card["modes"]["cells"]


def test_the_verification_set_is_flown_in_parts_and_put_back_in_order(tmp_path):
    store = ModelStore(tmp_path / "models/landing_assist")
    rows = run_part(SITE, RIG, store, [("debris", "rule"), ("clear", "rule")])
    assert [row["scenario"] for row in rows] == ["debris", "clear"] and all(row["model"] == "rule" for row in rows)
    result = summarise(rows, {"rule": "규칙"})
    assert [row["scenario"] for row in result["rows"]] == ["clear", "debris"], "in the scenarios' own order"
    assert result["rows"][0]["model_label"] == "규칙" and result["summary"]["rule"]["episodes"] == 2
    assert result["summary"]["rule"]["checks"]["unknown"] == {"passed": 2, "failed": 0, "skipped": 0}


def test_the_whole_set_runs_in_several_processes_and_can_be_stopped(tmp_path):
    steps = []
    result = run_suite_parallel(tmp_path, {"rule": "규칙"}, progress=lambda stage, k, n, row: steps.append((stage, k, n)))
    assert len(result["rows"]) == len(SCENARIOS) and result["summary"]["rule"]["episodes"] == len(SCENARIOS)
    assert steps[-1] == ("verify", len(SCENARIOS), len(SCENARIOS))
    assert [row["scenario"] for row in result["rows"]] == [spec.id for spec in SCENARIOS]
    assert run_suite_parallel(tmp_path, {"rule": "규칙"}, should_stop=lambda: True) is None


# ---- what counts as evidence (guidance.py): clutter, close looks, old memories

def test_clutter_is_raised_returns_that_do_not_come_back_round_the_vehicle():
    centers = ObservationGrid(GridSpec()).centers
    pose = {"x": 0., "y": 0., "z": 2.}
    near = np.hypot(centers[:, 0], centers[:, 1]) <= 14
    measured = np.ones(len(centers), bool)
    known = np.zeros(len(centers), bool)
    quiet = sensing(centers, pose, measured, known, np.zeros(len(centers)), np.zeros(len(centers)))
    assert quiet == {"clutter": 0., "degraded": False}
    raised = np.zeros(len(centers)); raised[np.flatnonzero(near)[::8]] = 1.     # one cell in eight round the vehicle
    dusty = sensing(centers, pose, measured, known, np.full(len(centers), .3), raised)
    assert dusty["degraded"] and dusty["clutter"] == pytest.approx(.125, abs=.01)
    solid = sensing(centers, pose, measured, known, np.full(len(centers), .9), raised)
    assert not solid["degraded"], "raised returns that keep coming back are things, not clutter"
    far = np.zeros(len(centers)); far[~near] = 1.
    assert not sensing(centers, pose, measured, known, np.full(len(centers), .3), far)["degraded"], "only round the vehicle"


def test_in_clutter_only_what_was_found_before_or_is_plainly_there_counts():
    measured = np.array([True, True, True, True, False])
    returns = np.array([20., 20., 1.5, 20., 0.])
    persistence = np.array([.9, .9, .9, .4, 0.])
    raised = np.array([.6, .05, .7, .6, 0.])
    confirmed = np.zeros(5, bool)
    strong = strong_evidence(measured, returns, persistence, raised, confirmed)
    assert strong.tolist() == [True, False, False, False, True], \
        "plenty of returns, many raised, again and again; or not measured at all (it keeps what was found)"
    confirmed[1] = True
    assert strong_evidence(measured, returns, persistence, raised, confirmed)[1], "what was found in a clear view is still believed"


def test_the_pad_is_unconfirmed_when_all_that_speaks_of_an_obstacle_is_weak_or_old():
    grid = ObservationGrid(GridSpec(), frames=2, deck_bounds=SITE.pad.deck_bounds_m)
    areas = PadAreas(grid.centers, SITE.pad)
    count = grid.spec.count
    seen = fresh = np.ones(count, bool)
    probability = np.zeros(count, np.float32)
    cell = int(np.flatnonzero(areas.tlof)[0])
    probability[cell] = .9
    age = np.zeros(count)
    assert pad_status(areas, probability, fresh, seen, age=age)[0] == "occupied"
    assert pad_status(areas, probability, fresh, seen, strong=np.zeros(count, bool), age=age)[0] == "unconfirmed", "weak in clutter"
    strong = np.zeros(count, bool); strong[cell] = True
    assert pad_status(areas, probability, fresh, seen, strong=strong, age=age)[0] == "occupied"
    age[cell] = STALE_S + 1
    assert pad_status(areas, probability, fresh, seen, age=age)[0] == "unconfirmed", "an obstacle not seen again is a memory"
    other = int(np.flatnonzero(areas.tlof)[5]); probability[other] = .9
    assert pad_status(areas, probability, fresh, seen, age=age)[0] == "occupied", "a fresh one still counts"


def test_a_close_look_is_several_returns_in_a_frame():
    grid = ObservationGrid(GridSpec(), frames=3)
    from engine.contracts.landing_assist import SensorSweep
    points = np.array([[.5, .5, 0.]] * 4 + [[5.5, .5, 0.]], np.float32)
    grid.advance(0.)
    grid.add(SensorSweep("belly", 0., 0., (0., 0., 30.), points, None))
    k_close, _ = grid.spec.index(np.array([.5]), np.array([.5]))
    k_brushed, _ = grid.spec.index(np.array([5.5]), np.array([.5]))
    assert grid.dense(1)[k_close[0]] and not grid.dense(1)[k_brushed[0]]
    assert grid.returns_now()[k_close[0]] == 4 and grid.returns_now()[k_brushed[0]] == 1
    grid.advance(.2)
    assert not grid.dense(1)[k_close[0]] and grid.dense(2)[k_close[0]], "it was looked at closely a frame ago"
    assert grid.returns_now()[k_close[0]] == 0
