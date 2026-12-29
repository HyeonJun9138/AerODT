"""The shared cockpit module (cockpit_module.py, 2026-12-29) and the cabins it was fitted into (fit_cockpit_module.py,
fit_kp2a_cockpit.py): one panel at its true size in every aircraft, in sight of the pilot, with switches where the page
works them."""
from __future__ import annotations

import base64
import hashlib
import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import cabin_seats  # noqa: E402
import cockpit_layout as L  # noqa: E402
import cockpit_module as module  # noqa: E402
import fit_cockpit_module as cabins  # noqa: E402
import fit_kp2a_cockpit as kp2a  # noqa: E402
from glb_scene import cast, read_glb, triangles  # noqa: E402

PINNED = json.loads((module.HOME / 'module.json').read_text(encoding='utf-8'))
FITTED = list(cabins.PLACE)
sha = lambda path: hashlib.sha256(Path(path).read_bytes()).hexdigest()


def record(asset_id):
    return json.loads((cabins.LIB / asset_id / 'asset.json').read_bytes())


@pytest.fixture(scope='module', params=FITTED)
def cabin(request):
    meta = record(request.param)
    return request.param, meta, *read_glb(cabins.LIB / request.param / cabins.rig_of(request.param, meta))


@pytest.fixture(scope='module')
def staged():
    """The published KP-2A with the module put in, as fit_kp2a_cockpit.py stages it."""
    folder = cabins.LIB / 'kp2a'
    doc, blob = read_glb(folder / record('kp2a')['flight_visual']['path'])
    before = sum(len(doc['meshes'][n['mesh']]['primitives']) for n in doc['nodes'] if 'mesh' in n)
    fresh = not kp2a.fitted(doc)
    blob = kp2a.install(doc, bytearray(blob))
    return doc, blob, before, fresh


def test_the_module_is_the_pinned_one_and_within_its_budget():
    assert sha(module.HOME / 'cockpit_module.glb') == PINNED['sha256']
    assert sha(module.HOME / 'parts.glb') == PINNED['parts_sha256']
    assert sha(module.SCRIPT) == PINNED['inceptor_script_sha256']
    assert PINNED['version'] == L.VERSION
    assert sum(PINNED['triangles'].values()) <= module.LIMIT['triangles'] and PINNED['draws_when_fitted'] <= module.LIMIT['primitives']


def test_the_page_finds_every_switch_and_window_where_the_module_has_it():
    text = (ROOT / 'visualization/web/cockpit_keys.js').read_text(encoding='utf-8')
    rows = re.findall(r"^  key\('(\w+)', ([-.\d]+), ([-.\d]+), ([-.\d]+), ([-.\d]+)", text, re.M)
    assert {name: tuple(map(float, at)) for name, *at in rows} == L.KEY
    windows = re.search(r'SELECTOR_WINDOWS = (.*?);', text, re.S).group(1)
    across = [float(v) for v in re.findall(r"\['\w+', ([-.\d]+)\]", windows)]
    assert across == pytest.approx([b / L.M for _, b in L.SELECTORS], abs=1e-4)
    a, w, h = (float(re.search(key + r': ([.\d]+)', windows).group(1)) for key in ('a', 'width', 'height'))
    assert a == pytest.approx(L.SELECTOR_WINDOW['a'] / L.M, abs=1e-4)
    assert w < 2 * L.SELECTOR_WINDOW['half'][0] / L.M and h < 2 * L.SELECTOR_WINDOW['half'][1] / L.M


def test_the_page_draws_the_modelled_grips():
    text = module.SCRIPT.read_text(encoding='utf-8')
    made = module.parts(module.HOME / 'parts.glb')
    for name in module.INCEPTORS:
        rows = re.search(name + r": \['([^']+)',\s*'([^']+)'", text)
        assert len(base64.b64decode(rows.group(2))) == PINNED['inceptor_triangles'][name] * 6
        assert sum(len(c['index']) for c in made[name].values() if 'index' in c) in (0, PINNED['inceptor_triangles'][name] * 3, PINNED['inceptor_triangles'][name])


