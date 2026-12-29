"""The Joby S4's exterior, drawn again on the acquired model's skeleton (build_joby_airframe.py, 2026-11-25).

The acquired exterior was a 12,840-triangle game mesh. The redrawn one keeps the cabin rig it is built from (cabin,
cockpit, occupants, every rig node) and replaces what is seen from outside. These tests hold what the display relies
on: the rig is where it was, nothing of the old exterior or of the interior shows through the new skin, the control
surfaces turn about the axes the record gives, the tilting heads and tail propellers clear the airframe all the way to
cruise, the far models are small exteriors with the same moving parts, and the tool writes the library's files byte for byte (in the environment the tests run in, web_venv: publish with it).
"""
import base64
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))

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
    assert FLIGHT['distant_articulated'] is True and FLIGHT['distant_rotor_exposure'] is True
    compact = FOLDER / FLIGHT['compact_path']
    assert FLIGHT['compact_sha256'] == sha(compact) and FLIGHT['compact_bytes'] == compact.stat().st_size
    assert FLIGHT['compact_source_sha256'] == FLIGHT['distant_sha256']
    record = FLIGHT['airframe']
    assert record['version'] == tool.VERSION
    assert record['source_sha256'] == sha(FOLDER / record['source'])
    assert record['model_sha256'] == sha(FOLDER / record['model'])
    assert record['parts']['sha256'] == sha(FOLDER / record['parts']['path'])
    assert record['unseen']['sha256'] == sha(FOLDER / record['unseen']['path'])
    assert (ROOT / record['parts']['tool']).is_file() and (ROOT / record['unseen']['tool']).is_file()
    assert META['thumbnail']['source_model_sha256'] == FLIGHT['sha256']
    assert sha(FOLDER / META['thumbnail']['path']) == META['thumbnail']['sha256']
    # the acquired model is as it was acquired
    assert sha(FOLDER / META['model']['path']) == META['model']['sha256'] == FLIGHT['source_sha256']


def test_the_tool_writes_the_library_s_files_byte_for_byte(tmp_path):
    record = FLIGHT['airframe']
    tool.build(FOLDER / record['source'], tmp_path / 'airframe.glb')
    assert sha(tmp_path / 'airframe.glb') == record['model_sha256']
    tool.build(FOLDER / record['source'], tmp_path / 'far.glb', far=tool.FAR_DETAIL)
    assert sha(tmp_path / 'far.glb') == FLIGHT['distant_sha256']
    tool.build(FOLDER / record['source'], tmp_path / 'compact.glb', far=tool.COMPACT_DETAIL)
    assert sha(tmp_path / 'compact.glb') == FLIGHT['compact_sha256']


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
        i = names[rotor['blade_node']]
        assert i in doc['nodes'][names[rotor['name']]]['children'], 'the blades turn with the shaft'
        primitive, = doc['meshes'][doc['nodes'][i]['mesh']]['primitives']
        local = read_accessor(doc, blob, primitive['attributes']['POSITION'])
        indices = [value for value, in read_accessor(doc, blob, primitive['indices'])]
        world = np.asarray(local, float) @ worlds[i][:3, :3].T
        assert len(islands_of(local, indices)) == 5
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


def test_every_propeller_has_a_sweep_that_turns_with_its_blades():
    for path in (FLIGHT['path'], FLIGHT['distant_path'], FLIGHT['compact_path']):
        doc, blob, worlds = scene(FOLDER / path)
        names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
        for channel, rotor in enumerate(FLIGHT['rotors']['nodes']):
            assert rotor['exposure_channel'] == channel
            shaft = doc['nodes'][names[rotor['name']]]
            assert {names[rotor['blade_node']], names[rotor['blur_node']]} <= set(shaft['children'])
            i = names[rotor['blur_node']]
            sweep, = doc['meshes'][doc['nodes'][i]['mesh']]['primitives']
            assert doc['materials'][sweep['material']]['alphaMode'] == 'BLEND'
            world = np.asarray(read_accessor(doc, blob, sweep['attributes']['POSITION']), float) @ worlds[names[rotor['name']]][:3, :3].T
            assert np.hypot(world[:, 0], world[:, 2]).max() <= G.ROTOR_RADIUS + 4e-3


def test_all_six_propellers_tilt_forward_and_the_inboard_actuators_reach_their_cranks():
    tilt = FLIGHT['rotors']['tilt']
    # joby_tiltrotor_config.hpp thrusts forward on all six in cruise (docs/adr/20261119_joby_six_tilt.md)
    assert [node['sign'] for node in tilt['nodes']] == [-1] * 6
    assert tilt['links'] == tool.link_records()
    doc, _, worlds = scene(FOLDER / FLIGHT['path'])
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    for link in tilt['links']:
        lengths = [tool.link_pose(link, t)[2] - link['rod_length'] for t in range(0, 91, 5)]
        assert link['tube'][0] < min(lengths) and max(lengths) < link['tube'][1], 'the rod stays inside its tube'
        body, rod, _ = tool.link_pose(link, 0)
        assert np.allclose(worlds[names[link['barrel_node']]], body, atol=1e-5)
        assert np.allclose(worlds[names[link['piston_node']]], rod, atol=1e-5)


