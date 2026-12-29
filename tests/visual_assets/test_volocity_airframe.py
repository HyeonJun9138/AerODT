"""The Volocopter VoloCity display airframe, drawn at its published size (build_volocity_airframe.py, 2026-12-14,
joints and cabin 2026-12-29).

No acquired model stands behind it: these tests hold that the drawn model is the published size (11.3 m across the
rotors, 9.3 m rim, 2.3 m rotors, 2.5 m high), that its eighteen rotors are nodes that each turn about their own axis
the way the shared spec says, that each rotor's blades dissolve into its own parked sweep for the flight views
(2026-12-16), that the spec's rotor layout is the model's, that the two people aboard are full size and inside the
cabin, that the far model has the same rotors, that the shared instrument panel stands on the centre line with its glass
where the record says, and that the tool writes the library's files byte for byte from the parts pinned under source/
(in the environment the tests run in, web_venv: publish with it).
"""
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))

import build_volocity_airframe as tool  # noqa: E402
import cockpit_layout as L  # noqa: E402
import volocity_airframe_geometry as G  # noqa: E402
from split_rotor_nodes import islands_of, read_accessor, read_glb  # noqa: E402

FOLDER = tool.AIRCRAFT
META = json.loads((FOLDER / 'asset.json').read_bytes())
FLIGHT = META['flight_visual']
SPEC = json.loads((ROOT / 'models/packages/vehicles/air/multirotor/volocity/volocity_spec.json').read_bytes())
ROTORS = G.rotor_layout()


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def scene(path, shown=False):
    """(document, buffer, world matrices); `shown` grows the folded people to full size, as the page does."""
    doc, blob = read_glb(path)
    if shown:
        for node in doc['nodes']:
            if node.get('name') in (*META['cockpit']['occupant_nodes'], META['cockpit']['pilot_node']):
                node['scale'] = [1, 1, 1]
    worlds, _ = tool.world_matrices(doc)
    return doc, blob, worlds


def drawn(doc, blob, worlds, keep=lambda name, material: True):
    """(node name, material name, positions in the scene frame, triangles) of every primitive."""
    for i, node in enumerate(doc['nodes']):
        if 'mesh' not in node or i not in worlds:
            continue
        for p in doc['meshes'][node['mesh']]['primitives']:
            material = doc['materials'][p['material']]['name']
            if not keep(node.get('name'), material):
                continue
            local = np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float)
            faces = np.asarray(read_accessor(doc, blob, p['indices']), int).reshape(-1, 3)
            yield node.get('name'), material, local @ worlds[i][:3, :3].T + worlds[i][:3, 3], faces


def points(doc, blob, worlds, keep=lambda name, material: True):
    return np.concatenate([p for _, _, p, _ in drawn(doc, blob, worlds, keep) if len(p)])


def test_the_record_names_the_files_that_are_there():
    assert FLIGHT['path'] == META['model']['path'] == tool.OUTPUT
    flown = FOLDER / FLIGHT['path']
    assert FLIGHT['sha256'] == META['model']['sha256'] == sha(flown) and FLIGHT['bytes'] == flown.stat().st_size
    far = FOLDER / FLIGHT['distant_path']
    assert FLIGHT['distant_sha256'] == sha(far) and FLIGHT['distant_bytes'] == far.stat().st_size
    assert FLIGHT['distant_articulated'] is True and FLIGHT['airframe']['version'] == tool.VERSION
    assert META['thumbnail']['source_model_sha256'] == FLIGHT['sha256'] == META['validation']['browser_sha256']
    assert sha(FOLDER / META['thumbnail']['path']) == META['thumbnail']['sha256']
    assert META['validation']['gltf_validator'] == 'passed' and META['validation']['gltf_errors'] == 0
    people = FLIGHT['cabin_people']
    assert people['source'] == tool.PEOPLE and people['source_sha256'] == sha(FOLDER / tool.PEOPLE)
    # what Blender modelled and what the cockpit module gave are pinned: the models are built from them without either
    pinned = META['conversion']['parts']
    assert [pinned[k]['path'] for k in ('near', 'far', 'panel')] == [tool.PARTS, tool.FAR_PARTS, tool.PANEL]
    assert all(part['sha256'] == sha(FOLDER / part['path']) for part in pinned.values())
    # the only models the Library lists from the folder are the flown one and the far one (the figures are pinned
    # in a subfolder it does not list)
    assert sorted(p.name for p in FOLDER.glob('*.glb')) == sorted([tool.FAR_OUTPUT, tool.OUTPUT])
    assert (FOLDER / 'attribution.txt').is_file() and META['rights']['credit'] and META['purpose'] == 'visual_only'
    intake = json.loads((ROOT / 'tools/visual_assets/intake/volocity.json').read_bytes())
    assert intake['source']['provider'] == META['source']['provider'] == 'AeroDT'
    assert 'not endorsed' in intake['rights']['note'] or 'has not endorsed' in intake['rights']['note']