def test_a_fitted_cabin_carries_the_panel_at_its_true_size(cabin):
    asset_id, meta, doc, blob = cabin
    cockpit, flight = meta['cockpit'], meta['flight_visual']
    k = cabins.frame(asset_id, meta)[0]
    info = cockpit['cockpit_module']
    assert info['version'] == L.VERSION and info['transplant']['scale'] == pytest.approx([L.M / k] * 3, rel=1e-4)
    for screen in cockpit['screens']:
        assert screen['width'] * k == pytest.approx(L.SCREEN[0], abs=1e-4) and screen['height'] * k == pytest.approx(L.SCREEN[1], abs=1e-4)
    assert flight['cabin_fit']['rig_sha256'] == sha(cabins.LIB / asset_id / cabins.rig_of(asset_id, meta))
    names = [n.get('name') for n in doc['nodes'] if 'mesh' in n]
    assert not [n for n in names if n.startswith(cabins.KIT[:1])], 'nothing of the kit cabin is left'


def in_sight(doc, blob, cockpit, k):
    eye = np.array(cockpit['eye'], float)
    solid = triangles(doc, blob, lambda node, material: 'lass' not in material and 'occupant_pilot' not in node)
    near = (solid[:, :, 0].max(1) > eye[0]) & (np.abs(solid[:, :, 2] - eye[2]).min(1) < .5 / k) & (solid[:, :, 1].min(1) < eye[1] + .1 / k)
    solid = solid[near]
    info = cockpit['cockpit_module']
    for show in [*cockpit['screens'], info['lower_display'], info['standby_display']]:
        right, up = np.array(show['right']) * show['width'], np.array(show['up']) * show['height']
        for i, j in ((.013, .017), (-.46, -.46), (-.46, .46), (.46, -.46), (.46, .46)):
            at = np.array(show['center']) + right * i + up * j
            far = np.linalg.norm(at - eye)
            hit = cast(solid, eye, (at - eye) / far)
            assert abs(hit - far) * k < .004, (show['id'], i, j, round((hit - far) * k, 4))


def test_every_display_lies_on_its_glass_in_sight_of_the_pilot(cabin):
    asset_id, meta, doc, blob = cabin
    in_sight(doc, blob, meta['cockpit'], cabins.frame(asset_id, meta)[0])


def test_nobody_aboard_crosses_the_lining(cabin):
    """Rays from the cabin axis to a figure's outline meet no lining before the figure."""
    asset_id, meta, doc, blob = cabin
    sole = .003 / cabins.frame(asset_id, meta)[0]                    # a shoe may press this far into the carpet
    for node in doc['nodes']:
        if max(node.get('scale', [1])) < .05: node['scale'] = [1.0, 1.0, 1.0]
    lining = triangles(doc, blob, lambda node, material: node.startswith('Cabin_liner_'))
    assert len(lining) > 15000
    for name in [*meta['cockpit']['occupant_nodes'], meta['cockpit']['pilot_node']]:
        body = triangles(doc, blob, lambda node, material: node == name + '_figure').reshape(-1, 3)
        picks = {int(f(body[:, i] * s)) for i in (1, 2) for s in (1, -1) for f in (np.argmax,)}
        for angle in np.radians(range(0, 360, 20)):
            picks.add(int(np.argmax(body[:, 1] * math.sin(angle) + body[:, 2] * math.cos(angle))))
        for i in picks:
            tip = body[i]; axis = np.array([tip[0], body[:, 1].mean(), 0.0]); reach = np.linalg.norm(tip - axis)
            if reach > .02: assert cast(lining, axis, (tip - axis) / reach) > reach - sole, (name, tip.round(3).tolist())


def test_the_seats_are_the_modelled_ones(cabin):
    asset_id, meta, doc, blob = cabin
    nodes = {n.get('name'): n for n in doc['nodes']}
    for seat in ['Cabin_pilot', *meta['cockpit']['seat_nodes']]:
        mesh = doc['meshes'][nodes[seat + '_upholstery']['mesh']]
        assert mesh['name'] == cabin_seats.MESH and len(mesh['primitives']) == 2, seat


