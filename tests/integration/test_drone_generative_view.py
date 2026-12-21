"""The generative view's tooling (intelligence/training/drone_urban/generative_view_*.py): what the network is told and taught.

These need PyTorch, which the web environment does not have: run them with the training environment's Python
(data/workspace/environment/urban_training). Elsewhere they are skipped.
"""
import math

import numpy as np
import pytest

torch = pytest.importorskip("torch")

from intelligence.training.drone_urban import generative_view_model as network  # noqa: E402
from intelligence.training.drone_urban.generative_view_model import GenerativeView, draw  # noqa: E402
from intelligence.training.drone_urban.generative_view_precompute import motion  # noqa: E402
from intelligence.training.drone_urban.generative_view_training import along, answer, flow_times, pooled, weighted  # noqa: E402


def pose(north, east, heading, height=7., pitch=0., roll=0.):
    return dict(pose=dict(north_m=north, east_m=east, altitude_m=height, heading_deg=heading, pitch_deg=pitch, roll_deg=roll))


def test_motion_is_told_in_the_aircraft_s_own_axes():
    # Heading east: one metre east is forward, one metre north is to the left. A turn to the right is positive.
    rows = [pose(0, 0, 90), pose(0, 1, 90), pose(1, 1, 100, height=8, pitch=-3, roll=2), pose(1, 1, 350), pose(1, 1, 10)]
    moved = motion(rows)
    assert moved.shape == (5, 7) and moved.dtype == np.float32
    assert moved[0, :4].tolist() == [0, 0, 0, 0]
    assert moved[1, :4] == pytest.approx([1, 0, 0, 0], abs=1e-6)
    assert moved[2, :4] == pytest.approx([0, 1, 1, 10], abs=1e-6)
    assert moved[2, 4:] == pytest.approx([-3, 2, 8])
    assert moved[4, 3] == pytest.approx(20), "a turn through north is the short way round"


def test_the_flights_differ_in_traffic_and_the_held_out_ones_share_no_moment():
    pytest.importorskip("playwright")
    from intelligence.training.drone_urban.generative_view_capture import plan, wander
    runs = plan()
    assert len(runs) == 27 and len({run["name"] for run in runs}) == 27
    train = [run for run in runs if run["split"] == "train"]
    test = [run for run in runs if run["split"] == "test"]
    assert len(train) == 24 and len(test) == 3
    assert len({run["traffic_shift_s"] for run in runs}) == 27, "every flight has traffic of its own moment"
    # A lap is about 106 s: no held-out flight overlaps the traffic of a training flight.
    assert min(abs(a["traffic_shift_s"] - b["traffic_shift_s"]) for a in test for b in train) > 110
    assert {run["lighting"] for run in train} == {"day", "overcast", "dusk"}
    assert wander(None)(12.3) == (0., 0., 0.)
    drift = wander(1002)
    assert drift(5.) == wander(1002)(5.), "a flight wanders the same way every time it is recorded"
    assert all(abs(left) <= 1.5 and abs(up) <= .8 and abs(turn) <= 6 for left, up, turn in map(drift, np.arange(0, 110, .5)))


def test_lens_tokens_are_averaged_cell_by_cell():
    tokens = torch.arange(2 * 3 * 16 * 2, dtype=torch.float16).reshape(2, 3, 16, 2)
    assert pooled(tokens, 1) is tokens
    small = pooled(tokens, 2)
    assert small.shape == (2, 3, 4, 2)
    # The first cell of the first lens is the mean of the tokens at (0,0), (0,1), (1,0), (1,1) of its 4 by 4 grid.
    assert small[0, 0, 0].tolist() == tokens[0, 0, [0, 1, 4, 5]].float().mean(0).tolist()


def tiny(**more):
    torch.manual_seed(3)
    return GenerativeView("S", latent=(4, 6), lens_tokens=4, lenses=2, feature_width=8, **more)


def inputs(model, batch=2, held=2, drawn=3):
    z = torch.randn(batch, held + drawn, 4, 4, 6)
    t = torch.rand(batch, held + drawn)
    features = torch.randn(batch, drawn, 2, 4, 8)
    moved = torch.randn(batch, held + drawn, 7)
    return z, t, features, moved


