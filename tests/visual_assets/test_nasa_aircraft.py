"""The NASA reference aircraft drawn again in Blender (build_nasa_aircraft.py): the files are what the pinned parts give,
the budgets hold, the far and compact models carry the moving nodes, and the joints work through their whole travel."""
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import nasa_finishes  # noqa: E402
from build_nasa_aircraft import BLADE, DOWN, PARTS, SHELF, VERSION, Parts, drawn, lay, travel  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402
from nasa_rigs import RIGS  # noqa: E402

IDS = sorted(RIGS)
# (triangles, primitives, bytes) at most; near: 50 for the aircraft, one for each control surface
# beyond the first few and seven for the landing gear (test_trailing_gear.py), which move by themselves
NEAR, FAR, COMPACT = (180_000, 67, 6_100_000), (25_000, 16, 1_000_000), (6_000, 9, 400_000)


def record(asset):
    return json.loads((SHELF / asset / 'asset.json').read_text(encoding='utf-8'))


def spun(angle, axis=0):
    c, s = math.cos(angle), math.sin(angle)
    m = np.eye(3)
    a, b = [k for k in range(3) if k != axis]
    m[a, a], m[a, b], m[b, a], m[b, b] = c, -s, s, c
    return m


def test_a_built_aircraft_is_what_its_parts_give():
    for asset in IDS:
        done = subprocess.run([sys.executable, str(ROOT / 'tools/visual_assets/build_nasa_aircraft.py'), asset, '--check'], capture_output=True, text=True)
        assert done.returncode == 0, asset + done.stdout + done.stderr


@pytest.mark.parametrize('asset', IDS)
def test_the_three_models_are_on_the_record_and_within_budget(asset):
    v = record(asset)['flight_visual']
    assert v['remodel']['version'] == VERSION and v['distant_rotor_exposure'] and v['compact_source_sha256'] == v['distant_sha256']
    for kind, key, most in (('near', '', NEAR), ('far', 'distant_', FAR), ('compact', 'compact_', COMPACT)):
        data = (SHELF / asset / v[key + 'path']).read_bytes()
        assert hashlib.sha256(data).hexdigest() == v[key + 'sha256'] and len(data) == v[key + 'bytes']
        doc, _ = read_glb(SHELF / asset / v[key + 'path'])
        primitives, triangles = drawn(doc)
        assert triangles <= most[0] and primitives <= most[1] and len(data) <= most[2], (kind, triangles, primitives, len(data))
        assert set(doc.get('extensionsUsed', [])) <= {'KHR_materials_clearcoat'}
    assert (SHELF / asset / v['path']).read_bytes() == (SHELF / asset / 'model.glb').read_bytes()   # one near model, two names
    for part, pinned in v['remodel']['parts'].items():
        assert hashlib.sha256((SHELF / asset / part).read_bytes()).hexdigest() == pinned
    assert set(v['remodel']['parts']) == set(PARTS)


@pytest.mark.parametrize('asset', IDS)
def test_the_light_models_carry_every_moving_node_in_the_same_place(asset):
    meta = record(asset)
    v = meta['flight_visual']
    near, _ = read_glb(SHELF / asset / 'model.glb')
    at = {n['name']: world_matrices(near)[i] for i, n in enumerate(near['nodes'])}
    moving = [n['name'] for n in meta['rotors']['nodes']] + [h['name'] for h in v['rotors']['tilt']['nodes']]
    for path in (v['distant_path'], v['compact_path']):
        doc, _ = read_glb(SHELF / asset / path)
        world = {n['name']: world_matrices(doc)[i] for i, n in enumerate(doc['nodes'])}
        for name in moving:
            assert np.allclose(world[name], at[name], atol=1e-6), (path, name)


@pytest.mark.parametrize('asset', IDS)
def test_every_rotor_has_its_own_shutter_channel(asset):
    meta = record(asset)
    doc, blob = read_glb(SHELF / asset / 'model.glb')
    at = {n['name']: n for n in doc['nodes']}
    seen = set()
    for spec in meta['rotors']['nodes']:
        (prim,), (sweep,) = (doc['meshes'][at[spec[k]]['mesh']]['primitives'] for k in ('blade_node', 'blur_node'))
        assert doc['materials'][prim['material']]['name'] == BLADE
        tag = accessor(doc, blob, prim['attributes']['TEXCOORD_1'])
        assert (tag == (2 * spec['exposure_channel'] + 3, -1)).all()
        middle = accessor(doc, blob, sweep['attributes']['TEXCOORD_1']).mean(0)
        assert middle == pytest.approx((2 * spec['exposure_channel'] + 3, 1), abs=.05)
        assert at[spec['blur_node']]['scale'][0] < 1e-3                # parked until it spins fast enough
        seen.add(spec['exposure_channel'])
    assert seen == set(range(len(meta['rotors']['nodes'])))