def test_the_tool_writes_the_library_s_files_byte_for_byte(tmp_path):
    tool.build(tmp_path / 'flown.glb')
    assert sha(tmp_path / 'flown.glb') == FLIGHT['sha256']
    tool.build(tmp_path / 'far.glb', far=True)
    assert sha(tmp_path / 'far.glb') == FLIGHT['distant_sha256']


def test_it_is_drawn_at_the_published_size():
    geometry = SPEC['geometry']
    assert (G.OVERALL_DIAMETER, G.RIM_DIAMETER, G.ROTOR_DIAMETER, G.HEIGHT, G.ROTOR_COUNT) == (
        geometry['overall_diameter_including_rotors_m'], geometry['rim_diameter_without_rotors_m'],
        geometry['rotor_diameter_m'], geometry['height_m'], geometry['rotor_count'])
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    rotor_nodes = {r['node'] for r in ROTORS}

    def turning(name):                              # a rotor's node, its blades or its parked sweep
        name = name or ''
        return name in rotor_nodes or name.rsplit('_', 1)[0] in rotor_nodes or name.endswith('_motion_blur')
    blades = points(doc, blob, worlds, lambda name, material: (name or '').endswith('_blades') and material.endswith('blade'))
    fixed = points(doc, blob, worlds, lambda name, material: not turning(name))
    everything = points(doc, blob, worlds)          # the spinner caps on top are the highest point
    # 11.3 m across the rotors: the circle the outer blade tips sweep about the rim centre
    assert 2 * np.hypot(blades[:, 0], blades[:, 2]).max() == pytest.approx(11.3, abs=.01)
    # 9.3 m rim without them: across the outer motor housings
    assert 2 * np.hypot(fixed[:, 0], fixed[:, 2]).max() == pytest.approx(9.3, abs=.01)
    # 2.5 m high, standing on the ground
    assert everything[:, 1].min() == pytest.approx(0, abs=1e-3)
    assert everything[:, 1].max() == pytest.approx(2.5, abs=2e-3)
    # drawn at real size: the display draws it as measured, at a factor of one
    box = everything.max(axis=0) - everything.min(axis=0)
    assert FLIGHT['display_extent_m'] == FLIGHT['measured_extent_m'] == pytest.approx(box.max(), abs=2e-3)
    assert META['dimensions']['overall_diameter_including_rotors_m']['drawn'] == pytest.approx(11.3, abs=.01)


def test_eighteen_rotors_each_turn_about_their_own_upright_axis():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    nodes = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    record = FLIGHT['rotors']
    assert record['axis'] == 'y' and len(record['nodes']) == 18 and not record['tilt']['nodes']
    assert [n['name'] for n in record['nodes']] == [r['node'] for r in ROTORS]
    for spec, rotor in zip(record['nodes'], ROTORS):
        assert spec['axis'] == 'y' and spec['turn'] == rotor['turn']
        i = nodes[spec['name']]
        node = doc['nodes'][i]
        assert set(node) == {'name', 'mesh', 'translation', 'children'}, 'a hub point and nothing turned: its own Y is upright'
        assert np.allclose(worlds[i][:3, 3], rotor['hub'], atol=1e-6)
        # the blades hang under it unturned, so they turn with it about the same shaft
        held = doc['nodes'][nodes[spec['blade_node']]]
        assert nodes[spec['blade_node']] in node['children'] and set(held) == {'name', 'mesh'}
        blade = next(p for p in doc['meshes'][held['mesh']]['primitives'] if doc['materials'][p['material']]['name'].endswith('blade'))
        local = np.asarray(read_accessor(doc, blob, blade['attributes']['POSITION']), float)
        indices = [v for v, in read_accessor(doc, blob, blade['indices'])]
        assert len(islands_of(local, indices)) == 2, 'two blades'
        radius = np.hypot(local[:, 0], local[:, 2])
        assert radius.max() == pytest.approx(G.ROTOR_RADIUS, abs=3e-3)
        assert np.ptp(local[:, 1]) < .14 * G.ROTOR_RADIUS, 'thin along the shaft'
        assert abs(local[:, 0].mean()) < 2e-3 and abs(local[:, 2].mean()) < 2e-3, 'balanced about the node origin'
        # pitched to lift the way it turns: ahead of each blade's mid-chord the surface is higher (a right hand about
        # +Y moves the angle atan2(z, x) down)
        angle = np.arctan2(local[:, 2], local[:, 0])
        outer = radius > .5 * G.ROTOR_RADIUS
        axis = np.angle(np.mean(np.exp(2j * angle[outer]))) / 2
        ahead = -spec['turn'] * np.sin(2 * (angle[outer] - axis))
        assert np.corrcoef(ahead, local[outer, 1])[0, 1] > .3, spec['name']
        # at rest the blades point away from the rim centre
        assert math.cos(2 * (axis - math.radians(rotor['azimuth_deg']))) > .999


