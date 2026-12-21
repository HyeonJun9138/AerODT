"""The KP-2A's fitted lining (kp2a_cabin_liner.py): one skin inside the structure, cut out for the glazing, split at
the doors, with the cabin kit's rear wall gone and the wing's underside no longer the ceiling."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import kp2a_cabin_liner as liner  # noqa: E402
from glb_scene import cast, read_glb, triangles  # noqa: E402

ASSET = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian/kp2a'
META = json.loads((ASSET / 'asset.json').read_text(encoding='utf-8'))
PIECES = ('KP2A_cabin_liner_fixed', 'KP2A_cabin_liner_door_right', 'KP2A_cabin_liner_door_left')
GLASS = 'MI_Glass_Windshield_Tinted'


@pytest.fixture(scope='module')
def refined():
    return read_glb(ASSET / 'flight_kp2a_refined_model.glb')


@pytest.fixture(scope='module')
def lining(refined):
    return triangles(*refined, lambda node, material: node in PIECES)


def test_windshield_lips_follow_the_glass_as_seen_from_the_pilot(lining):
    # Intersect the actual triangles with vertical planes through the design eye.
    # The nearest angular edge was jumping to the next 25-mm station as the view
    # crossed a cell. Check the header and both exposed lower sills. Since the
    # true size (2026-12-14) the cockpit camera is the full-size pilot's eye; the
    # lining was fitted from the layout's design eye, kept in the cockpit module.
    front = lining - np.asarray(META['cockpit']['cockpit_module']['layout_eye'])
    front = front[front[:, :, 0].min(axis=1) > .12]
    for first, last, upper in ((-.52, .52, True), (-1.38, -.91, False), (.91, 1.38, False)):
        side = front[(front[:, :, 1].min(axis=1) > .13) if upper else (front[:, :, 1].max(axis=1) < -.1)]
        silhouette = []
        for slope in np.arange(first, last, .0025):
            offset = side[:, :, 2] - slope * side[:, :, 0]
            a, b = np.nonzero(offset * np.roll(offset, -1, axis=1) < 0)
            c = (b + 1) % 3
            t = offset[a, b] / (offset[a, b] - offset[a, c])
            edge = side[a, b] + t[:, None] * (side[a, c] - side[a, b])
            pitch = np.arctan2(edge[:, 1], edge[:, 0])
            silhouette.append(np.min(pitch) if upper else np.max(pitch))
        assert np.max(np.abs(np.diff(silhouette))) < np.radians(.13)


@pytest.fixture(scope='module')
def structure(refined):
    return triangles(*refined, lambda node, material: material != GLASS and (
        any(key in node for key in liner.STRUCTURE) or node in liner.STATIC_EXTRA or node in liner.DOORS))


def parent_of(doc, name):
    index = next(i for i, node in enumerate(doc['nodes']) if node.get('name') == name)
    return next(node.get('name') for node in doc['nodes'] if index in node.get('children', []))


def test_the_lining_is_recorded_and_hangs_where_it_moves(refined):
    doc, _ = refined
    record = META['flight_visual']['cabin_liner']
    assert record['version'] == liner.VERSION
    assert parent_of(doc, 'KP2A_cabin_liner_fixed') == liner.CABIN
    assert parent_of(doc, liner.BULKHEAD) == liner.CABIN
    # A door's lining is the door's: it opens with it.
    assert parent_of(doc, 'KP2A_cabin_liner_door_right') == 'KP2A_door_panel_right'
    assert parent_of(doc, 'KP2A_cabin_liner_door_left') == 'KP2A_door_panel_left'
    for name in PIECES:                       # cloth above the waist, moulded panel below, the strip between
        assert set(record['pieces'][name]['by_finish']) == {liner.UPPER, liner.LOWER, liner.STRIP}
        assert record['pieces'][name]['triangles'] > 500


def test_the_lining_stands_inside_the_structure_and_close_to_it(lining, structure):
    """From the cabin's middle line the lining is met before the structure and nowhere far in front of it. Its edge
    alone goes further out: tucked into the frame it ends at, and behind a window's frame trim where there is one."""
    rng = np.random.default_rng(7)
    centres = lining[rng.choice(len(lining), 1500, replace=False)].mean(axis=1)
    gaps = []
    for c in centres:
        origin = np.array([c[0], liner.AXIS_Y, 0.0])
        distance = np.linalg.norm(c - origin)
        gaps.append(cast(structure, origin, (c - origin) / distance) - distance)
    gaps = np.array(gaps)
    assert gaps.min() > -liner.FRAME_LIP, 'the lining comes through the structure'
    assert (gaps < -(liner.SEAL + 0.004)).mean() < 0.01, 'more than its edge is outside the structure'
    assert np.median(gaps) < 0.06 and np.percentile(gaps, 98) < 0.20, 'the lining stands far inside the structure'


