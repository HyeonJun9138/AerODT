"""The AMVLab six-seat eVTOL designed again on its flight model's skeleton (build_amvlab_airframe.py, 2026-12-16:
"최악의 모양과 비공학적 모양(로터, 틸트 등), 색감, 재질 다 이상해, 전면 재설계"; "틸트하는쪽 설계를 잘 해야겠다").

These tests hold what the display and the flight model rely on: the rotors are where the flight model's rotor stations
are and turn the way it turns them; each nacelle hangs on a fork it clears at every tilt and is driven by an actuator
whose rod stays on its horn pin and inside its tube; nothing aboard shows through the new skin; the drawn span is the
record's; the far model has the same moving parts; and the tool writes the library's files byte for byte (in the
environment the tests run in, web_venv: publish with it).

2026-12-29: the joints, nacelles, actuators, hubs and gear are modelled in Blender (blender/amvlab_evtol_parts.py) and
pinned in the asset's source/ folder; the propellers dissolve into a sweep with speed (rotor_spin.js).
"""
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

import amvlab_airframe_geometry as G  # noqa: E402
import amvlab_tilt_joint as J  # noqa: E402
import build_amvlab_airframe as tool  # noqa: E402
from split_rotor_nodes import read_accessor, read_glb  # noqa: E402

FOLDER = tool.AIRCRAFT
META = json.loads((FOLDER / 'asset.json').read_bytes())
FLIGHT = META['flight_visual']
PACKAGE = ROOT / 'models/packages/vehicles/air/amvlab_tiltrotor_uam/0.1.0/amvlab_tiltrotor_config.hpp'
pytestmark = pytest.mark.skipif('airframe' not in FLIGHT, reason='the AMVLab airframe is not published')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def scene(path):
    doc, blob = read_glb(path)
    worlds, _ = tool.world_matrices(doc)
    return doc, blob, worlds


def drawn(doc, blob, worlds, keep=lambda node, material: True):
    for i, node in enumerate(doc['nodes']):
        if 'mesh' not in node or i not in worlds:
            continue
        for p in doc['meshes'][node['mesh']]['primitives']:
            material = doc['materials'][p['material']]['name']
            if not keep(node.get('name', ''), material):
                continue
            local = np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float)
            yield node.get('name'), material, local @ worlds[i][:3, :3].T + worlds[i][:3, 3]


@pytest.fixture(scope='module')
def flown():
    return scene(FOLDER / FLIGHT['path'])


def test_the_record_names_the_files_that_are_there():
    assert FLIGHT['path'] == 'flight_amvlab_evtol_batched_model.glb'
    for key in ('', 'distant_'):
        path = FOLDER / FLIGHT[key + 'path']
        assert FLIGHT[key + 'sha256'] == sha(path) and FLIGHT[key + 'bytes'] == path.stat().st_size
    record = FLIGHT['airframe']
    assert record['version'] == tool.VERSION
    assert record['source_sha256'] == sha(FOLDER / record['source'])
    assert record['model_sha256'] == sha(FOLDER / record['model'])
    assert META['thumbnail']['source_model_sha256'] == FLIGHT['sha256']
    parts = record['parts']
    assert set(parts['sha256']) == {tool.PARTS, tool.PARTS_FAR, tool.OCCLUSION, tool.HIDDEN}
    for name, digest in parts['sha256'].items():
        assert digest == sha(FOLDER / name), name
    for key in ('tool', 'occlusion_tool', 'hidden_faces_tool'):
        assert (ROOT / parts[key]).is_file(), key