def test_each_rotor_dissolves_into_its_own_parked_sweep():
    """What a camera sees of a turning rotor (rotor_spin.js): each rotor names its blades and a sweep parked at a
    millionth of its size under its turning node, on its own exposure channel in the package's order. The blades carry
    that channel's tag; the sweep covers the blade span only, its alpha is the share of each circle the two chords
    cover (compressed for legibility), and its coordinates put the chord's middle at phase nought and the trailing
    edge on the positive side."""
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    nodes = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    record = FLIGHT['rotors']
    assert record['exposure']['blades'] == G.BLADES == 2 and record['exposure']['shutter_s'] == pytest.approx(1 / 90)
    assert [n['exposure_channel'] for n in record['nodes']] == list(range(18))
    for spec, rotor in zip(record['nodes'], ROTORS):
        # named as the Library's viewer and loading pictures look for them: they hide the sweep, keep the blades whole
        assert (spec['blade_node'], spec['blur_node']) == (spec['name'] + '_blades', spec['name'] + '_motion_blur')
        spin = doc['nodes'][nodes[spec['name']]]
        assert spin['children'] == [nodes[spec['blade_node']], nodes[spec['blur_node']]]
        assert [doc['materials'][p['material']].get('alphaMode', 'OPAQUE')
                for p in doc['meshes'][spin['mesh']]['primitives']] == ['OPAQUE'], 'the spinner stays solid'
        tag = 2 * spec['exposure_channel'] + 3
        blade, = doc['meshes'][doc['nodes'][nodes[spec['blade_node']]]['mesh']]['primitives']
        assert doc['materials'][blade['material']]['alphaMode'] == 'BLEND'
        assert np.unique(read_accessor(doc, blob, blade['attributes']['TEXCOORD_1']), axis=0).tolist() == [[tag, -1]]
        parked = doc['nodes'][nodes[spec['blur_node']]]
        assert set(parked) == {'name', 'mesh', 'scale'} and parked['scale'] == [tool.SWEEP_SCALE] * 3 == [1e-6] * 3
        sweep, = doc['meshes'][parked['mesh']]['primitives']
        finish = doc['materials'][sweep['material']]
        assert finish['alphaMode'] == 'BLEND' and finish['doubleSided'] is True, 'seen from the ground as from above'
        xyz = np.asarray(read_accessor(doc, blob, sweep['attributes']['POSITION']), float)
        uv = np.asarray(read_accessor(doc, blob, sweep['attributes']['TEXCOORD_1']), float) - [tag, 1]
        rgba = np.asarray(read_accessor(doc, blob, sweep['attributes']['COLOR_0']), float)
        radius, angle = np.hypot(xyz[:, 0], xyz[:, 2]), np.arctan2(xyz[:, 2], xyz[:, 0])
        assert radius.min() > .074 and radius.max() == pytest.approx(G.ROTOR_RADIUS, abs=1e-6), 'the blade span'
        assert np.abs(xyz[:, 1]).max() < .01, 'in the blade plane'
        assert np.allclose(np.hypot(uv[:, 0], uv[:, 1]), .45, atol=1e-5)
        assert rgba[radius < .08, 3].max() == 0 and rgba[:, :3].max() < .2, 'fades in outside the spinner; a grey smear'
        phase = np.arctan2(uv[:, 1], uv[:, 0])
        local = np.asarray(read_accessor(doc, blob, blade['attributes']['POSITION']), float)
        reach, round_ = np.hypot(local[:, 0], local[:, 2]), np.arctan2(local[:, 2], local[:, 0])
        for ring in (.64, .78, .91, 1.01, 1.08, 1.12):
            k = np.flatnonzero(np.abs(radius - ring) < 1e-4)[0]
            near = np.abs(reach - ring) < .02
            # the phase the sweep gives the blade's own points, carried round the ring from one of its points
            at = np.angle(np.exp(1j * (phase[k] + rotor['turn'] * G.BLADES * (round_[near] - angle[k]))))
            assert abs(at.max() + at.min()) / 2 < .01, (spec['name'], ring, 'the chord is centred on phase nought')
            # alpha: the share of the circle the chords cover, compressed for legibility (G.sweep_colours)
            share = (at.max() - at.min()) / (2 * math.pi)
            assert min(G.SWEEP_MOST, G.SWEEP_GAIN * math.sqrt(share)) == pytest.approx(rgba[k, 3], abs=.01)
            # the leading edge is the higher (test_eighteen_rotors...): it must be ahead, at negative phase
            assert np.corrcoef(at, local[near, 1])[0, 1] < -.5, (spec['name'], ring)


