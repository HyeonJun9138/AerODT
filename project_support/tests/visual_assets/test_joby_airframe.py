"""The Joby S4's exterior, drawn again on the acquired model's skeleton (build_joby_airframe.py, 2026-11-25).

The acquired exterior was a 12,840-triangle game mesh. The redrawn one keeps the cabin rig it is built from (cabin,
cockpit, occupants, every rig node) and replaces what is seen from outside. These tests hold what the display relies
on: the rig is where it was, nothing of the old exterior or of the interior shows through the new skin, the control
surfaces turn about the axes the record gives, the far model is a small exterior with the same moving parts, and the
tool writes the library's files byte for byte (in the environment the tests run in, web_venv: publish with it).
"""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))

import build_joby_airframe as tool  # noqa: E402
import joby_airframe_geometry as G  # noqa: E402
from split_rotor_nodes import islands_of, read_accessor, read_glb  # noqa: E402

FOLDER = tool.AIRCRAFT
META = json.loads((FOLDER / 'asset.json').read_bytes())
FLIGHT = META['flight_visual']


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def scene(path):
    doc, blob = read_glb(path)
    worlds, parents = tool.world_matrices(doc)
    return doc, blob, worlds


def drawn(doc, blob, worlds):
    """(node name, material name, positions in the scene frame, triangles) of every primitive."""
    for i, node in enumerate(doc['nodes']):
        if 'mesh' not in node or i not in worlds:
            continue
        for p in doc['meshes'][node['mesh']]['primitives']:
            local = np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float)
            faces = np.asarray(read_accessor(doc, blob, p['indices']), int).reshape(-1, 3)
            yield node.get('name'), doc['materials'][p['material']]['name'], local @ worlds[i][:3, :3].T + worlds[i][:3, 3], faces


def test_the_record_names_the_files_that_are_there():
    assert FLIGHT['path'] == 'flight_joby_s4_batched_model.glb'
    flown = FOLDER / FLIGHT['path']
    assert FLIGHT['sha256'] == sha(flown) and FLIGHT['bytes'] == flown.stat().st_size
    far = FOLDER / FLIGHT['distant_path']
    assert FLIGHT['distant_sha256'] == sha(far) and FLIGHT['distant_bytes'] == far.stat().st_size
    assert FLIGHT['distant_articulated'] is True
    record = FLIGHT['airframe']
    assert record['version'] == tool.VERSION
    assert record['source_sha256'] == sha(FOLDER / record['source'])
    assert record['model_sha256'] == sha(FOLDER / record['model'])
    assert META['thumbnail']['source_model_sha256'] == FLIGHT['sha256']
    assert sha(FOLDER / META['thumbnail']['path']) == META['thumbnail']['sha256']
    # the acquired model is as it was acquired
    assert sha(FOLDER / META['model']['path']) == META['model']['sha256'] == FLIGHT['source_sha256']


def test_the_tool_writes_the_library_s_files_byte_for_byte(tmp_path):
    record = FLIGHT['airframe']
    tool.build(FOLDER / record['source'], tmp_path / 'airframe.glb')
    assert sha(tmp_path / 'airframe.glb') == record['model_sha256']
    tool.build(FOLDER / record['source'], tmp_path / 'far.glb', far=True)
    assert sha(tmp_path / 'far.glb') == FLIGHT['distant_sha256']


def test_the_rig_is_where_the_cabin_rig_has_it_and_the_cabin_is_kept():
    before, _, was = scene(FOLDER / FLIGHT['airframe']['source'])
    after, blob, now = scene(FOLDER / FLIGHT['path'])
    old = {node.get('name'): was[i] for i, node in enumerate(before['nodes']) if i in was}
    new = {node.get('name'): now[i] for i, node in enumerate(after['nodes']) if i in now}
    moving = [f'Joby_hinge_{k}' for k in range(1, 7)] + [f'AeroDT_Rotor_{k}' for k in range(1, 7)] + \
        ['Ground_door_left', 'Ground_door_right', 'AeroDT_Cabin', 'Flight_ground_datum', 'AeroDTExport_joby_s4',
         *META['cockpit']['occupant_nodes'], *META['cockpit']['seat_nodes'], 'Cabin_pilot']
    for name in moving:
        assert np.allclose(new[name], old[name], atol=1e-9), name
    # hinges and hubs are the skeleton the shapes were lofted on
    for k, (x, y, z) in G.HINGES.items():
        assert np.allclose(new[f'Joby_hinge_{k}'][:3, 3], (x, y, z), atol=2e-3)
        assert new[f'AeroDT_Rotor_{k}'][1, 3] - y == pytest.approx(G.HUB_ABOVE[k], abs=2e-3)
    roles = [node.get('extras', {}).get('cabin_role') for node in after['nodes']]
    assert roles.count('pilot_seat') == 1 and roles.count('passenger_seat') == META['cockpit']['passenger_seats']
    names = {node.get('name') for node in after['nodes']}
    assert not any(str(name).startswith(tool.OLD_NODES) or str(name).endswith(tool.OLD_NODE_ENDS) for name in names)
    materials = {m.get('name') for m in after['materials']}
    assert not materials & tool.OLD_EXTERIOR and 'Joby | Pearl and graphite livery' not in materials


