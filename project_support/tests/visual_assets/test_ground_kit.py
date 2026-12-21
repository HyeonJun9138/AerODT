"""The kit the MUM-T ground display models are built from: bevelled solids keep their size and
face outward, turned parts close round their axis, a track closes round its wheels, baked
shading darkens what crowds the ground, seamless paint wraps at its edges, and stencilled
numbers read from outside the face they are on."""
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
import ground_kit as K  # noqa: E402


def gathered(parts):
    """Points, normals and outward-wound triangles of surfaces, as glTF gets them."""
    mesh = K.KitMesh()
    mesh.add("x", *K.flat(parts))
    (_, P, N, _, _, I), = list(mesh.primitives())
    return P, N, I


def volume(P, I):
    return float(np.sum(np.einsum("ij,ij->i", P[I[:, 0]], np.cross(P[I[:, 1]], P[I[:, 2]])))) / 6


def test_a_rounded_box_keeps_its_size_and_faces_outward():
    P, N, I = gathered(K.rbox((-1.0, 0.0, -0.5), (1.0, 0.8, 0.5), 0.05, seg=2))
    assert P.min(axis=0) == pytest.approx((-1.0, 0.0, -0.5), abs=1e-9)
    assert P.max(axis=0) == pytest.approx((1.0, 0.8, 0.5), abs=1e-9)
    assert np.allclose(np.linalg.norm(N, axis=1), 1.0)
    assert np.all(np.sum(N * (P - (0.0, 0.4, 0.0)), axis=1) > 0)
    top = np.abs(P[:, 1] - 0.8) < 1e-9
    assert np.allclose(N[top], (0.0, 1.0, 0.0)), "the flat top stays flat up to its bevel"
    full = 2.0 * 0.8 * 1.0
    assert full * 0.99 < volume(P, I) < full


def test_a_slab_from_an_outline_is_closed_and_faces_outward():
    outline = [(0.0, 0.0), (2.0, 0.0), (2.0, 1.0), (1.4, 1.5), (0.0, 1.5)]
    P, N, I = gathered(K.rslab(outline, -0.6, 0.6, 0.04, seg=2))
    assert P.min(axis=0) == pytest.approx((0.0, 0.0, -0.6), abs=1e-6)
    assert P.max(axis=0) == pytest.approx((2.0, 1.5, 0.6), abs=1e-6)
    assert np.mean(np.sum(N * (P - (1.0, 0.7, 0.0)), axis=1) > 0) > 0.99
    assert volume(P, I) == pytest.approx(2.85 * 1.2, rel=0.01)


def test_turned_parts_close_round_their_axis_and_face_outward():
    P, N, I = gathered(K.cylinder((0.0, 0.0, 0.0), (1.0, 0.0, 0.0), 0.3, seg=32, bevel=0.03))
    side = (P[:, 0] > 0.1) & (P[:, 0] < 0.9)
    radial = P[side][:, 1:] / np.linalg.norm(P[side][:, 1:], axis=1, keepdims=True)
    assert np.all(np.sum(N[side][:, 1:] * radial, axis=1) > 0.99)
    cap = (P[:, 0] < 1e-9) & (np.linalg.norm(P[:, 1:], axis=1) < 0.3 - 0.03 * 1.05)
    assert cap.sum() > 10 and np.allclose(N[cap], (-1.0, 0.0, 0.0)), "the end face stays flat inside its fillet"
    assert volume(P, I) == pytest.approx(math.pi * 0.3 ** 2 * 1.0, rel=0.03)


def test_a_track_closes_round_its_wheels():
    wheels = [(x, 0.33, 0.3) for x in np.linspace(-1.4, 1.4, 5)]
    circles = [(-2.0, 0.6, 0.3), (2.0, 0.55, 0.27)] + wheels
    ends, total = K.track_path(circles, pitch=0.15, sag=0.04)
    gaps = np.linalg.norm(np.roll(ends, -1, axis=0) - ends, axis=1)
    assert gaps.max() < 0.15 * 1.08 and gaps.min() > 0.15 * 0.85
    assert len(ends) * 0.15 == pytest.approx(total, rel=0.02)
    assert ends[:, 1].min() == pytest.approx(0.03, abs=1e-3), "the bottom run lies under the road wheels"
    for cx, cy, r in circles:
        assert np.all(np.hypot(ends[:, 0] - cx, ends[:, 1] - cy) > r - 0.02)


def test_shading_darkens_what_crowds_the_ground():
    box = K.rbox((-0.5, 0.0, -0.5), (0.5, 1.0, 0.5), 0.0, step=0.1)
    K.bake_ao(box, ground=0.0)
    P = np.concatenate([s.P for s in box])
    N = np.concatenate([s.N for s in box])
    C = np.concatenate([s.C for s in box])
    side = np.abs(N[:, 0] - 1.0) < 1e-6
    low, high = side & (P[:, 1] < 0.15), side & (P[:, 1] > 0.85)
    assert C[low, 0].mean() < C[high, 0].mean() - 0.1
    again = K.rbox((-0.5, 0.0, -0.5), (0.5, 1.0, 0.5), 0.0, step=0.1)
    K.bake_ao(again, ground=0.0)
    assert np.array_equal(np.concatenate([s.C for s in again]), C), "the same bake gives the same shading"


def test_paint_wraps_without_a_seam():
    t = K.Tile(128, (0.5, 0.5, 0.5), seed=3, metres=1.0)
    f = t.field(0.15)
    for axis in (0, 1):
        inside = np.abs(np.diff(f, axis=axis)).mean()
        across = np.abs(np.take(f, 0, axis=axis) - np.take(f, -1, axis=axis)).mean()
        assert across < 2 * inside


def test_stencilled_numbers_read_from_outside():
    quads = K.stencil("214", (0.0, 1.0, 1.0), (0.0, 0.0, 1.0), height=0.2)["decal"]
    assert len(quads) == 3
    xs = [q.P[:, 0].mean() for q in quads]
    assert xs == sorted(xs), "seen from +Z, the reader's right is +X"
    assert all(np.all((q.UV >= 0) & (q.UV <= 1)) for q in quads)
    assert all(np.all(q.P[:, 2] > 1.0) for q in quads), "lifted off the face"