def test_neighbours_turn_opposite_ways_and_the_torques_cancel():
    turns = {r['azimuth_deg']: r['turn'] for r in ROTORS}
    assert sum(r['turn'] for r in ROTORS) == 0
    for ring in ('outer', 'inner'):
        around = [r for r in ROTORS if r['ring'] == ring]
        for a, b in zip(around, around[1:] + around[:1]):
            assert a['turn'] == -b['turn'], (a['id'], b['id'])
    for azimuth, turn in turns.items():
        assert turns[(360 - azimuth) % 360] == -turn, 'left and right mirror images turn opposite ways'


def test_every_disc_clears_its_neighbours_in_one_plane():
    hubs = np.array([[r['hub'][0], r['hub'][2]] for r in ROTORS])
    gaps = np.linalg.norm(hubs[:, None] - hubs[None], axis=2) - G.ROTOR_DIAMETER
    np.fill_diagonal(gaps, np.inf)
    assert gaps.min() > .01 and gaps.min() < .05, 'packed as tight as the published figures make the outer ring'
    assert len({r['hub'][1] for r in ROTORS}) == 1
    outer = [r for r in ROTORS if r['ring'] == 'outer']
    assert all(r['azimuth_deg'] % 30 == 15 for r in outer), 'no rotor stands straight ahead'
    inner = sorted(r['azimuth_deg'] for r in ROTORS if r['ring'] == 'inner')
    assert inner == [30, 90, 150, 210, 270, 330]


def test_the_shared_spec_has_the_model_s_rotor_layout():
    doc, _, worlds = scene(FOLDER / FLIGHT['path'])
    nodes = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    turns = {n['name']: n['turn'] for n in FLIGHT['rotors']['nodes']}
    assert len(SPEC['rotors']) == SPEC['geometry']['rotor_count'] == 18
    assert SPEC['rotor_layout_status'].startswith('fixed from reference pictures')
    for row in SPEC['rotors']:
        hub = worlds[nodes[row['node']]][:3, 3]
        # spec: x forward, y right, z up from the ground below the rim centre; the model: +X nose, +Y up, +Z right
        assert (row['x_m'], row['y_m'], row['z_m']) == pytest.approx((hub[0], hub[2], hub[1]), abs=1e-3), row['id']
        assert row['spin'] == ('ccw' if turns[row['node']] > 0 else 'cw')
        assert row['diameter_m'] == SPEC['geometry']['rotor_diameter_m']
        assert 'rim centre' in row['reference']
    assert sorted(row['id'] for row in SPEC['rotors']) == [f'R{k:02d}' for k in range(1, 19)]


