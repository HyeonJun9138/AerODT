"""The nine NASA reference aircraft as refine_nasa_airframes.py and rotor_blades.py leave them (2026-11-30): a livery
instead of one blue, rotors drawn from design rules on the rigs they had, tilting parts that turn about their
structure, a tilting wing clear of the cabin roof, navigation lights on the right sides, and records that match."""
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import refine_nasa_airframes as R  # noqa: E402
import rotor_blades as RB  # noqa: E402

SHELF = ROOT / 'models/visual_assets/aircraft/civilian'
IDS = sorted(R.LIVERIES)
TILTING = [i for i in IDS if 'tilt' in json.loads((SHELF / i / 'asset.json').read_text(encoding='utf-8'))['rotors']]


def shelf(asset_id):
    return R.Source(SHELF / asset_id / 'model.glb'), json.loads((SHELF / asset_id / 'asset.json').read_text(encoding='utf-8'))


def points(src, i):
    return np.concatenate([R.to_world(src.world[i], p, n)[0] for p, n, t, m in src.primitives(i)])


@pytest.mark.parametrize('asset_id', IDS)
def test_the_record_names_the_files_on_the_shelf(asset_id):
    meta = json.loads((SHELF / asset_id / 'asset.json').read_text(encoding='utf-8'))
    for key, name in (('model', 'model.glb'), ('thumbnail', 'thumbnail.jpg')):
        data = (SHELF / asset_id / name).read_bytes()
        assert meta[key]['sha256'] == hashlib.sha256(data).hexdigest() and meta[key]['bytes'] == len(data), key
    assert meta['refine']['version'] == R.VERSION
    assert meta['validation']['gltf_errors'] == 0 and meta['validation']['gltf_warnings'] == 0
    assert meta['refine']['livery']['marks'].startswith('none')


@pytest.mark.parametrize('asset_id', IDS)
def test_the_single_blue_is_gone_and_the_livery_is_on(asset_id):
    src, meta = shelf(asset_id)
    names = {m['name']: m for m in src.doc['materials']}
    assert not {'AeroDT_Airframe', 'AeroDT_Duct', 'AeroDT_Rotor'} & set(names)
    body = names['NASA_Livery_body']['pbrMetallicRoughness']['baseColorFactor'][:3]
    assert body == pytest.approx(R.linear(R.LIVERIES[asset_id]['body']), abs=1e-4)
    glass = names['NASA_Glazing']
    assert glass['alphaMode'] == 'BLEND' and glass['pbrMetallicRoughness']['baseColorFactor'][3] > .6


@pytest.mark.parametrize('asset_id', IDS)
def test_rotors_keep_their_hubs_and_frames_and_have_their_blades(asset_id):
    src, meta = shelf(asset_id)
    for spec in meta['rotors']['nodes']:
        i = src.index(spec['name'])
        world = src.world[i]
        assert world[:3, 3] == pytest.approx(spec['hub'], abs=1e-3), spec['name']
        scale = float(np.cbrt(np.linalg.det(world[:3, :3])))
        local = np.concatenate([p for p, n, t, m in src.primitives(src.index(spec.get('blade_node', spec['name'])))])
        r = np.hypot(local[:, 0], local[:, 2])
        radius = spec['declared_diameter'] / 2 / scale
        # the tip at the declared radius; a ducted fan's runs out to 0.5 % short of its duct wall
        assert .97 * radius < r.max() < (1.04 if 'tiltduct' in asset_id else 1.01) * radius, spec['name']
        # one cluster of points a blade, out at the tips
        theta = np.sort(np.arctan2(local[r > .8 * r.max(), 2], local[r > .8 * r.max(), 0]))
        gaps = np.diff(np.r_[theta, theta[0] + 2 * math.pi])
        assert int((gaps > .25 * 2 * math.pi / spec['blades']).sum()) == spec['blades'], spec['name']


@pytest.mark.parametrize('asset_id', TILTING)
def test_tilting_rotors_point_up_in_hover_and_forward_in_cruise(asset_id):
    src, meta = shelf(asset_id)
    hinges = {h['name']: h for h in meta['rotors']['tilt']['nodes']}
    for tilt, expected in ((0, [0, 1, 0]), (90, [1, 0, 0])):
        world = {}

        def visit(i, parent):
            node = src.nodes[i]
            m = R.node_matrix(node)
            if node.get('name') in hinges:
                h = hinges[node['name']]
                a = math.radians(tilt * h['sign'] + h['offset_deg'])
                c, s = math.cos(a), math.sin(a)
                m[:3, :3] = np.array([[1, 0, 0], [0, c, -s], [0, s, c]]) @ m[:3, :3]
            world[i] = parent @ m
            for child in node.get('children', []):
                visit(child, world[i])
        for root in src.doc['scenes'][0]['nodes']:
            visit(root, np.eye(4))
        for spec in meta['rotors']['nodes']:
            axis = world[src.index(spec['name'])][:3, 1]
            assert axis / np.linalg.norm(axis) @ expected > .999, (spec['name'], tilt)