def test_the_flown_model_keeps_its_budget(flown):
    """The remodelled exterior pays for its detail with merged materials: no more draw calls or bytes than before."""
    doc, _, worlds = flown
    shown = [p for i in worlds if 'mesh' in doc['nodes'][i] for p in doc['meshes'][doc['nodes'][i]['mesh']]['primitives']]
    assert len(shown) <= 185 and FLIGHT['bytes'] <= 21_000_000
    assert sum(doc['accessors'][p['indices']]['count'] // 3 for p in shown) <= 550_000


def test_the_list_of_faces_nothing_sees_is_of_these_shapes():
    """amvlab_hidden_faces.py: backs and insides no eye reaches are left out; the list must be of the shapes built now."""
    seen, shades = tool.read_hidden(FOLDER), tool.read_shades(FOLDER)
    shapes = tool.bake_scenes(FOLDER)
    dropped = 0
    for key, mesh in shapes.items():
        assert len(shades[key]) == len(mesh.p), key
        assert len(seen[key]) == len(mesh.f), key
        dropped += int((~seen[key]).sum())
    assert dropped > 10_000


@pytest.mark.parametrize('surface', [G.Wing, G.Tail])
def test_a_moving_surface_is_closed_at_both_ends(surface):
    """A rib set in from the skin's edge closes each end, 6 mm off the fixed rib beside it; no end is a hole or a step."""
    spans = [surface.SURFACE] if surface is G.Tail else [surface.FLAP, surface.FLAPERON]
    for t0, t1 in spans:
        length = surface.LENGTH if surface is G.Tail else 1.
        mesh = surface.movable(t0, t1, .05, G.END_GAP / length)[0]
        tri = mesh.p[mesh.f]
        area = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        assert np.linalg.norm(area.sum(axis=0)) < 2e-3 * np.linalg.norm(area, axis=1).sum()
    assert .004 < G.END_GAP / G.M < .008


def test_the_door_s_jamb_is_a_doors_thickness_deep():
    assert .02 < G.JAMB / G.M < .032


def test_the_rotors_stand_at_the_flight_model_s_stations_and_turn_its_way():
    """The hinge stations in amvlab_tiltrotor_config.hpp (FRD metres about the rotor rows' centre) are the hinges."""
    text = PACKAGE.read_text(encoding='utf-8')
    block = text[text.index('stations{{'):text.index('}};', text.index('stations{{'))]
    stations = [tuple(float(v) for v in row) for row in re.findall(r'\{(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)\}', block)]
    flags = re.search(r'counter_clockwise\{\{([^}]*)\}\}', text).group(1).replace(' ', '').split(',')
    centre = np.mean([G.HINGES[k] for k in G.HINGES], axis=0)
    metre = 1 / G.M
    for k, (x, y, z) in enumerate(stations, start=1):
        hx, hy, hz = (np.asarray(G.HINGES[k]) - centre) * metre
        assert hx == pytest.approx(x, abs=.01) and hz == pytest.approx(y, abs=.01), k      # FRD: y right is scene +Z
        assert G.COUNTER_CLOCKWISE[k] == (flags[k - 1] == 'true'), k
    by_name = {entry['name']: entry['turn'] for entry in FLIGHT['rotors']['nodes']}
    assert by_name == {f'EVTOL_rotor_{k}': (1 if G.COUNTER_CLOCKWISE[k] else -1) for k in range(1, 9)}
    # mirrored stations turn opposite ways
    for k in range(1, 5):
        assert G.COUNTER_CLOCKWISE[k] != G.COUNTER_CLOCKWISE[k + 4]


def test_the_flight_model_flies_the_drawing_s_geometry():
    """2026-12-17 ("동역학도 맞췄는지 확인, 제어도"): the flight model's propeller, rotor heights, hubs on the nacelles,
    wing and tail are the drawn ones, about a centre of mass 1.55 m over the wheels (body_ground_clearance_m)."""
    text = PACKAGE.read_text(encoding='utf-8')
    number = lambda pattern: float(re.search(pattern, text).group(1))
    metre = 1 / G.M
    cg = number(r'body_ground_clearance_m = ([\d.]+);')
    assert cg == pytest.approx(1.55)
    assert number(r'propeller_diameter_m = ([\d.]+);') == pytest.approx(2 * G.ROTOR_RADIUS * metre, abs=.002)
    block = text[text.index('stations{{'):text.index('}};', text.index('stations{{'))]
    stations = [tuple(float(v) for v in row) for row in re.findall(r'\{(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)\}', block)]
    for k, (x, y, z) in enumerate(stations, start=1):
        assert z == pytest.approx(-(G.HINGES[k][1] * metre - cg), abs=.002), k
    assert number(r'front_hub_m = ([\d.]+)') == pytest.approx(G.HUB_FRONT * metre, abs=.001)
    assert number(r'rear_hub_m = ([\d.]+);') == pytest.approx(G.HUB_REAR * metre, abs=.001)
    assert 'rotor.tilt_hinge_body_m = stations[index];' in text
    W = G.Wing
    zs = np.linspace(0, W.TIP, 4001)
    chord = W.chord(zs)
    half = np.trapezoid(chord, zs)
    y_mac = np.trapezoid(chord * zs, zs) / half
    quarter_x = W.frame(float(y_mac))[0][0] - .25 * float(W.chord(y_mac))
    centre_x = float(np.mean([h[0] for h in G.HINGES.values()]))
    wing = re.search(r'wing\.origin_body_m = \{(-?[\d.]+),port \? -([\d.]+) : [\d.]+,(-?[\d.]+)\};', text).groups()
    assert float(wing[0]) == pytest.approx((quarter_x - centre_x) * metre, abs=.01)
    assert float(wing[1]) == pytest.approx(y_mac * metre, abs=.01)
    assert float(wing[2]) == pytest.approx(-(float(W.height(y_mac)) * metre - cg), abs=.01)
    assert number(r'aero\.area_m2 = ([\d.]+);\s*aero\.alpha_zero_rad') == pytest.approx(half * metre ** 2, abs=.1)


def test_the_v_tail_s_fin_is_the_drawn_panels():
    """2026-12-17 ("V 꼬리 방향 안정도 동역학에 넣어줘"): the drawn V tail flies as a pitch-moment tail and a fin of
    S sin^2 40 at the same station (Purser and Campbell), the ruddervators as its rudder; the controller lets the nose
    follow the relative wind above 8 m/s of airspeed, so the fin does not fight a crabbed transition."""
    text = PACKAGE.read_text(encoding='utf-8')
    T = G.Tail
    panels = 2 * T.LENGTH * (T.ROOT_CHORD + T.TIP_CHORD) / 2 / G.M ** 2
    dihedral = math.atan2(T.DIRECTION[1], T.DIRECTION[2])
    assert math.degrees(dihedral) == pytest.approx(40)
    tail = re.search(r'Elevator_actuator"\) \{.*?origin_body_m = \{([^}]*)\};\s*aero\.area_m2 = ([\d.]+);', text, re.S)
    assert float(tail.group(2)) == pytest.approx(panels, abs=.05)
    fin = text[text.index('NamedLiftingSurface fin{'):]
    assert float(re.search(r'fin_aero\.area_m2 = ([\d.]+);', fin).group(1)) == pytest.approx(panels * math.sin(dihedral) ** 2, abs=.02)
    origin = re.search(r'fin\.surface\.origin_body_m = \{([^}]*)\};', fin).group(1)
    assert [float(v) for v in origin.split(',')] == [float(v) for v in tail.group(1).split(',')]
    assert '.control_actuator_id = "Rudder_actuator"' in fin
    assert 'fin_aero.forward_surface = {1, 0, 0};' in fin and 'fin_aero.upward_surface = {0, -1, 0};' in fin
    assert 'config.fast_physics.lifting_surfaces.push_back(fin.surface);' in fin
    assert 'config.actuator_order.push_back(fin.control_actuator_id);' in fin
    assert float(re.search(r'weathervane_airspeed_mps = ([\d.]+);', text).group(1)) == pytest.approx(8)


def test_each_propeller_has_five_blades_pitched_for_its_turn(flown):
    """Seen from the scene the rotor node turns about +X times its record turn (the rig's hinge frame is mirrored);
    every blade's leading edge must lead in that direction and sit toward the thrust (+X in cruise)."""
    doc, blob, worlds = flown
    for k in range(1, 9):
        points = np.vstack([p for name, material, p in drawn(doc, blob, worlds) if name == f'EVTOL_rotor_{k}_blades' and 'Carbon' in material])
        hub = G.hub_point(k)
        rel = points - hub
        radius = np.hypot(rel[:, 1], rel[:, 2])
        assert radius.max() == pytest.approx(G.ROTOR_RADIUS, abs=2e-3)
        # at 60 % radius the section's thrust-side extreme leads the motion for the record's turn
        spin = np.array([1., 0, 0]) * (1 if G.COUNTER_CLOCKWISE[k] else -1)
        band = (radius > .55 * G.ROTOR_RADIUS) & (radius < .65 * G.ROTOR_RADIUS)
        r = rel[band]
        azimuth = np.arctan2(r[:, 2], r[:, 1])
        blades = 0
        for centre in np.unique(np.round(azimuth / (2 * math.pi / 20))):             # one blade per cluster of azimuths
            mine = np.abs(np.angle(np.exp(1j * (azimuth - centre * 2 * math.pi / 20)))) < math.pi / G.BLADES
            if mine.sum() < 20:
                continue
            axis = np.array([0., np.cos(azimuth[mine]).mean(), np.sin(azimuth[mine]).mean()])
            motion = np.cross(spin, axis / np.linalg.norm(axis))
            lead, ahead = r[mine] @ motion, r[mine][:, 0]
            assert np.corrcoef(lead, ahead)[0, 1] > .5, k
            blades += 1
        assert blades >= G.BLADES, k
    # five blades: five separate tips at full radius
    tips = rel[radius > .995 * G.ROTOR_RADIUS]
    angles = np.unique(np.round(np.degrees(np.arctan2(tips[:, 2], tips[:, 1])) / 10) * 10)
    assert G.BLADES == 5 and len(angles) >= 5


def test_the_drawn_span_is_the_record_s_and_the_wheels_stand_on_the_ground(flown):
    doc, blob, worlds = flown
    points = np.vstack([p for _, _, p in drawn(doc, blob, worlds, lambda node, material: not node.startswith('Cabin_occupant'))])
    size = points.max(axis=0) - points.min(axis=0)
    assert size.max() == pytest.approx(FLIGHT['measured_extent_m'], abs=1e-5)
    assert FLIGHT['display_extent_m'] == 15.8
    assert points[:, 1].min() == pytest.approx(0, abs=1e-4)


def test_the_tilt_actuators_keep_their_lever_and_their_rods_in_their_tubes():
    kin = J.kinematics()
    assert min(kin['arms']) >= .69 * J.HORN_M
    assert max(kin['lengths']) - J.ROD_LENGTH <= J.TUBE[1] and min(kin['lengths']) - J.ROD_LENGTH >= J.TUBE[0]
    joint = FLIGHT['rotors']['tilt']['joint']
    assert joint == J.design_loads(kin['arms_m'], max(kin['lengths']))
    assert joint['actuator']['buckling_margin'] > 0 and joint['spindle']['margin_bending'] > 0
    assert joint['bearing']['limit_radial_kN'] < joint['bearing']['static_rating_kN']


def test_each_actuator_is_drawn_on_its_pins_at_cruise_and_follows_the_nacelle(flown):
    """The files carry the actuators at cruise (rotor_linkage.js rigidMatrix); turning the horn pin with the nacelle to
    hover moves the rod's eye exactly as the hinge turns the pin."""
    doc, blob, worlds = flown
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    links = FLIGHT['rotors']['tilt']['links']
    assert len(links) == 8 and {l['side'] for l in links} == {str(k) for k in range(1, 9)}
    for spec in links:
        fixed, moving, direction, _ = J.link_pose(spec, math.pi / 2)
        body, rod = worlds[names[spec['barrel_node']]], worlds[names[spec['piston_node']]]
        assert np.allclose(body, J.rigid_matrix(fixed, direction), atol=1e-6)
        assert np.allclose(rod, J.rigid_matrix(moving, -direction), atol=1e-6)
        # the pin turns with the nacelle: +90 deg about +Z (scene) from cruise to hover, for every nacelle
        k = int(spec['side'])
        pivot = np.array(G.HINGES[k])
        hover = J.link_pose(spec, 0.)[1]
        turned = pivot + G.rotation([0, 0, 1], 90) @ (np.array(spec['moving_at_cruise']) - pivot)
        assert np.allclose(hover, turned, atol=1e-9)


def pieces(master):
    """{part: (points, triangles)} of one joint master of the pinned Blender parts, in the joint's own frame."""
    doc, blob = read_glb(FOLDER / tool.PARTS)
    out = {}
    for node in doc['nodes']:
        if not node.get('name', '').startswith(master + '__'):
            continue
        points, faces, count = [], [], 0
        for p in doc['meshes'][node['mesh']]['primitives']:
            points.append(np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float))
            faces.append(np.asarray(read_accessor(doc, blob, p['indices'])).reshape(-1, 3) + count)
            count += len(points[-1])
        out[node['name'].split('__')[1]] = np.vstack(points), np.vstack(faces)
    return out