def test_the_people_aboard_are_full_size_and_inside_the_cabin():
    cockpit = META['cockpit']
    assert 'figure_scale' not in FLIGHT['cabin_people'], 'nobody is drawn smaller to fit'
    assert cockpit['occupant_default_scale'] == tool.HIDDEN and cockpit['pilot_node'] == 'Cabin_occupant_pilot'
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'], shown=True)
    for name in ('Cabin_occupant_01_figure', 'Cabin_occupant_pilot_figure'):
        figure = points(doc, blob, worlds, lambda node, material, name=name: node == name)
        height = figure[:, 1].max() - G.FLOOR_Y
        assert 1.15 < height < 1.40, f'{name}: seated, {height:.2f} m from the floor to the top of the head'
    inside = {'VoloCity | Cabin mouldings', 'VoloCity | Seat upholstery', 'ck_panel', 'ck_soft', 'ck_screen'}
    assert inside <= {m['name'] for m in doc['materials']}
    worst = min(float(G.cabin_inside(p).min()) for name, material, p, _ in drawn(doc, blob, worlds)
                if material in inside or material.startswith('VOLOCITY_'))
    assert worst > 0, f'something inside reaches {-worst:.3f} m through the skin'
    seats = {node.get('extras', {}).get('cabin_role') for node in doc['nodes']}
    assert {'pilot_seat', 'passenger_seat'} <= seats
    # the eyes the cockpit views look from are the figures' own: pilot to port, passenger to starboard
    assert cockpit['eye'][2] < 0 < cockpit['viewpoints'][0]['eye'][2]
    assert all(1.45 < eye[1] < 1.8 for eye in (cockpit['eye'], cockpit['viewpoints'][0]['eye']))


def test_one_rotor_head_stands_in_all_eighteen_places():
    """The motor bell, clamp and cap are one geometry: the same shape at every hub, its data shared by the rotors whose
    blades rest on the same line, and one draw call each."""
    doc, blob, _ = scene(FOLDER / FLIGHT['path'])
    nodes = {node.get('name'): node for node in doc['nodes']}
    turned, accessors = {}, set()
    for rotor in ROTORS:
        head, = doc['meshes'][nodes[rotor['node']]['mesh']]['primitives']
        local = np.asarray(read_accessor(doc, blob, head['attributes']['POSITION']), float)
        a = math.radians(rotor['azimuth_deg'] % 180)
        turned[rotor['node']] = np.column_stack((local[:, 0] * math.cos(a) + local[:, 2] * math.sin(a), local[:, 1],
                                                 local[:, 2] * math.cos(a) - local[:, 0] * math.sin(a)))
        accessors.add(head['attributes']['POSITION'])
        assert np.hypot(local[:, 0], local[:, 2]).max() < G.POD_RADIUS, 'the bell stands within its housing'
    first = turned['AeroDT_Rotor_01']
    assert len(accessors) == 9 and all(np.abs(np.abs(p) - np.abs(first)).max() < 1e-5 for p in turned.values())


def test_the_shared_panel_stands_on_the_centre_line_with_its_glass_where_the_record_says():
    cockpit = META['cockpit']
    module, controls = cockpit['cockpit_module'], cockpit['controls']
    assert module['version'] == L.VERSION and module['transplant']['scale'] == [L.M] * 3, 'true size'
    assert module['panel_origin'] == list(G.PANEL_ORIGIN) and G.PANEL_ORIGIN[2] == 0
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'], shown=True)
    glass = points(doc, blob, worlds, lambda name, material: material == 'ck_screen')
    shown = [*cockpit['screens'], module['lower_display'], module['standby_display']]
    assert [s['id'] for s in shown] == ['pfd', 'nav', 'system', 'console', 'standby']
    for display in shown:
        right, up, centre = (np.array(display[k], float) for k in ('right', 'up', 'center'))
        off = glass - centre
        on = (np.abs(off @ right) < display['width'] / 2 + .002) & (np.abs(off @ up) < display['height'] / 2 + .002) \
            & (np.abs(off @ np.cross(right, up)) < .002)
        assert np.ptp(off[on] @ right) == pytest.approx(display['width'], abs=.003), display['id']
        assert np.ptp(off[on] @ up) == pytest.approx(display['height'], abs=.003), display['id']
    # the stick between the seats and the lever outboard, each under the hand of the pilot's figure, and seen only with him
    pilot = next(node for node in doc['nodes'] if node.get('name') == cockpit['pilot_node'])
    held = {doc['nodes'][k]['name'] for k in pilot['children']}
    assert {'Cockpit_stick', 'Cockpit_lever'} <= held
    body = points(doc, blob, worlds, lambda name, material: name == 'Cabin_occupant_pilot_figure')
    for name in ('stick', 'throttle'):
        grip = np.array(controls[name]['anchor']) + [0, .062, 0]
        assert np.linalg.norm(body - grip, axis=1).min() < .05, name + ': a hand is on it'
    assert controls['stick']['anchor'][2] == 0 and controls['throttle']['anchor'][2] < cockpit['eye'][2]