def test_each_propeller_is_five_blades_of_the_rotor_s_radius():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    for rotor in FLIGHT['rotors']['nodes']:
        i = names[rotor['name']]
        primitive, = doc['meshes'][doc['nodes'][i]['mesh']]['primitives']
        local = read_accessor(doc, blob, primitive['attributes']['POSITION'])
        indices = [value for value, in read_accessor(doc, blob, primitive['indices'])]
        assert len(islands_of(local, indices)) == 5
        world = np.asarray(local, float) @ worlds[i][:3, :3].T
        radius = np.hypot(world[:, 0], world[:, 2])
        assert radius.max() == pytest.approx(G.ROTOR_RADIUS, abs=4e-3)
        # thin along the shaft: the blades turn about the node's own Y, as the record says
        assert FLIGHT['rotors']['axis'] == 'y' and np.ptp(world[:, 1]) < .14 * G.ROTOR_RADIUS
        # pitched to lift the way it turns: ahead of each blade's mid-chord the surface is higher
        angle = np.arctan2(world[:, 2], world[:, 0])
        outer = radius > .5 * G.ROTOR_RADIUS
        ahead = -rotor['turn'] * np.sin(5 * (angle[outer] - np.angle(np.mean(np.exp(5j * angle[outer]))) / 5))
        assert np.corrcoef(ahead, world[outer, 1])[0, 1] > .3


def test_nothing_of_the_interior_reaches_the_skin():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    exterior = {m['name'] for m in doc['materials'] if m['name'].startswith('Joby | ')}
    worst = 0.
    for name, material, points, _ in drawn(doc, blob, worlds):
        if material in exterior or not len(points):
            continue
        worst = min(worst, float(G.fuselage_inside(points).min()))
    assert worst > -1e-4, f'an interior vertex is {-worst:.4f} outside the skin'


def test_the_control_surfaces_turn_about_the_axes_the_record_gives():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    surfaces = FLIGHT['rotors']['control_surfaces']['nodes']
    assert len(surfaces) == 8
    for surface in surfaces:
        i = names[surface['name']]
        axis = np.asarray(surface['axis'], float)
        assert np.linalg.norm(axis) == pytest.approx(1, abs=1e-5)
        local = np.concatenate([np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float)
                                for p in doc['meshes'][doc['nodes'][i]['mesh']]['primitives']])
        along = local @ axis
        off = local - np.outer(along, axis)
        # the hinge line runs the length of the surface, through its nose: no vertex is far ahead of the line and
        # the surface reaches several times further behind it than it is thick
        world_off = off @ worlds[i][:3, :3].T
        behind = -world_off[:, 0]                       # the aircraft's nose is +X
        assert behind.min() > -.03 and behind.max() > .09, surface['name']
        span = np.ptp(along) * np.linalg.norm(worlds[i][:3, 0])
        assert span > .3, surface['name']
        assert abs(np.median(along)) * np.linalg.norm(worlds[i][:3, 0]) < .05 * span + .02, 'the node sits mid-span on its hinge'
    # port and starboard mirror each other
    by_name = {s['name']: s for s in surfaces}
    for port, star in (('Joby_wing_surface_1', 'Joby_wing_surface_5'), ('Joby_wing_surface_2', 'Joby_wing_surface_6'),
                       ('Joby_wing_surface_3', 'Joby_wing_surface_4'), ('Joby_ruddervator_-1', 'Joby_ruddervator_1')):
        a, b = np.asarray(by_name[port]['axis']), np.asarray(by_name[star]['axis'])
        assert np.allclose(a, b * [1, -1, -1], atol=1e-5), (port, star)
        assert np.allclose(worlds[names[port]][:3, 3], worlds[names[star]][:3, 3] * [1, 1, -1], atol=1e-6)