def winding(at, points, faces):
    """How many times the closed surface winds round each place of `at`: 1 inside, 0 outside (Van Oosterom, Strackee)."""
    out = np.zeros(len(at))
    for i in range(0, len(at), 400):
        q = points[faces][None] - at[i:i + 400, None, None]
        size = np.linalg.norm(q, axis=3)
        a, b, c = q[:, :, 0], q[:, :, 1], q[:, :, 2]
        top = np.einsum('ijk,ijk->ij', a, np.cross(b, c))
        low = size.prod(2) + (a * b).sum(2) * size[:, :, 2] + (b * c).sum(2) * size[:, :, 0] + (c * a).sum(2) * size[:, :, 1]
        out[i:i + 400] = np.arctan2(top, low).sum(1) / (2 * np.pi)
    return out


@pytest.mark.parametrize('kind', ['nacelle_front', 'nacelle_rear'])
def test_a_nacelle_clears_its_fork_and_its_boom_at_every_tilt(kind):
    """Swing the nacelle, yoke, spindle and horn from cruise to hover: no point of them enters the fork, its bearings,
    the power leads or the boom's end."""
    fixed, moving = pieces('joint_fixed'), pieces(kind)
    points, faces = fixed['fork']
    lug = np.array([[-.10, 0., side * (J.LUG[0] + J.LUG[1]) / 2] for side in (-1, 1)])
    assert (winding(lug, points, faces) > .5).all()                                             # the test sees metal
    for degrees in range(0, 91, 15):
        turn = G.rotation([0, 0, 1], degrees)      # a rear joint is a front one turned half round
        for name, (p, _) in moving.items():
            swung = p @ turn.T
            section = (np.abs(swung[:, 1]) * G.M / G.BOOM_HALF_HEIGHT) ** G.BOOM_EXPONENT + (np.abs(swung[:, 2]) * G.M / G.BOOM_HALF_WIDTH) ** G.BOOM_EXPONENT
            boom = (swung[:, 0] < -J.BOOM_END) & (section < 1)
            assert not boom.any(), (name, degrees)
            for against, (q, f) in fixed.items():
                near = swung[((swung > q.min(0)) & (swung < q.max(0))).all(1)]
                if len(near):
                    assert winding(near, q, f).max() < .5, (name, against, degrees)