def test_what_it_costs_to_draw():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    assert sum(len(doc['meshes'][n['mesh']]['primitives']) for n in doc['nodes'] if 'mesh' in n) <= 90
    assert sum(len(faces) for _, _, _, faces in drawn(doc, blob, worlds)) <= 300_000


def test_the_far_model_is_the_exterior_alone_with_the_same_rotors():
    near, near_blob, near_worlds = scene(FOLDER / FLIGHT['path'])
    far, far_blob, far_worlds = scene(FOLDER / FLIGHT['distant_path'])
    near_at = {node.get('name'): near_worlds[i] for i, node in enumerate(near['nodes']) if i in near_worlds}
    far_at = {node.get('name'): far_worlds[i] for i, node in enumerate(far['nodes']) if i in far_worlds}
    for rotor in ROTORS:
        assert np.allclose(far_at[rotor['node']], near_at[rotor['node']], atol=1e-9), rotor['node']
    assert not any(str(name).startswith(('Cabin_', 'AeroDT_Cabin', 'Ground_door')) for name in far_at)
    assert [m['name'] for m in far['materials']] == ['VoloCity | Far paint', 'VoloCity | Position lights'] and not any('normalTexture' in m for m in far['materials'])
    assert far['extensionsUsed'] == ['KHR_materials_unlit'], 'the position lights are seen at night'
    primitives = sum(len(mesh['primitives']) for mesh in far['meshes'])
    triangles = sum(len(faces) for _, _, _, faces in drawn(far, far_blob, far_worlds))
    assert primitives <= 20 and triangles <= 40_000 and triangles == FLIGHT['airframe']['far']['triangles']
    lo_n, hi_n = points(near, near_blob, near_worlds).min(axis=0), points(near, near_blob, near_worlds).max(axis=0)
    lo_f, hi_f = points(far, far_blob, far_worlds).min(axis=0), points(far, far_blob, far_worlds).max(axis=0)
    assert np.allclose(lo_n, lo_f, atol=.02) and np.allclose(hi_n, hi_f, atol=.02)


def test_the_glass_is_see_through_from_outside_and_clear_from_inside():
    doc, _, _ = scene(FOLDER / FLIGHT['path'])
    materials = {m['name']: m for m in doc['materials']}
    outer, inner = materials['VoloCity | Tinted glazing'], materials['VoloCity | Cabin-facing glazing']
    assert outer['alphaMode'] == inner['alphaMode'] == 'BLEND' and not outer['doubleSided'] and not inner['doubleSided']
    assert .6 <= outer['pbrMetallicRoughness']['baseColorFactor'][3] <= .9
    assert inner['pbrMetallicRoughness']['baseColorFactor'][3] <= .2


def test_the_doors_swing_out_about_their_front_edge():
    doc, blob, worlds = scene(FOLDER / FLIGHT['path'])
    door = META['cockpit']['ground_door']
    nodes = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    for key, side in (('right', 1), ('left', -1)):
        i = nodes[door['nodes'][key]]
        assert 'rotation' not in doc['nodes'][i], "the page turns a door about its node's own up axis"
        hinge = worlds[i][:3, 3]
        panel = points(doc, blob, worlds, lambda name, material, n=door['nodes'][key]: name == n)
        assert side * hinge[2] > .6 and abs(hinge[0] - G.DOOR[1]) < 1e-6
        assert panel[:, 0].max() <= hinge[0] + .01, 'the hinge is the front edge'
        # opened the page's way (index 0 = starboard turns +open_deg, port -open_deg), the door swings outboard
        turn = math.radians(door['open_deg']) * (1 if key == 'right' else -1)
        c, s = math.cos(turn), math.sin(turn)
        rel = panel - hinge
        opened = np.column_stack((rel[:, 0] * c + rel[:, 2] * s, rel[:, 1], -rel[:, 0] * s + rel[:, 2] * c)) + hinge
        assert side * opened[:, 2].mean() > side * panel[:, 2].mean() + .2