def test_the_network_starts_from_nothing_and_answers_frame_by_frame():
    model = tiny()
    z, t, features, moved = inputs(model)
    out = model(z, t, t, features, moved)
    assert out.shape == z.shape
    assert not out.any(), "its last layer starts at zero: the first answer is no velocity at all"
    assert model.pictures(model.patches(z)).equal(z)


def test_a_drawn_frame_follows_its_own_lenses():
    model = tiny()
    for parameter in model.parameters():  # leave the zero start, as training does
        if not parameter.any():
            torch.nn.init.normal_(parameter, std=.05)
    z, t, features, moved = inputs(model)
    base = model(z, t, t, features, moved)
    other = features.clone()
    other[:, -1] = torch.randn_like(other[:, -1])  # (a constant added to a token is normalised away on entry)
    changed = model(z, t, t, other, moved)
    assert not torch.allclose(base[:, -1], changed[:, -1], atol=1e-5), "what the lenses show changes the frame"


def test_drawing_steps_from_noise_to_the_picture():
    class Still(torch.nn.Module):
        """A field whose velocity is the same everywhere: the picture is the noise less that velocity."""
        def forward(self, z, t, r, features, motion):
            self.asked = (t.clone(), r.clone())
            return torch.full_like(z, .5)

    field, context = Still(), torch.zeros(1, 2, 4, 4, 6)
    noise = torch.randn(1, 3, 4, 4, 6)
    features, moved, clean = torch.zeros(1, 3, 2, 4, 8), torch.zeros(1, 5, 7), torch.zeros(1, 2)
    once = draw(field, context, clean, features, moved, steps=1, mean=True, noise=noise)
    assert torch.allclose(once, noise - .5)
    assert field.asked[0][0].tolist() == [0, 0, 1, 1, 1] and field.asked[1][0].tolist() == [0, 0, 0, 0, 0]
    many = draw(field, context, clean, features, moved, steps=4, mean=False, noise=noise)
    assert torch.allclose(many, noise - .5, atol=1e-6)
    assert field.asked[1][0, 2:].tolist() == field.asked[0][0, 2:].tolist(), "flow matching asks for the velocity at t"


def test_the_derivative_along_the_path_matches_a_small_step():
    model = tiny().double()
    for parameter in model.parameters():
        if not parameter.any():
            torch.nn.init.normal_(parameter, std=.05)
    z, _, features, moved = inputs(model)
    z, features, moved = z.double(), features.double(), moved.double()
    context, x = z[:, :2], z[:, 2:]
    t, r = torch.tensor([.7, .4], dtype=torch.float64), torch.tensor([.2, .1], dtype=torch.float64)
    v = torch.randn_like(x)
    function = answer(model, context, torch.zeros(2, 2, dtype=torch.float64), features, moved)
    slope = along(function, x, r, t, v)
    assert network.ATTENTION["fused"], "the fused kernel is back on afterwards"
    # The time code turns up to a thousand radians in a unit of time, so the step is small and the answer is large.
    step = 1e-6
    with torch.no_grad():
        numeric = (function(x + step * v, r, t + step) - function(x - step * v, r, t - step)) / (2 * step)
    assert float(numeric.abs().mean()) > 1
    assert torch.allclose(slope.double(), numeric, atol=2e-2, rtol=1e-3)


def test_times_and_weights_of_the_mean_velocity():
    torch.manual_seed(0)
    t, r = flow_times(4000, .25, "cpu")
    assert bool((t >= r).all()) and 0 < float(t.min()) and float(t.max()) < 1
    assert float((t > r).float().mean()) == pytest.approx(.25, abs=.03)
    same_t, same_r = flow_times(100, 0., "cpu")
    assert bool((same_t == same_r).all()), "flow matching: every sample asks for the velocity at t"
    error = torch.tensor([[2., 2.], [.1, .1]])
    assert float(weighted(error, 0.)) == pytest.approx((4 + .01) / 2)
    # With power 1 every sample counts about the same, however large its error.
    assert float(weighted(error, 1.)) == pytest.approx((4 / 4.001 + .01 / .011) / 2)
