"""The KP-2A cockpit (build_kp2a_cockpit.py): laid out from the pilot's eye, inside the
airframe, its displays seen square and unobstructed, its inceptors and switches in reach,
and published as built."""
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import build_kp2a_cockpit as tool  # noqa: E402
from glb_scene import cast, read_glb, triangles  # noqa: E402

META = json.loads((tool.ASSET / 'asset.json').read_text(encoding='utf-8'))
COCKPIT = META['cockpit']
M = tool.SCALE  # metres per file unit
SHARED = COCKPIT['cockpit_module']['version'] >= 'kp2a_cockpit_20261229'      # the shared module (fit_kp2a_cockpit.py)


@pytest.fixture(scope='module')
def refined():
    return read_glb(tool.REFINED)


@pytest.fixture(scope='module')
def envelope(refined):
    return tool.Envelope(*refined)


@pytest.fixture(scope='module')
def flight():
    doc, blob = read_glb(tool.BATCHED)
    return doc, blob


def test_the_published_record_is_this_tool_s_cockpit(envelope):
    if SHARED:
        import fit_kp2a_cockpit
        screens, controls, module = fit_kp2a_cockpit.record()
        assert COCKPIT['screens'] == screens and COCKPIT['controls'] == controls
        assert {**COCKPIT['cockpit_module'], **module} == COCKPIT['cockpit_module']
        return
    g, _ = tool.build_cockpit(envelope)
    assert hashlib.sha256(g.bytes()).hexdigest() == COCKPIT['cockpit_module']['cockpit_sha256'], \
        'run build_kp2a_cockpit.py after changing it'
    screens, controls, module = tool.cockpit_record()
    assert COCKPIT['screens'] == screens and COCKPIT['controls'] == controls
    for key in ('lower_display', 'standby_display'):
        assert COCKPIT['cockpit_module'][key] == module[key]
    flight = (tool.ASSET / META['flight_visual']['path']).read_bytes()
    assert hashlib.sha256(flight).hexdigest() == META['flight_visual']['sha256']


def test_the_flight_model_carries_the_cockpit_and_not_the_old_panel(flight):
    doc, _ = flight
    names = {n.get('name') for n in doc['nodes']}
    assert 'Cockpit_KP2A' in names
    root = next(n for n in doc['nodes'] if n.get('name') == 'Cockpit_KP2A')
    assert root['extras']['aerodt_cockpit'] == COCKPIT['cockpit_module']['version']
    for node in doc['nodes']:
        if node.get('name') in tool.OLD_PARTS:
            assert 'mesh' not in node, node['name']


def test_the_kit_panel_is_rebuilt_where_it_was_built_and_taken_out():
    # The cabin kit (build_detailed_cabins.py) builds its panel round cockpit_module.kit_screens, not round this module's
    # displays, which stand PANEL_RAISE higher (2026-12-14); strip_old_cockpit takes that panel out with OLD_DASH_BOX.
    import build_detailed_cabins
    assert COCKPIT['cockpit_module']['kit_screens'] == tool.KIT_SCREENS
    assert build_detailed_cabins.kit_screens(META) == tool.KIT_SCREENS
    lo, hi = (np.array(b) for b in tool.OLD_DASH_BOX)
    for s in tool.KIT_SCREENS:
        for b in (-.5, .5):
            for a in (-.5, .5):
                corner = np.array(s['center']) + b * s['width'] * np.array(s['right']) + a * s['height'] * np.array(s['up'])
                assert np.all(corner > lo) and np.all(corner < hi), (s['id'], corner)


def test_lower_display_is_recessed_with_fascia_around_all_four_edges(flight):
    doc, blob = flight
    display = COCKPIT['cockpit_module']['lower_display']
    center = np.array(display['center'])
    right, up = np.array(display['right']), np.array(display['up'])
    normal = np.cross(right, up)
    ray = center + .05 * normal
    hw, hh = display['width'] / 2, display['height'] / 2
    panel = triangles(doc, blob, lambda node, mat: node == 'Cockpit_KP2A_static' and mat == 'ck_panel')
    glass = triangles(doc, blob, lambda node, mat: node == 'Cockpit_KP2A_static' and mat == 'ck_screen')
    glass_distance = cast(glass, ray, -normal)
    assert abs(glass_distance - .05) < 2e-5, 'the display centre must be on the glass of the published GLB'
    assert cast(panel, ray, -normal) > glass_distance, 'an actual opening in the instrument panel'
    dx, dy = (hw + .003, hh + .003) if SHARED else (hw + .008, hh + .008)      # on the bezel, whose sides are slimmer now
    perimeter = [(-dx, dy), (0, dy), (dx, dy), (dx, 0), (dx, -dy), (0, -dy), (-dx, -dy), (-dx, 0)]
    for x, y in perimeter:
        recess = glass_distance - cast(panel, ray + x * right + y * up, -normal)
        assert .002 < recess < .007, (x, y, recess)
    assert 0 < display['overlay_offset'] < .0003