def test_the_glass_is_see_through_from_outside_and_clear_from_inside():
    doc, _, _ = scene(FOLDER / FLIGHT['path'])
    materials = {m['name']: m for m in doc['materials']}
    outer, inner = materials['Joby | Tinted glazing'], materials['Joby | Cabin-facing glazing']
    assert outer['alphaMode'] == inner['alphaMode'] == 'BLEND' and not outer['doubleSided'] and not inner['doubleSided']
    assert .6 <= outer['pbrMetallicRoughness']['baseColorFactor'][3] <= .9
    assert inner['pbrMetallicRoughness']['baseColorFactor'][3] <= .2


def test_the_far_model_is_the_exterior_alone_with_the_same_moving_parts():
    near, _, near_worlds = scene(FOLDER / FLIGHT['path'])
    far, blob, far_worlds = scene(FOLDER / FLIGHT['distant_path'])
    near_at = {node.get('name'): near_worlds[i] for i, node in enumerate(near['nodes']) if i in near_worlds}
    far_at = {node.get('name'): far_worlds[i] for i, node in enumerate(far['nodes']) if i in far_worlds}
    for name in [f'Joby_hinge_{k}' for k in range(1, 7)] + [f'AeroDT_Rotor_{k}' for k in range(1, 7)] + ['Flight_ground_datum']:
        assert np.allclose(far_at[name], near_at[name], atol=1e-9), name
    assert not any(str(name).startswith(('Cabin_', 'AeroDT_Cabin', 'Ground_door', 'Joby_wing_surface', 'Premium_')) for name in far_at)
    primitives = sum(len(mesh['primitives']) for mesh in far['meshes'])
    triangles = sum(len(faces) for _, _, _, faces in drawn(far, blob, far_worlds))
    assert primitives <= 20 and triangles <= 40_000
    assert triangles == FLIGHT['airframe']['far']['triangles']
    glass = next(m for m in far['materials'] if m['name'] == 'Joby | Tinted glazing')
    assert glass.get('alphaMode', 'OPAQUE') == 'OPAQUE'
    assert not any('normalTexture' in m for m in far['materials'])
    # the same outline as the flown model: it stands on the same ground and spans the same
    def box(doc, b, worlds):
        points = np.concatenate([p for _, _, p, _ in drawn(doc, b, worlds) if len(p)])
        return points.min(axis=0), points.max(axis=1 - 1)
    near_doc, near_blob, _ = scene(FOLDER / FLIGHT['path'])
    (lo_n, hi_n), (lo_f, hi_f) = box(near_doc, near_blob, near_worlds), box(far, blob, far_worlds)
    assert np.allclose(lo_n, lo_f, atol=.02) and np.allclose(hi_n, hi_f, atol=.02)
    assert abs(lo_f[1]) < 2e-3
    assert hi_f[2] - lo_f[2] == pytest.approx(FLIGHT['measured_extent_m'], abs=.03)


def test_a_cut_keeps_the_whole_surface():
    """split() is what makes windows, paint lines and hatches: the two parts together are the surface it was given."""
    skin = G.fuselage(60, 40)

    def area(mesh):
        tri = mesh.p[mesh.f]
        return float(np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1).sum() / 2)

    inside, outside = G.split(skin, G.canopy_field(skin.p))
    assert area(inside) + area(outside) == pytest.approx(area(skin), rel=1e-9)
    # each part is on its own side of the cut (a triangle the cut crosses is divided where the field's straight
    # line between its corners is zero, so the parts meet the curved edge only as closely as the skin is fine)
    whole = lambda mesh: np.array([row for row in mesh.p if (np.abs(skin.p - row).max(axis=1) < 1e-12).any()])  # noqa: E731
    assert area(inside) > .5 and (G.canopy_field(whole(inside)) < 0).all() and (G.canopy_field(whole(outside)) >= 0).all()
    glass, frame = G.split(inside, G.glass_field(inside.p))
    assert .6 < area(glass) / area(inside) < .95, 'the glass is most of the canopy band, inside a black border'