def test_the_kp2a_takes_the_module_for_fewer_draws_and_keeps_its_places(staged):
    doc, blob, before, fresh = staged
    after = sum(len(doc['meshes'][n['mesh']]['primitives']) for n in doc['nodes'] if 'mesh' in n)
    if fresh: assert after == before - 18
    assert after <= 218 and kp2a.install(doc, blob) is blob, 'a second fit changes nothing'
    screens, controls, info = kp2a.record()
    old = record('kp2a')['cockpit']
    assert controls == old['controls'] and info['panel_origin'] == old['cockpit_module']['panel_origin']
    assert info['overhead_shift'] == old['cockpit_module']['overhead_shift']
    for new, was in zip(screens, old['screens'], strict=True):
        assert (new['id'], new['width'], new['height']) == (was['id'], was['width'], was['height'])
        assert np.abs(np.array(new['center']) - was['center']).max() * L.M < .012


def test_the_kp2a_s_pilot_sees_the_displays_and_over_the_nose(staged):
    doc, blob, *_ = staged
    screens, controls, info = kp2a.record()
    eye = np.array(record('kp2a')['cockpit']['eye'])
    # The finish step draws its trim again without the old panel's (build_kp2_finish.py); here that is still the old one.
    for node in doc['nodes']:
        if node.get('name') == 'KP2A_cabin_precision_trim': node.pop('mesh', None)
    in_sight(doc, blob, {'eye': eye, 'screens': screens, 'cockpit_module': info}, L.M)
    panel = triangles(doc, blob, lambda node, material: node == kp2a.NODE).reshape(-1, 3)
    ahead = panel[(panel[:, 0] > eye[0] + .1) & (np.abs(panel[:, 2]) < .07) & (panel[:, 1] < eye[1])]
    assert np.degrees(np.arctan2(eye[1] - ahead[:, 1], ahead[:, 0] - eye[0])).min() >= 14.9


def test_the_kp2a_s_consoles_stay_inside_its_skin(staged):
    from build_kp2a_cockpit import REFINED, Envelope
    doc, blob, *_ = staged
    envelope = Envelope(*read_glb(REFINED))
    points = triangles(doc, blob, lambda node, material: node == kp2a.NODE).reshape(-1, 3)
    points = np.unique(points[(np.abs(points[:, 2]) > .20) & (points[:, 1] < .83)].round(3), axis=0)
    assert len(points) > 50
    for p in points:
        half = envelope.half(p[0], p[1])
        assert np.isfinite(half) and abs(p[2]) < half - .004, (p.tolist(), half)


def test_an_aircraft_without_tilt_has_no_tilt_legend():
    """The VoloCity's rotors are fixed: its panel, overhead and consoles are printed without the four tilt legends."""
    with_tilt, without = module.pictures(), module.pictures(tilt=False)
    assert list(with_tilt) == list(without)
    assert any(bytes(np.asarray(with_tilt[key]).tobytes()) != bytes(np.asarray(without[key]).tobytes()) for key in with_tilt)
    source = (ROOT / "tools/visual_assets/build_volocity_airframe.py").read_text(encoding="utf-8")
    assert "pictures(tilt=False)" in source


def test_the_lining_follows_a_round_corner_and_stays_closed():
    """Halving the edges beside an opening leaves no point of one triangle in the middle of its neighbour's edge."""
    import cabin_liner as liner
    x, y = np.meshgrid(np.linspace(0, 1, 9), np.linspace(0, 1, 9), indexing="ij")
    p, n, f = liner.sheet(np.stack((x, y, x * 0), -1), [.5, .5, 1.])
    circle = lambda p, n: np.hypot(p[:, 0] - .5, p[:, 1] - .5) - .3
    q, r, g = liner.refine(p, n, f, [circle], .02, .001)
    area = lambda p, f: np.linalg.norm(np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]), axis=1).sum() / 2
    assert len(g) > len(f) and area(q, g) == pytest.approx(1.)
    edges = np.sort(np.concatenate((g[:, [0, 1]], g[:, [1, 2]], g[:, [2, 0]])), axis=1)
    pairs, times = np.unique(edges, axis=0, return_counts=True)
    single = pairs[times == 1]
    rim = np.isclose(q[single], 0) | np.isclose(q[single], 1)
    assert times.max() == 2 and rim[:, :, :2].all(axis=1).any(axis=1).all()
    cut = liner.clip(q, r, g, circle(q, r))
    assert np.abs(np.hypot(*(cut[0][cut[3]][:, :2] - .5).T) - .3).max() < .002