def test_the_ground_footprint_is_the_drawn_shape():
    footprint = META['cockpit']['ground_door']['ground_footprint']
    assert footprint['source_sha256'] == FLIGHT['sha256']
    half = FLIGHT['display_extent_m'] / 2 + .5
    for ring in footprint['pieces']:
        assert 3 <= len(ring) <= 12 and all(abs(f) <= half and abs(r) <= half for f, r in ring)
        assert sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1])) > 0, 'counter-clockwise'
    body = max(footprint['pieces'], key=lambda ring: abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))))
    forward, right = np.array(body).T
    assert forward.max() > G.NOSE_X - .1 and forward.min() < -1.0 and right.max() > .6 and right.min() < -.6


def test_the_library_lists_it_with_the_aam_aircraft_and_spins_all_eighteen():
    assets = ROOT / 'models/visual_assets'
    index = json.loads((assets / 'gallery_index.json').read_text(encoding='utf-8'))
    entry = next(a for a in index['assets'] if a['id'] == 'volocity')
    assert entry['group'] == 'uam' and entry['public'] is True and entry['forward'] == '+X'
    assert entry['extent_m'] == pytest.approx(FLIGHT['display_extent_m'], abs=1e-3)
    assert [v['uri'].rsplit('/', 1)[1] for v in entry['variants']] == [tool.OUTPUT, tool.FAR_OUTPUT]
    doc, _ = read_glb(FOLDER / FLIGHT['path'])
    names = {node.get('name') for node in doc['nodes']}
    assert entry['spin']['axis'] == 'y' and len(entry['spin']['nodes']) == 18
    assert all(n['node'] in names and n['axis'] == 'y' for n in entry['spin']['nodes'])
    # the viewer hides each parked sweep and turns the whole blades (stage_looks.js showRotorBlades)
    assert [n['blur'] for n in entry['spin']['nodes']] == [n['node'] + '_motion_blur' for n in entry['spin']['nodes']]
    assert entry['motion']['doors']['nodes'] == ['Ground_door_right', 'Ground_door_left']
    aam = json.loads((ROOT / 'solutions/aam/profiles/uam/solution.json').read_text(encoding='utf-8'))
    assert 'uam' in aam['stages'][0]['items'][0]['groups']
    catalog = json.loads((assets / 'catalog.json').read_text(encoding='utf-8'))
    assert {'asset_id': 'volocity', 'metadata': 'aircraft/civilian/volocity/asset.json'} in catalog['assets']
    web = json.loads((assets / 'web_catalog.json').read_text(encoding='utf-8'))
    row = next(r for r in web['assets'] if r['asset_id'] == 'volocity')
    assert row['sha256'] == FLIGHT['sha256'] and row['model'].endswith(tool.OUTPUT)


def test_the_practice_field_draws_each_rotor_from_its_own_sweep():
    """DroneSim's AAM practice entry (aam_practice_multirotor.py) hands the field every rotor's sweep and channel in
    the package's rotor order, which is the order of `rotors_rpm`, and the exposure the sweeps were drawn for."""
    from engine.dynamics import resolve_flight
    from solutions.aam.flight_simulation.mission.aam_practice_multirotor import practice_model

    model = practice_model('volocity', 'VoloCity', 'VoloCity', resolve_flight('aam', 'volocity', use='single'), ROOT)
    optics = model['rotor_optics']
    assert optics['blades'] == 2 and optics['shutter_s'] == FLIGHT['rotors']['exposure']['shutter_s']
    assert [s['name'] for s in optics['sweeps']] == [p['node'] for p in model['propellers']]
    assert optics['sweeps'] == [{k: n[k] for k in ('name', 'blur_node', 'exposure_channel')} for n in FLIGHT['rotors']['nodes']]


def test_a_cut_keeps_the_whole_surface():
    """split() makes the canopy, the glass, the doors and the wordmark: the two parts together are the surface."""
    skin = G.cabin_skin(60, 40)
    inside, outside = G.split(skin, G.shell_field(skin.p))
    assert inside.area() + outside.area() == pytest.approx(skin.area(), rel=1e-9)
    glass, frame = G.split(inside, G.glass_field(inside.p))
    assert .45 < glass.area() / inside.area() < .9, 'the glass is most of the upper shell ahead of the black rear'