def test_nacelles_turn_on_their_wing_or_pylon_and_ducts_behind_their_fans():
    src, meta = shelf('nasa_multi_tiltrotor')
    for h in meta['rotors']['tilt']['nodes']:
        i = src.index(h['name'])
        rotor = next(c for c in src.nodes[i]['children'] if src.nodes[c]['name'].startswith('AeroDT_Rotor_'))
        # the pivot left the hub (the 2026-09 rig turned a 2.3 m nacelle about its propeller) for the structure
        assert np.linalg.norm(src.world[i][:3, 3] - src.world[rotor][:3, 3]) > .3, h['name']
    for asset_id in ('nasa_tiltduct_cross', 'nasa_tiltduct_direct'):
        src, meta = shelf(asset_id)
        for h in meta['rotors']['tilt']['nodes']:
            i = src.index(h['name'])
            rotor = next(c for c in src.nodes[i]['children'] if src.nodes[c]['name'].startswith('AeroDT_Rotor_'))
            w = src.world[rotor]
            shaft = w[:3, 1] / np.linalg.norm(w[:3, 1])
            behind = (src.world[i][:3, 3] - w[:3, 3]) @ shaft
            assert behind < -.2, (asset_id, h['name'], behind)     # the spindle is in the strut plane, not the fan's
            names = {src.nodes[c]['name'] for c in src.nodes[src.parent[i]].get('children', [])}
            assert any(n.endswith('_trunnion') for n in names), h['name']


def test_the_tilting_wing_clears_the_cabin_roof_at_every_tilt():
    src, meta = shelf('nasa_tiltwing')
    h = next(x for x in meta['rotors']['tilt']['nodes'] if x['name'] == 'AeroDT_MainWing_Tilt')
    i = src.index(h['name'])
    pivot = src.world[i][:3, 3]
    axis = src.world[src.parent[i]][:3, 0] / np.linalg.norm(src.world[src.parent[i]][:3, 0])
    wing = points(src, src.index('VSP_Wing_1'))
    body = points(src, src.index('VSP_Fuselage'))
    worst = math.inf
    for tilt in range(0, 91, 15):
        a = math.radians(tilt * h['sign'] + h['offset_deg'])
        rel = wing - pivot
        q = pivot + rel * math.cos(a) + np.cross(axis, rel) * math.sin(a) + np.outer(rel @ axis, axis) * (1 - math.cos(a))
        for p in q[np.abs(q[:, 2]) < .9][::4]:
            col = body[(np.abs(body[:, 0] - p[0]) < .08) & (np.abs(body[:, 2] - p[2]) < .08)]
            if len(col):
                worst = min(worst, p[1] - col[:, 1].max())
    assert worst > .04, worst


@pytest.mark.parametrize('asset_id', IDS)
def test_red_to_port_green_to_starboard(asset_id):
    src, meta = shelf(asset_id)
    lights = {src.nodes[i]['name']: src.world[i][:3, 3] for i in src.world if src.nodes[i].get('name', '').startswith('AeroDT_Light_')}
    assert lights['AeroDT_Light_Port'][2] < 0 < lights['AeroDT_Light_Starboard'][2]
    names = {m['name']: m for m in src.doc['materials']}
    assert names['NASA_Light_Red']['emissiveFactor'][0] > .9 and names['NASA_Light_Green']['emissiveFactor'][1] > .9


@pytest.mark.parametrize('kind', sorted(RB.KINDS))
@pytest.mark.parametrize('turn', [1, -1])
def test_a_blade_is_closed_leads_into_its_turn_and_is_pitched_up(kind, turn):
    v, tris = RB.blade(kind, 2.0, 4, 0.0, turn, root=.35, hub=.25, tip_band=.06)
    every = np.concatenate([t for t in tris.values() if len(t)])
    assert RB.signed_volume(v, every) > 0
    # the blade lies along +X; it moves along turn * (Y x X) = -turn * Z: the leading edge is on that side and higher
    mid = v[(np.abs(v[:, 0] - 1.5) < .08)]
    lead = mid[np.argmax(-turn * mid[:, 2])]
    trail = mid[np.argmin(-turn * mid[:, 2])]
    assert lead[1] > trail[1]
    if len(tris['strip']):
        centre = v[tris['strip']].mean((0, 1))
        assert -turn * centre[2] > 0


def test_solidity_sets_the_chord():
    k, c75 = RB.design('heli', 5.0, 4)
    assert c75 == pytest.approx(.075 * math.pi * 5.0 / 4)
    # a many-bladed proprotor carries more solidity than the kind's floor
    k8, c8 = RB.design('proprotor', 1.4, 8)
    assert k8['sigma'] == pytest.approx(.2) and c8 == pytest.approx(.2 * math.pi * 1.4 / 8)