@pytest.mark.parametrize('asset', ['nasa_tiltduct_cross', 'nasa_tiltduct_direct'])
def test_blades_run_in_the_throat_and_vanes_reach_the_wall(asset):
    parts = Parts(SHELF / asset / PARTS[0])
    wall = np.concatenate([p for name, p, *_ in parts.group('duct', 'shell') if name == 'rub'])
    blades = np.concatenate([p for _, p, *_ in parts.group('rotor', 'blades')])
    throat, tip = np.hypot(wall[:, 0], wall[:, 2]).min(), np.hypot(blades[:, 0], blades[:, 2]).max()
    assert .002 < (throat - tip) / tip < .012                          # tip clearance
    assert abs(blades[np.hypot(blades[:, 0], blades[:, 2]) > .97 * tip][:, 1]).max() < .06   # within the rub strip
    vanes = np.concatenate([p for name, p, *_ in parts.group('duct', 'core') if name == 'dark_metal'])
    assert np.hypot(vanes[:, 0], vanes[:, 2]).max() > throat


@pytest.mark.parametrize('asset', ['nasa_tiltduct_cross', 'nasa_tiltduct_direct'])
def test_a_duct_turns_clear_of_the_airframe(asset):
    """The duct about its axis at every 7.5 degrees against the airframe's skin, wings and joints: only the spindle meets them."""
    meta, parts = record(asset), Parts(SHELF / asset / PARTS[0])
    still = np.concatenate([p for name, p, *_ in parts.group('airframe') if name != 'rubber'])
    wall = np.concatenate([p for _, p, *_ in parts.group('duct', 'shell')])
    doc, _ = read_glb(SHELF / asset / 'model.glb')
    world = {n['name']: world_matrices(doc)[i][:3, 3] for i, n in enumerate(doc['nodes'])}
    for i, spec in enumerate(meta['rotors']['nodes']):
        if spec['turn'] > 0:
            continue
        hub, hinge = np.array(spec['hub']), world[f'AeroDT_Hinge_rotor_{i}']
        near = still[np.linalg.norm(still - hinge, axis=1) < 3.2]
        outside = np.hypot(wall[:, 0], wall[:, 2])
        for tilt in np.arange(0, 91, 7.5):
            turn = spun(math.radians(90 - tilt), 2)                # nose up about +z
            local = (near - hinge) @ turn - (hub - hinge)          # back to cruise, about the hub
            q = local @ DOWN                                       # and to the hover frame the duct was drawn in
            r = np.hypot(q[:, 0], q[:, 2])
            inside = (q[:, 1] > wall[:, 1].min() + .05) & (q[:, 1] < wall[:, 1].max()) & (r < outside.max() - .10)
            pin = np.hypot(*(near - hinge)[:, :2].T) < .19
            assert not (inside & ~pin).any(), (spec['name'], tilt, near[inside & ~pin][:3])


def test_the_tiltwing_actuators_stay_in_their_tubes():
    meta, parts = record('nasa_tiltwing'), Parts(SHELF / 'nasa_tiltwing' / PARTS[0])
    tube = max(p[:, 1].max() for _, p, *_ in parts.group('actuator', 'tube'))
    links = meta['rotors']['tilt']['links']
    assert len(links) == 2 and meta['flight_visual']['rotors']['tilt']['links'] == links
    for link in links:
        fixed, pivot = np.array(link['fixed']), np.array(link['pivot'])
        arm = np.array(link['moving_at_cruise']) - pivot
        lengths = []
        for tilt in np.linspace(0, 90, 31):
            pin = pivot + spun(math.radians(90 - tilt) * link['tilt_sign'], 2) @ arm
            length = np.linalg.norm(pin - fixed)
            assert .02 < length - link['rod_length'] < tube - .005, tilt           # the rod's end is inside the tube
            assert length > tube + .03, tilt                                       # and its eye outside
            lever = abs(np.cross(pin - fixed, pivot - fixed)[2]) / length
            assert lever > .05, tilt                                               # never on dead centre
            lengths.append(length)
        assert np.all(np.diff(lengths) < 0)