def sampled(points, faces, step):
    """Points all over a surface, none further than `step` from the next."""
    corners = points[faces]
    longest = np.linalg.norm(corners - np.roll(corners, 1, axis=1), axis=2).max(axis=1)
    parts = np.maximum(1, np.ceil(longest / step)).astype(int)
    found = []
    for k in np.unique(parts):
        some = corners[parts == k]
        found += [some[:, 0] * (1 - (a + b) / k) + some[:, 1] * (a / k) + some[:, 2] * (b / k) for a in range(k + 1) for b in range(k + 1 - a)]
    return np.concatenate(found)


def nearest(moving, still):
    """The smallest distance between two clouds, or .1 where they are further apart than that."""
    lo, hi = still.min(axis=0) - .1, still.max(axis=0) + .1
    moving = moving[((moving > lo) & (moving < hi)).all(axis=1)]
    best = .1
    for at in range(0, len(moving), 256):
        some = moving[at:at + 256]
        near = still[((still > some.min(axis=0) - best) & (still < some.max(axis=0) + best)).all(axis=1)]
        if len(near):
            best = min(best, float(np.sqrt(((some[:, None] - near[None]) ** 2).sum(axis=2).min())))
    return best


def test_the_heads_and_the_tail_propellers_clear_the_airframe_all_the_way_to_cruise():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    metre = FLIGHT['display_extent_m'] / FLIGHT['measured_extent_m']

    def surface(name, step, painted=False):
        """Points over a node's surface; `painted`: its white skin alone, without the bearings and pins that do touch."""
        i = names[name]
        found = []
        for p in doc['meshes'][doc['nodes'][i]['mesh']]['primitives']:
            finish = doc['materials'][p['material']]['name']
            if painted and finish not in ('Joby | Pearl white paint', 'Joby | Exterior fittings'):
                continue
            faces = np.asarray(read_accessor(doc, blob, p['indices']), int).reshape(-1, 3)
            if painted and finish == 'Joby | Exterior fittings':      # the fittings' palette: white is one of its swatches
                u = np.asarray(read_accessor(doc, blob, p['attributes']['TEXCOORD_0']), float)[:, 0]
                faces = faces[(u[faces] * len(G.FITTINGS)).astype(int)[:, 0] == list(G.FITTINGS).index('white')]
                if not len(faces):
                    continue
            points = np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float) @ worlds[i][:3, :3].T + worlds[i][:3, 3]
            found.append(sampled(points, faces, step))
        return np.concatenate(found)

    def forward(points, centre, degrees):
        a = math.radians(degrees)
        return (points - centre) @ np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]]) + centre

    body = surface('AeroDTExport_joby_s4', .008, painted=True)
    for hinge in (1, 2):
        centre = worlds[names[f'Joby_hinge_{hinge}']][:3, 3]
        head = surface(f'Joby_pod_{hinge}', .008, painted=True)
        still = body[np.abs(body - centre).max(axis=1) < .16]
        for degrees in range(0, 91, 15):
            gap = nearest(forward(head, centre, degrees), still) * metre
            assert gap > .002, f'head {hinge} at {degrees} degrees: {gap * 1000:.1f} mm'
    flaps = np.concatenate([surface(f'Joby_wing_surface_{k}', .02) for k in (1, 2, 5, 6)])
    for hinge in (5, 6):
        centre = worlds[names[f'Joby_hinge_{hinge}']][:3, 3]
        hub = worlds[names[f'AeroDT_Rotor_{hinge}']][:3, 3]
        blades = surface(f'AeroDT_Rotor_{hinge}_blades', .04)
        for degrees in range(34, 47, 4):
            for phase in range(0, 72, 18):
                a = math.radians(phase)
                turned = (blades - hub) @ np.array([[math.cos(a), 0, -math.sin(a)], [0, 1, 0], [math.sin(a), 0, math.cos(a)]]) + hub
                gap = nearest(forward(turned, centre, degrees), flaps) * metre
                assert gap > .05, f'tail propeller {hinge} at {degrees} degrees: {gap * 1000:.0f} mm from the wing'


def test_the_flown_model_keeps_to_what_a_frame_can_carry():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    assert sum(len(mesh['primitives']) for mesh in doc['meshes']) <= 130
    assert sum(len(faces) for _, _, _, faces in drawn(doc, blob, worlds)) <= 400_000