def test_displays_are_seen_square_below_the_horizon_and_the_nose_is_seen_over_the_glareshield():
    # From the full-size pilot's own eye (true size, 2026-12-14): the panel is raised for him (PANEL_RAISE).
    eye = np.array(COCKPIT['eye'])
    # The kit stores the design eye. The flight camera follows the final seated pilot.
    assert np.allclose(COCKPIT['cockpit_module']['design_eye'], tool.EYE, atol=2e-4)
    assert np.allclose(eye, META['flight_visual']['cabin_people']['pilot']['eye'], atol=2e-4)
    for s in COCKPIT['screens']:
        normal = np.cross(s['right'], s['up'])
        to_eye = eye - np.array(s['center'])
        off_square = math.degrees(math.acos(np.dot(normal, to_eye) / np.linalg.norm(to_eye)))
        # At the true size the displays are 0.68 m from the eye, so the outboard ones are seen 30 degrees off square.
        assert off_square <= 31.0, (s['id'], off_square)
        below = -math.degrees(math.atan2(s['center'][1] - eye[1], s['center'][0] - eye[0]))
        assert 15.0 <= below <= 35.0, (s['id'], below)
    # The primary display is within 21 degrees of square, and the glareshield leaves 15 degrees.
    nav = next(s for s in COCKPIT['screens'] if s['id'] == 'nav')
    to_eye = eye - np.array(nav['center'])
    assert math.degrees(math.acos(np.dot(np.cross(nav['right'], nav['up']), to_eye) / np.linalg.norm(to_eye))) <= 21.0
    assert tool.over_nose_deg(eye) >= 14.9


def test_nothing_static_stands_between_the_eye_and_the_displays(flight):
    doc, blob = flight
    eye = np.array(COCKPIT['eye'])
    tris = triangles(doc, blob, lambda node, material: 'Glass' not in material)
    box = (tris[:, :, 0].max(axis=1) > eye[0]) & (tris[:, :, 0].min(axis=1) < 2.4) & (np.abs(tris[:, :, 2]).min(axis=1) < 0.45) \
        & (tris[:, :, 1].min(axis=1) < 1.2) & (tris[:, :, 1].max(axis=1) > 0.65)
    tris = tris[box]
    for s in COCKPIT['screens']:
        for right, up in ((0, 0), (-.45, -.45), (-.45, .45), (.45, -.45), (.45, .45)):
            point = np.array(s['center']) + np.array(s['right']) * s['width'] * right + np.array(s['up']) * s['height'] * up
            span = np.linalg.norm(point - eye)
            hit = cast(tris, eye, (point - eye) / span)
            assert hit >= span * 0.995, (s['id'], right, up, hit, span)


def test_the_cockpit_stays_inside_the_airframe(envelope):
    # Corners of the panel body, consoles and overhead panel against the skin and glazing.
    points = []
    for s in (0.0, tool.DASH_DEPTH):
        for a in (tool.A_TOP, -0.05):
            for b in (-1, 1):
                points.append(tool.face(a, b * (tool.PANEL_W - 0.06), -s))
    for side in (-1, 1):
        for x in tool.CONSOLE_X:
            points.append(np.array([x, tool.CONSOLE_TOP, side * (min(tool.CONSOLE_OUT, envelope.half(x, tool.CONSOLE_TOP - 0.03) - 0.016))]))
    for x in tool.OVERHEAD_X:
        for side in (-1, 1):
            points.append(np.array([x, tool.OVERHEAD_ROOF, side * tool.OVERHEAD_Z]) + tool.OVERHEAD_SHIFT)
    for p in points:
        assert abs(p[2]) < envelope.half(p[0], p[1]) - 0.005, p
        assert p[1] < 1.2 + cast(envelope.skin, (p[0], 1.2, p[2]), (0, 1, 0)) and p[1] > envelope.floor(p[0], p[2]), p


def shell_points(flight, materials=('ck_panel', 'ck_soft') if SHARED else ('ck_shell', 'ck_console_r', 'ck_console_l')):
    """The distinct vertices of the cockpit module's housings in the published flight model, beside the seat."""
    doc, blob = flight
    tris = triangles(doc, blob, lambda node, material: node == 'Cockpit_KP2A_static' and material in materials)
    points = np.unique(tris.reshape(-1, 3).round(5), axis=0)
    return points[np.abs(points[:, 2]) > 0.2]