@pytest.mark.parametrize('asset', IDS)
def test_the_palette_has_a_flat_cell_for_every_finish(asset):
    cells = [nasa_finishes.cell(n) for n in nasa_finishes.FINISHES]
    assert len(set(cells)) == len(cells) <= nasa_finishes.COLUMNS * nasa_finishes.ROWS
    v = record(asset)['cockpit']
    assert [s['id'] for s in v['screens']] == ['pfd', 'nav', 'system']
    assert v['eye'] == v['viewpoints'][0]['eye']


@pytest.mark.parametrize('asset', sorted(p.parent.name for p in SHELF.glob('nasa_*/asset.json')))
def test_a_part_drawn_about_a_rotor_is_turned_to_that_rotors_shaft(asset):
    """For all nine rigs, the lifting, canted and pushing rotors of the ones still to be drawn too."""
    doc, _ = read_glb(SHELF / asset / 'model.glb')
    world = {doc['nodes'][i].get('name'): m for i, m in world_matrices(doc).items()}
    for spec in record(asset)['rotors']['nodes']:
        m = world[spec['name']]
        hub, turn = lay(m)
        assert np.allclose(turn @ (0, 1, 0), m[:3, 1] / np.linalg.norm(m[:3, 1]), atol=5e-3), spec['name']
        assert np.allclose(turn @ turn.T, np.eye(3), atol=1e-6) and np.linalg.det(turn) == pytest.approx(1) and np.allclose(hub, spec['hub'], atol=1e-3)


def swept(parts, groups):
    """What a turning part fills, by height over its hub in steps of 10 mm: the largest radius met there."""
    q = np.concatenate([np.concatenate([p, p[t].mean(1)]) for g, part in groups for _, p, _, _, t in parts.group(g, part)])
    return np.round(q[:, 1], 2), np.hypot(q[:, 0], q[:, 2])


def clearances(parts, rotor, nacelle, hinge, hub, tilts, side=1):
    """(tilt, points of the airframe inside the blades' disc, points inside hub and nacelle), away from the tilt axis."""
    still = np.concatenate([np.concatenate([p, p[t].mean(1)]) for _, p, _, _, t in parts.group('airframe')]) * (1, 1, side)
    y, r = swept(parts, [(rotor, 'blades')])
    low, high, tip = y[r > .25].min() - .03, y[r > .25].max() + .03, r.max() + .02
    hy, hr = swept(parts, [(rotor, 'hub')] + ([(nacelle, 'body')] if nacelle else []))
    order = np.unique(hy)
    most = np.array([hr[hy == v].max() for v in order])
    pivot = hub if hinge is None else hinge
    for tilt in tilts:
        local = (still - pivot) @ spun(math.radians(-tilt), 2) - (hub - pivot)
        r = np.hypot(local[:, 0], local[:, 2])
        disc = (local[:, 1] > low) & (local[:, 1] < high) & (r < tip) & (r > .21)
        body = (local[:, 1] > order[0]) & (local[:, 1] < order[-1]) & (r < np.interp(local[:, 1], order, most) - .012)
        joint = np.hypot(*(still - pivot)[:, :2].T) < .19 if hinge is not None else np.zeros(len(still), bool)
        yield tilt, still[disc], still[body & ~joint]


def test_the_multi_tiltrotor_is_clear_of_itself_but_for_the_rear_discs_over_the_trailing_edge():
    """All six lean forward, the rear pair too, as the flight model has them; its discs stand clear behind the wing in cruise."""
    asset = 'nasa_multi_tiltrotor'
    meta, parts = record(asset), Parts(SHELF / asset / PARTS[0])
    hinges = meta['rotors']['tilt']['nodes']
    assert len(hinges) == 6 and {(h['axis'], h['sign'], h['offset_deg']) for h in hinges} == {('x', -1, 0)}
    doc, _ = read_glb(SHELF / asset / 'model.glb')
    world = {n['name']: world_matrices(doc)[i][:3, 3] for i, n in enumerate(doc['nodes'])}
    hub = {n['name']: np.array(n['hub']) for n in meta['rotors']['nodes']}
    for rotor, group, nacelle, hinge in ((33, 'rotor', 'tipnacelle', 4), (29, 'rotor', 'boomnacelle', 3), (40, 'upper', 'rearnacelle', 6), (42, 'lower', None, 6)):
        for tilt, disc, body in clearances(parts, group, nacelle, world[f'AeroDT_Hinge_rotor_{hinge}'], hub[f'AeroDT_Rotor_{rotor}'], np.arange(0, 91, 7.5)):
            # The rear hinge, the hubs and the wing are where the reference aircraft has them, and a disc that reaches 1.6 m
            # from its hinge must cross a trailing edge 1.45 m away on its way over. Only there and at the boom's tail under it,
            # and never in hover or cruise.
            if hinge == 6 and 5 <= tilt < 40:
                disc = disc[(disc[:, 0] < .77) | (disc[:, 0] > 1.40) | (disc[:, 1] < 1.85) | (disc[:, 1] > 2.23)]
            assert not len(disc), (rotor, tilt, 'blades', disc[:3])
            assert not len(body), (rotor, tilt, 'nacelle', body[:3])