@pytest.mark.parametrize('which', ['path', 'distant_path'])
def test_each_propeller_dissolves_into_its_own_sweep(which):
    """rotor_spin.js: a rotor's blades and its sweep hang under the rotor node, tagged with the rotor's channel; the file
    parks the sweep at a millionth of its size, and at full size it covers the disc the blades sweep."""
    doc, blob, worlds = scene(FOLDER / FLIGHT[which])
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    assert FLIGHT['distant_rotor_exposure'] is True
    assert FLIGHT['rotors']['exposure']['blades'] == G.BLADES
    assert sorted(entry['exposure_channel'] for entry in FLIGHT['rotors']['nodes']) == list(range(8))
    for entry in FLIGHT['rotors']['nodes']:
        rotor, tag = doc['nodes'][names[entry['name']]], 2 * entry['exposure_channel'] + 3
        assert {names[entry['blade_node']], names[entry['blur_node']]} <= set(rotor['children'])
        blade, blur = doc['nodes'][names[entry['blade_node']]], doc['nodes'][names[entry['blur_node']]]
        for node in (blade, blur):
            for p in doc['meshes'][node['mesh']]['primitives']:
                mark = np.asarray(read_accessor(doc, blob, p['attributes']['TEXCOORD_1']), float)
                assert doc['materials'][p['material']]['alphaMode'] == 'BLEND'
                if node is blade:
                    assert (mark == [tag, -1]).all()
                    # Cesium draws both faces of a blended blade: on a mirrored node one of them would shade inside out
                    assert np.linalg.det(worlds[names[entry['blade_node']]][:3, :3]) > 0
                    assert doc['materials'][p['material']]['doubleSided'] is True
                else:
                    assert np.hypot(mark[:, 0] - tag, mark[:, 1] - 1).max() == pytest.approx(.45, abs=1e-3)
                    disc = np.asarray(read_accessor(doc, blob, p['attributes']['POSITION']), float)
                    disc = disc @ worlds[names[entry['name']]][:3, :3].T
                    assert np.hypot(disc[:, 1], disc[:, 2]).max() == pytest.approx(G.ROTOR_RADIUS, rel=.02)
        assert max(blur['scale']) < 1e-5