def test_no_lining_lies_across_the_glazing(refined, lining):
    doc, blob = refined
    glass = triangles(doc, blob, lambda node, material: material == GLASS)
    centres = glass.mean(axis=1)
    centres = centres[(centres[:, 0] > liner.AFT + 0.1) & (centres[:, 0] < liner.FORWARD - 0.3)]
    rng = np.random.default_rng(11)
    frames = triangles(doc, blob, lambda node, material: material != GLASS and (
        any(key in node for key in liner.STRUCTURE) or node in liner.DOORS))
    seen = 0
    for c in centres[rng.choice(len(centres), 240, replace=False)]:
        origin = np.array([c[0], liner.AXIS_Y, 0.0])
        distance = np.linalg.norm(c - origin)
        direction = (c - origin) / distance
        if cast(frames, origin, direction) < distance - 1e-3:
            continue                         # glass that laps behind its own frame: not seen from the cabin
        seen += 1
        assert cast(lining, origin, direction) > distance - 0.012, c
    assert seen > 150


def test_the_ceiling_is_the_lining_and_not_the_wing(refined, lining):
    """Before, the wing's underside came down through the ceiling panel: the middle of the ceiling was white paint."""
    doc, blob = refined
    rest = triangles(doc, blob, lambda node, material: node not in PIECES and material != GLASS
                     and not node.startswith(('Cabin_', 'KP2A_cabin_ceiling_lamps')))
    rest = rest[(rest[:, :, 1].max(axis=1) > 1.3) & (np.abs(rest[:, :, 2]).min(axis=1) < 0.5)]
    up = np.array([0.0, 1.0, 0.0])
    for x in (-0.4, 0.0, 0.5, 1.0, 1.4):
        for z in (-0.25, 0.0, 0.25):
            origin = np.array([x, 1.2, z])
            assert cast(lining, origin, up) < cast(rest, origin, up) - 1e-4, (x, z)


def test_the_kits_rear_wall_is_gone_and_the_cabin_runs_to_the_bulkhead(refined):
    doc, blob = refined
    wall = (liner.OLD_LINER, liner.OLD_PANEL, *liner.REAR_WALL_FITTINGS)
    old = triangles(doc, blob, lambda node, material: node == liner.OLD_CABIN and material in wall)
    assert len(old) and old.mean(axis=1)[:, 0].min() >= liner.REAR_WALL
    solid = triangles(doc, blob, lambda node, material: material != GLASS)
    solid = solid[(np.abs(solid[:, :, 2]).min(axis=1) < 0.2) & (solid[:, :, 0].min(axis=1) < 0.5)]
    reach = cast(solid, np.array([0.4, 1.15, 0.0]), np.array([-1.0, 0.0, 0.0]))
    assert 0.4 - reach == pytest.approx(liner.AFT, abs=0.02), 'something stands between the second row and the aft bulkhead'


def test_the_bulkhead_is_cut_to_the_linings_own_section(refined, lining):
    doc, blob = refined
    wall = triangles(doc, blob, lambda node, material: node == liner.BULKHEAD)
    assert np.allclose(wall[:, :, 0], liner.AFT, atol=1e-5)
    end = lining[lining[:, :, 0].min(axis=1) < liner.AFT + 1e-5].reshape(-1, 3)
    end = end[(end[:, 0] < liner.AFT + 1e-5) & (end[:, 1] > liner.LOWEST + 0.05)]
    assert len(end) > 100
    # Every point of the lining's aft edge lies on the wall (taken 5 mm toward the middle: the wall's foot is in rows).
    middle = np.array([liner.AFT, end[:, 1].mean(), 0.0])
    end = end + (middle - end) / np.linalg.norm(middle - end, axis=1, keepdims=True) * 0.005
    flat = wall[:, :, 1:]
    for point in end[::7]:
        v0, v1, v2 = flat[:, 0], flat[:, 1], flat[:, 2]
        d = (v1[:, 0] - v0[:, 0]) * (v2[:, 1] - v0[:, 1]) - (v2[:, 0] - v0[:, 0]) * (v1[:, 1] - v0[:, 1])
        ok = np.abs(d) > 1e-12
        a = ((point[1] - v0[:, 0]) * (v2[:, 1] - v0[:, 1]) - (v2[:, 0] - v0[:, 0]) * (point[2] - v0[:, 1])) / np.where(ok, d, 1)
        b = ((v1[:, 0] - v0[:, 0]) * (point[2] - v0[:, 1]) - (point[1] - v0[:, 0]) * (v1[:, 1] - v0[:, 1])) / np.where(ok, d, 1)
        assert (ok & (a >= -1e-6) & (b >= -1e-6) & (a + b <= 1 + 1e-6)).any(), point


def test_newly_generated_lips_face_the_glazing_on_both_halves_of_the_fold(refined):
    structure=liner.Structure(*refined)
    p,_,f,_=liner.tessellate(structure,*liner.measure(structure),liner.BODY)
    tri=p[f]
    c=tri.mean(axis=1)
    normal=np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0])
    normal/=np.linalg.norm(normal,axis=1,keepdims=True)
    lip=(abs(c[:,2])<.23)&(c[:,0]>2.35)&(abs(normal[:,0])>.92)
    assert np.count_nonzero(lip)>70
    assert (normal[lip,0]>0).all(), 'one triangle of each lip faced into the cabin'