def test_the_lifting_blades_pass_clear_and_stand_along_their_booms():
    asset = 'nasa_lift_cruise'
    meta, parts = record(asset), Parts(SHELF / asset / PARTS[0])
    assert 'tilt' not in meta['rotors'] or not meta['rotors']['tilt'].get('nodes')
    hub = {n['name']: np.array(n['hub']) for n in meta['rotors']['nodes']}
    for rotor, group in ((80, 'fronto'), (86, 'rearo')):              # the canted inner ones lean by 8 degrees and are looked at
        (_, disc, _), = clearances(parts, group, None, None, hub[f'AeroDT_Rotor_{rotor}'], [0])
        assert not len(disc), (rotor, disc[:3])
    for group in ('fronto', 'rearo', 'fronti', 'reari'):
        q = np.concatenate([p for _, p, *_ in parts.group(group, 'blades')])
        tip = q[np.argmax(np.hypot(q[:, 0], q[:, 2]))]
        assert abs(tip[2]) < .30 * abs(tip[0]), group                  # within 17 degrees of fore and aft when they are parked


# ---------------------------------------------------------------- control surfaces

FLYING = [a for a in IDS if RIGS[a].get('surfaces')]
GEAR = ('main', 'nose', 'keel')                                    # moving parts of the landing gear in the parts file
QUADROTORS = {'nasa_quadrotor_collflap', 'nasa_quadrotor_rpm'}


def about(points, ends, angle):
    """Points turned about the line through both ends."""
    a, k = ends[0], (ends[1] - ends[0]) / np.linalg.norm(ends[1] - ends[0])
    v = points - a
    return a + v * math.cos(angle) + np.cross(k, v) * math.sin(angle) + k * (v @ k)[..., None] * (1 - math.cos(angle))


def triangles(pieces):
    return np.concatenate([p[t] for _, p, _, _, t in pieces]).astype(float)


def pierced(a, b):
    """Where edges of the triangles a go through the triangles b."""
    i, j = np.nonzero(((a.max(1)[:, None] >= b.min(1)[None]) & (a.min(1)[:, None] <= b.max(1)[None])).all(-1))
    a, b = a[i], b[j]
    u, v, out = b[:, 1] - b[:, 0], b[:, 2] - b[:, 0], [np.zeros((0, 3))]
    for k in range(3):
        o, d = a[:, k], a[:, (k + 1) % 3] - a[:, k]
        h = np.cross(d, v)
        det = (u * h).sum(-1)
        ok = np.abs(det) > 1e-14
        f = 1 / np.where(ok, det, 1)
        s = o - b[:, 0]
        q = np.cross(s, u)
        x, y, w = f * (s * h).sum(-1), f * (d * q).sum(-1), f * (v * q).sum(-1)
        ok &= (x >= 0) & (y >= 0) & (x + y <= 1) & (w >= 0) & (w <= 1)
        out.append((o + d * w[:, None])[ok])
    return np.concatenate(out)


def test_only_the_quadrotors_have_no_control_surfaces():
    assert set(IDS) - set(FLYING) == QUADROTORS
    for asset in QUADROTORS:
        assert 'control_surfaces' not in record(asset)['flight_visual']['rotors']