def test_only_triangles_nobody_can_see_are_left_out():
    """The list (unseen_joby_faces.py) belongs to one shape, is what the flown model leaves out, and holds no open skin."""
    known = json.loads(tool.UNSEEN.read_text(encoding='utf-8'))
    counts = {name: int(np.unpackbits(np.frombuffer(base64.b64decode(e['faces']), np.uint8), count=e['triangles']).sum())
              for name, e in known['lists'].items()}
    assert counts == {name: e['hidden'] for name, e in known['lists'].items()}
    assert sum(counts.values()) == known['hidden'] == FLIGHT['airframe']['unseen_triangles_left_out']
    assert known['hidden'] < .1 * known['triangles']
    square = G.Mesh(np.eye(3), np.eye(3), np.zeros((3, 2)), np.array([[0, 1, 2]]))
    with pytest.raises(ValueError, match='another shape'):
        tool.without_unseen({'AeroDTExport_joby_s4|Joby | Pearl white paint': square})
    # what is behind lettering is seen between the letters: the skin goes on under it
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    parts = list(drawn(doc, blob, worlds))
    letters = np.concatenate([points[faces].mean(axis=1) for _, m, points, faces in parts if m == 'Joby | Boom lettering'])
    skin = np.concatenate([points[faces] for name, m, points, faces in parts if m == 'Joby | Pearl white paint' and name == 'AeroDTExport_joby_s4'])
    normal = np.cross(skin[:, 1] - skin[:, 0], skin[:, 2] - skin[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-15)
    backed = 0                                       # a letter over a panel line has the line's floor behind it
    for point in letters:
        off = ((point - skin[:, 0]) * normal).sum(axis=1)
        near = (np.abs(off) < .004) & (np.abs(skin.mean(axis=1) - point).max(axis=1) < .4)
        foot, tri, out = point - off[near, None] * normal[near], skin[near], normal[near]
        sides = np.stack([(np.cross(tri[:, (k + 1) % 3] - tri[:, k], foot - tri[:, k]) * out).sum(axis=1) for k in range(3)])
        backed += bool((sides > -1e-7).all(axis=0).any())
    assert backed > .95 * len(letters)


def test_the_hatch_is_as_deep_as_the_lining_starts():
    """A deeper jamb stands as a hoop in the cabin."""
    metre = FLIGHT['display_extent_m'] / FLIGHT['measured_extent_m']
    assert .010 < G.JAMB * metre < .020


@pytest.mark.parametrize('level', ['distant', 'compact'])
def test_the_far_model_is_the_exterior_alone_with_the_same_moving_parts(level):
    near, _, near_worlds = scene(FOLDER / FLIGHT['path'])
    far, blob, far_worlds = scene(FOLDER / FLIGHT[f'{level}_path'])
    near_at = {node.get('name'): near_worlds[i] for i, node in enumerate(near['nodes']) if i in near_worlds}
    far_at = {node.get('name'): far_worlds[i] for i, node in enumerate(far['nodes']) if i in far_worlds}
    for name in [f'Joby_hinge_{k}' for k in range(1, 7)] + [f'AeroDT_Rotor_{k}' for k in range(1, 7)] + ['Flight_ground_datum']:
        assert np.allclose(far_at[name], near_at[name], atol=1e-9), name
    assert not any(str(name).startswith(('Cabin_', 'AeroDT_Cabin', 'Ground_door', 'Joby_wing_surface', 'Premium_')) for name in far_at)
    primitives = sum(len(mesh['primitives']) for mesh in far['meshes'])
    triangles = sum(len(faces) for _, _, _, faces in drawn(far, blob, far_worlds))
    assert primitives <= 20 and triangles <= {'distant': 40_000, 'compact': 25_000}[level]
    assert triangles == FLIGHT['airframe'][{'distant': 'far', 'compact': 'compact'}[level]]['triangles']
    see_through = {m['name'] for m in far['materials'] if m.get('alphaMode', 'OPAQUE') != 'OPAQUE'}
    assert see_through == {'Joby | Propeller sweep', 'Joby | Carbon propeller'}, 'the glass of a far aircraft is opaque'
    assert not any('normalTexture' in m for m in far['materials'])
    assert [m['name'] for m in far['materials'] if 'emissiveTexture' in m] == ['Joby | Far paint'], 'the position lights are seen at night'
    # the same outline as the flown model: it stands on the same ground and spans the same
    def box(doc, b, worlds):
        points = np.concatenate([p for _, _, p, _ in drawn(doc, b, worlds) if len(p)])
        return points.min(axis=0), points.max(axis=1 - 1)
    near_doc, near_blob, _ = scene(FOLDER / FLIGHT['path'])
    (lo_n, hi_n), (lo_f, hi_f) = box(near_doc, near_blob, near_worlds), box(far, blob, far_worlds)
    assert np.allclose(lo_n, lo_f, atol=.02) and np.allclose(hi_n, hi_f, atol=.02)
    assert abs(lo_f[1]) < 2e-3
    assert hi_f[2] - lo_f[2] == pytest.approx(FLIGHT['measured_extent_m'], abs=.03)


@pytest.mark.parametrize('count', [9, 11, 13])
def test_a_coarse_control_surface_keeps_its_chord(count):
    """The compact model asks for the fewest points: its flaps still reach the trailing edge."""
    for coarse, fine in zip([s[2] for s in G.wing_half(.19, count)['surfaces']] + [G.tail_half(.23, count)['surface'][0]],
                            [s[2] for s in G.wing_half()['surfaces']] + [G.tail_half()['surface'][0]]):
        assert np.ptp(coarse.p[:, 0]) == pytest.approx(np.ptp(fine.p[:, 0]), rel=.04)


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