def test_what_moves_is_painted_on_one_side_only(flown):
    """Cesium turns a double-sided material's normals over on a mirrored node, and the rig's hinges are mirrored: the
    flaperons and nacelles came out another colour than the wing beside them."""
    doc, _, worlds = flown
    for i in worlds:
        node = doc['nodes'][i]
        if 'mesh' not in node or np.linalg.det(worlds[i][:3, :3]) > 0:
            continue
        for p in doc['meshes'][node['mesh']]['primitives']:
            material = doc['materials'][p['material']]
            if material['name'].startswith('AMV |') and 'sweep' not in material['name']:
                assert not material.get('doubleSided'), (node['name'], material['name'])


def test_nothing_aboard_reaches_the_new_skin(flown):
    doc, blob, worlds = flown
    cabin = ('Cabin_', 'Premium_', 'Cockpit_', 'detailed_cabin')
    for name, material, p in drawn(doc, blob, worlds, lambda node, material: node.startswith(cabin) and not node.startswith('Cabin_occupant')):
        assert G.fuselage_inside(p).min() > .0017, name                      # 4 mm; the cabin rig is cut from this same skin
    assert not FLIGHT['airframe']['interior_vertices_drawn_inside_the_skin']   # so the build moves nothing of it


def test_the_control_surfaces_turn_about_the_axes_the_record_gives(flown):
    doc, blob, worlds = flown
    names = {node.get('name'): i for i, node in enumerate(doc['nodes'])}
    record = tool.build.__globals__['SURFACE_NODES']
    for node in FLIGHT['rotors']['control_surfaces']['nodes']:
        assert node['name'] in record.values() and node['name'] in names
        assert np.linalg.norm(node['axis']) == pytest.approx(1, abs=1e-5)


def test_the_far_model_has_the_same_moving_parts():
    doc, blob, worlds = scene(FOLDER / FLIGHT['distant_path'])
    names = {node.get('name') for node in doc['nodes']}
    assert {f'EVTOL_hinge_{k}' for k in range(1, 9)} <= names and {f'EVTOL_rotor_{k}' for k in range(1, 9)} <= names
    assert not any(name.startswith(('Cabin_', 'AMV_tilt_', 'Ground_door')) for name in names if name)
    draws = sum(len(doc['meshes'][doc['nodes'][i]['mesh']]['primitives']) for i in worlds if 'mesh' in doc['nodes'][i])
    assert draws <= 30


@pytest.mark.parametrize('level', ['near', 'far'])
def test_the_tool_writes_the_library_s_files_byte_for_byte(level, tmp_path):
    out = tmp_path / 'out.glb'
    tool.build(FOLDER / tool.SOURCE, out, level)
    want = FLIGHT['distant_sha256'] if level == 'far' else FLIGHT['airframe']['model_sha256']
    assert sha(out) == want