@pytest.mark.parametrize('asset', FLYING)
def test_every_control_surface_is_a_node_on_its_hinge_that_turns_the_right_way(asset):
    """Roll right lifts the starboard trailing edge, pitch up lifts the tail's and lowers the nose's, yaw right takes a fin's
    to starboard; one draw each, still in the far and compact models."""
    v = record(asset)['flight_visual']
    spec = v['rotors']['control_surfaces']
    assert spec['source'] == 'attitude_proxy_not_actuator_telemetry'
    assert [n['name'] for n in spec['nodes']] == list(RIGS[asset]['surfaces'])
    doc, blob = read_glb(SHELF / asset / 'model.glb')
    world, at = world_matrices(doc), {n['name']: i for i, n in enumerate(doc['nodes'])}
    parent = {c: i for i, n in enumerate(doc['nodes']) for c in n.get('children', [])}
    parts = Parts(SHELF / asset / PARTS[0])
    assert {g for g, *_ in RIGS[asset]['surfaces'].values()} == {g for g in parts.hinges if not g.startswith(GEAR)}
    for node in spec['nodes']:
        i, (group, over, rotor, _, mix) = at[node['name']], RIGS[asset]['surfaces'][node['name']]
        assert doc['nodes'][parent[i]]['name'] == over and node['mix'] == mix and node['limit_deg'] == travel(mix)
        (prim,) = doc['meshes'][doc['nodes'][i]['mesh']]['primitives']
        q = accessor(doc, blob, prim['attributes']['POSITION']) @ world[i][:3, :3].T + world[i][:3, 3]
        origin, axis = world[i][:3, 3], world[parent[i]][:3, :3] @ np.array(node['axis'])
        axis /= np.linalg.norm(axis)
        if rotor is None:                                          # drawn where it stands: the hinge of the parts file, in metres
            ends = np.array([parts.hinges[group][k] for k in (0, 1)])
            line = (ends[1] - ends[0]) / np.linalg.norm(ends[1] - ends[0])
            assert np.linalg.norm(np.cross(axis, line)) < 1e-4 and np.linalg.norm(np.cross(origin - ends[0], line)) < 1e-4
        arm = np.linalg.norm(np.cross(q - origin, axis), axis=1)
        edge = q[arm > .97 * arm.max()]                            # the trailing edge: farther from the hinge than the nose is
        across = edge - origin - np.outer((edge - origin) @ axis, axis)
        assert across[:, 0].mean() < -.08, node['name']
        moved = about(edge, np.array([origin, origin + axis]), math.radians(15)) - edge
        for channel, share in mix.items():
            way = moved.mean(0) * np.sign(share)
            side = {'roll': way[1] * origin[2], 'pitch': -way[1] * origin[0], 'yaw': way[2]}[channel]
            assert side > 0 and np.linalg.norm(way) > .15 * arm.max(), (node['name'], channel, way)
    for path in (v['distant_path'], v['compact_path']):
        light, _ = read_glb(SHELF / asset / path)
        assert not {n['name'] for n in light['nodes']} & {n['name'] for n in spec['nodes']}


@pytest.mark.parametrize('asset', FLYING)
def test_a_control_surface_swings_clear_through_its_whole_travel(asset):
    """Every 5 degrees to both limits, against the airframe and the other surfaces at rest. The fairings of the hinge brackets
    are left out: the rear half of one telescopes into the front half."""
    parts, mixes = Parts(SHELF / asset / PARTS[0]), {s[0]: s[4] for s in RIGS[asset]['surfaces'].values()}
    hinges = {g: ends for g, ends in parts.hinges.items() if not g.startswith(GEAR)}
    for group, ends in hinges.items():
        limit, ends = travel(mixes[group]), np.array([ends[k] for k in (0, 1)])
        ours = triangles(parts.group(group, 'panel'))
        around = [g for g in ('airframe', 'wing', 'saddle') if parts.group(g)] + [g for g in hinges if g not in (group, 'vane')]
        still = np.concatenate([triangles(parts.group(g)) for g in (['duct'] if group == 'vane' else around)])
        low, high = ours.reshape(-1, 3).min(0) - .25, ours.reshape(-1, 3).max(0) + .25
        still = still[((still.max(1) > low) & (still.min(1) < high)).all(1)]
        for angle in range(-limit, limit + 1, 5):
            q = about(ours, ends, math.radians(angle))
            cut = np.concatenate([pierced(q, still), pierced(still, q)])
            if group == 'vane':                                    # its two pins run into it
                cut = cut[np.hypot(cut[:, 0], cut[:, 1] - ends[0][1]) > .036]
            assert not len(cut), (group, angle, cut[:3].round(3))