def through_the_skin(points, envelope, clearance=0.004):
    """The points that are not `clearance` inside the skin beside them at their own height."""
    out = []
    for p in points:
        half = envelope.half(p[0], p[1])
        if not np.isfinite(half) or abs(p[2]) > half - clearance:
            out.append(p)
    return np.array(out).reshape(-1, 3)


def test_no_housing_of_the_cockpit_comes_through_the_skin(flight, envelope):
    """Seen from outside the nose, the lower edges of both consoles came through the skin as black patches
    (2026-11-22): a console was as wide at its foot as at its top, and the skin narrows toward the belly. The
    check above looks at the top corners only; this looks at every vertex of the housings at its own height."""
    points = shell_points(flight)
    assert len(points) > 300
    bad = through_the_skin(points, envelope)
    assert len(bad) == 0, (len(bad), bad[:3].round(3).tolist())


def test_the_check_sees_a_console_foot_as_wide_as_its_top(envelope):
    """The consoles before the fix: 0.45 m from the axis at 0.56 m height, where the skin at x = 1.9 and 2.1 is
    0.07 and 0.03 m from it. A check that passes those points would pass any model."""
    foot = np.array([[1.90, 0.56, 0.46], [2.10, 0.56, 0.45]])
    top = np.array([[1.90, 0.78, 0.46], [2.10, 0.78, 0.44]])
    assert len(through_the_skin(foot, envelope)) == 2
    assert len(through_the_skin(top, envelope)) == 0


def test_inceptors_switches_and_pedals_are_where_a_seated_pilot_reaches():
    eye = np.array(COCKPIT['eye'])
    shoulder = eye + np.array([-0.05, -0.30 / M, 0.0])       # 0.30 m below the eye
    hip = eye + np.array([-0.18, -0.78 / M, 0.0])            # seat reference point, 0.78 m below
    for name, side in (('stick', 1), ('throttle', -1)):
        anchor = np.array(COCKPIT['controls'][name]['anchor'])
        assert side * anchor[2] > 0.25 + 0.03, name                      # beside the seat, not in the legs
        assert 0.010 < anchor[1] - tool.CONSOLE_TOP < 0.02, name        # standing on the console top
        reach = np.linalg.norm(anchor - (shoulder + np.array([0, 0, side * 0.2 / M]))) * M
        assert reach < 0.62, (name, reach)                               # a forearm's reach from the shoulder
    overhead = np.array([np.mean(tool.OVERHEAD_X), tool.OVERHEAD_BOTTOM, 0.0]) + tool.OVERHEAD_SHIFT
    assert np.linalg.norm(overhead - shoulder) * M < 0.75
    pedal = np.array([2.20, 0.66, tool.PEDAL_Z])
    # A seated leg, knee bent: at the true size (2026-12-14) the nose is 0.76 as long as it was drawn, and a
    # full-size pilot sits with his knees up, 0.7 m from the pedals.
    assert 0.65 < np.linalg.norm(pedal - hip) * M < 1.15
    for s in COCKPIT['screens']:
        # Displays about arm's length away: what matters is the angle each fills,
        # as much as a 10-inch display at 0.75 m.
        distance = np.linalg.norm(np.array(s['center']) - eye) * M
        assert 0.6 < distance < 1.1, (s['id'], distance)
        assert math.degrees(2 * math.atan(s['width'] * M / 2 / distance)) >= 15.0, s['id']


def test_the_full_size_pilot_s_head_clears_the_overhead_panel():
    """At the true size (2026-12-14) the pilot is full size: his head stood in the overhead panel where it was laid
    out, so the panel was moved forward and up (OVERHEAD_SHIFT). His posed head keeps 3 cm from its box and switches."""
    import kp2a_cabin_people as aboard
    import build_people as people
    seat = np.array([1.7, 0.55, 0.0])
    figure = aboard.seated(aboard.PILOT, controls=tool.cockpit_record()[1], seat=seat)
    head = np.array([row.get('head', 0) > .9 for row in people.assemble(dict(people.CAST[aboard.PILOT], holds_controls=True))['weights']])
    points = ((figure['positions'] + [0, 0, aboard.HIP_FORWARD]) @ aboard.SEATED.T * aboard.UNIT + seat)[head]
    aft = tool.OVERHEAD_X[0] + tool.OVERHEAD_SHIFT[0]
    bottom = tool.OVERHEAD_BOTTOM + tool.OVERHEAD_SHIFT[1] - 0.022          # the switch bats hang this far below the face
    clear = np.minimum(aft - points[:, 0], bottom - points[:, 1]) * M
    assert clear.max() > 0 and np.all((points[:, 0] < aft - 0.03 / M) | (points[:, 1] < bottom - 0.03 / M))
    assert np.allclose(aboard.seat_eye(seat, 1, figure), COCKPIT['eye'], atol=2e-4)
