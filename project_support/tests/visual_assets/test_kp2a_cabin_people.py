"""The people aboard the KP-2A (kp2a_cabin_people.py): its four passengers and its pilot are figures of the cast,
seated, under the nodes the page shows and hides."""
from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import build_people as people  # noqa: E402
import kp2a_cabin_people as aboard  # noqa: E402

ASSET = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian/kp2a'


def read_glb(path):
    raw = Path(path).read_bytes()
    size = struct.unpack('<I', raw[12:16])[0]
    return json.loads(raw[20:20 + size])


@pytest.fixture(scope='module')
def flight():
    meta = json.loads((ASSET / 'asset.json').read_bytes())
    return meta, read_glb(ASSET / meta['flight_visual']['path'])


def test_the_flight_model_seats_a_figure_of_the_cast_on_each_passenger_seat(flight):
    meta, doc = flight
    profile, record = meta['cockpit'], meta['flight_visual']['cabin_people']
    names = [node.get('name') for node in doc['nodes']]
    assert record['version'] == aboard.VERSION and profile['occupant_nodes'] == [f'Cabin_occupant_0{k}' for k in range(1, 5)]
    assert [record['passengers'][name]['figure'] for name in profile['occupant_nodes']] == list(aboard.PASSENGERS)
    for name in profile['occupant_nodes']:
        node = doc['nodes'][names.index(name)]
        assert node['children'] == [names.index(name + '_figure')], 'the figure and nothing else: the fifteen ellipsoids are let go'
        figure = doc['nodes'][node['children'][0]]
        mesh = doc['meshes'][figure['mesh']]
        triangles = sum(doc['accessors'][p['indices']]['count'] // 3 for p in mesh['primitives'])
        assert triangles == record['passengers'][name]['triangles'] > 3500
        material = doc['materials'][mesh['primitives'][0]['material']]
        assert 'baseColorTexture' in material['pbrMetallicRoughness'], 'its face comes with it'
        assert material.get('alphaMode', 'OPAQUE') == 'OPAQUE', 'the shade a walker leaves on the ground is not brought aboard'
    assert all(asset_id in people.ROLES['passenger'] for asset_id in aboard.PASSENGERS)


def test_the_pilot_is_a_node_of_its_own_that_the_page_can_hide_from_whoever_sits_there(flight):
    meta, doc = flight
    profile, record = meta['cockpit'], meta['flight_visual']['cabin_people']
    names = [node.get('name') for node in doc['nodes']]
    assert profile['pilot_node'] == record['pilot']['node'] == aboard.PILOT_NODE
    assert record['pilot']['figure'] == aboard.PILOT in people.ROLES['pilot']
    pilot = doc['nodes'][names.index(aboard.PILOT_NODE)]
    seat = doc['nodes'][names.index('Cabin_pilot')]
    assert pilot['translation'] == seat['translation'], 'on the pilot\'s seat'
    assert pilot['scale'] == [profile['occupant_default_scale']] * 3, 'drawn only when the page brings it to size, as a passenger is'
    assert pilot['children'] == [names.index(aboard.PILOT_NODE + '_figure')]
    cabin = next(node for node in doc['nodes'] if names.index('Cabin_pilot') in node.get('children', []))
    assert names.index(aboard.PILOT_NODE) in cabin['children']


def test_a_seated_figure_is_the_walking_one_posed_on_this_seat_and_lit_the_same_way():
    made = aboard.seated('aerodt_person_02')
    at, normal = made['positions'], made['normals']
    assert np.isfinite(at).all() and np.allclose(np.linalg.norm(normal, axis=1), 1.0, atol=1e-6)
    assert -0.01 < at[:, 1].min() < 0.03, 'feet on the cabin floor'
    assert 1.0 < at[:, 1].max() < 1.30, 'head under the cabin roof'
    assert at[:, 2].max() > 0.45, 'legs out ahead on a low seat'
    assert made['colours'].max() <= aboard.CABIN_SHADE + 1e-9
    spec = dict(people.CAST['aerodt_person_02'], extras=())
    assert len(made['faces']) == len(people.assemble(spec)['faces']), 'nothing carried aboard but the person'
    # the same normals the walking figure has, turned with the pose: a face is the smooth form here too
    body = people.assemble(spec)
    start, count = body['skull']
    turned = people.skinned_normals(body['normals'], body['weights'], body['joints'], people.sit_pose(0.2, seat=aboard.seat_top(), reach=aboard.REACH, recline=9.0))
    assert np.allclose(normal[start:start + count], turned[start:start + count], atol=1e-9)
    hands_on_inceptors = aboard.seated(aboard.PILOT, hands=(-12.0, 58.0))
    assert len(hands_on_inceptors['faces']) > 3500

@pytest.mark.parametrize('name', ['kp2a','kp2a_skid'])
def test_the_occupied_aircraft_and_deck_use_the_same_tailoring_and_textures(name):
    from split_rotor_nodes import read_glb as model
    f=ASSET.parent/name
    spec=json.loads((f/'asset.json').read_bytes())['flight_visual']
    assert spec['cabin_people']['cast_version']==people.VERSION
    doc,blob=model(f/spec['path'])
    for seat in [*spec['cabin_people']['passengers'].values(),spec['cabin_people']['pilot']]:
        key=seat['figure']
        asset=ASSET.parents[2]/people.CATEGORY/key
        person,data=model(asset/'model.glb')
        def atlas(m,d,index):
            v=m['bufferViews'][m['images'][index]['bufferView']]
            start=v['byteOffset']
            return d[start:start+v['byteLength']]
        match=next(m for m in doc['materials'] if m.get('name')==seat['material'])
        i=match['pbrMetallicRoughness']['baseColorTexture']['index']
        assert atlas(doc,blob,doc['textures'][i]['source'])==atlas(person,data,0)
        assert seat['triangles']>13000


def test_pilot_reaches_both_inceptors_without_elongating_either_arm():
    import build_kp2a_cockpit as cockpit
    from kp2_cabin_trim import grip_centres
    spec = people.CAST[aboard.PILOT]
    body = people.assemble(spec)
    origin = np.array([1.70,.55,0.])
    mounts = cockpit.cockpit_record()[1]
    grips = grip_centres(mounts)
    pose = aboard.pilot_pose(body, origin, grips)
    joints = people.world_matrices(body['joints'], pose, body['scale'])
    vertices = people.skinned(body['positions'],body['weights'],body['joints'],pose,body['scale'])
    to_cabin = lambda v: origin+(v+[0.,0.,aboard.HIP_FORWARD])@aboard.SEATED.T*aboard.UNIT
    from kp2a_scale import GROWTH          # the full-size hand, GROWTH times as large in file units as it was drawn
    spine = to_cabin(joints['spine'][:3, 3])
    neck = to_cabin(joints['neck'][:3, 3])
    assert -.045 < neck[0] - spine[0] < 0.
    assert joints['head'][2, 2] > .99
    for side,part in [('r','stick'),('l','throttle')]:
        names = [key+'_'+side for key in ('shoulder','elbow','wrist')]
        shoulder, elbow, wrist = [joints[k][:3,3] for k in names]
        np.testing.assert_allclose([np.linalg.norm(shoulder-elbow),np.linalg.norm(elbow-wrist)],
                                   np.array([people.UPPER_ARM,people.FOREARM])*body["scale"])
        grip = grips[part]
        hand = to_cabin(vertices[[a.get(names[-1],0)>.9 for a in body['weights']]])
        near = hand[np.linalg.norm(hand-grip,axis=1)<.026*GROWTH]
        assert len(near)>24, (part,len(near))
        assert np.ptp(near[:,0])>.020*GROWTH and np.ptp(near[:,2])>.018*GROWTH
        assert np.linalg.norm(to_cabin(wrist)-grip) < .068*GROWTH
        assert abs(mounts[part]['anchor'][2]) - .031 >= cockpit.CONSOLE_IN
        assert .83 < to_cabin(elbow)[1] < .985
        for name in names:
            np.testing.assert_allclose(np.linalg.det(pose[name]),1.,atol=1.e-7)
    bad = dict(grips,stick=np.array([2.4,.7,.4]))
    with pytest.raises(ValueError,match='reach'):
        aboard.pilot_pose(body, origin, bad)


@pytest.mark.parametrize('name', ['kp2a', 'kp2a_skid'])
def test_pilot_sits_against_the_seat_and_looks_from_the_published_eye(name):
    from glb_scene import accessor, read_glb as read_scene
    folder = ASSET.parent / name
    meta = json.loads((folder / 'asset.json').read_bytes())
    rig = meta['flight_visual']
    doc, blob = read_scene(folder / rig['path'])
    nodes = {n.get('name'): n for n in doc['nodes']}
    figure = nodes[aboard.PILOT_NODE + '_figure']
    primitive, = doc['meshes'][figure['mesh']]['primitives']
    xyz = accessor(doc, blob, primitive['attributes']['POSITION'])
    tags = accessor(doc, blob, primitive['attributes']['TEXCOORD_1'])[:, 1]
    # In seat coordinates the crown is above the hips, with the face forward.
    head = xyz[tags == 11]
    crown = head[head[:, 1] > head[:, 1].max() - .025]
    assert -.045 < np.median(crown[:, 0]) < .045
    eye = meta['cockpit']['eye']
    assert eye == rig['cabin_people']['pilot']['eye']
    local = np.asarray(eye) - nodes[aboard.PILOT_NODE]['translation']
    assert .05 < local[0] < .10
    assert head[:, 1].max() - local[1] == pytest.approx(
        aboard.EYE_BELOW_CROWN * people.CAST[aboard.PILOT]['height'] / 1.75 * aboard.UNIT, abs=1e-5)
    assert not np.any((tags == 11) & (xyz[:, 1] < .64))


def test_the_pilot_curls_each_hand_around_its_grip_in_the_exterior_pose():
    from build_kp2a_cockpit import cockpit_record
    from kp2_cabin_trim import grip_centres
    mounts = cockpit_record()[1]
    seat = np.array([1.70,.55,0.])
    body = aboard.seated(aboard.PILOT, controls=mounts, seat=seat)
    p = seat + (body['positions']+[0.,0.,aboard.HIP_FORWARD])@aboard.SEATED.T*aboard.UNIT
    from kp2a_scale import GROWTH          # hand and grips keep their metric size at the true size (2026-12-14)
    for part, grip in grip_centres(mounts).items():
        # Count close sectors in the actual grip cross section. A hand that
        # merely touches one side or passes through the handle fails here.
        axis = 1 if part=='stick' else 2
        local = p-grip
        section = np.delete(local[abs(local[:,axis])<.014*GROWTH],axis,axis=1)
        r = np.linalg.norm(section,axis=1)
        radius = (.0125 if part=='stick' else .011)*GROWTH
        contact = section[abs(r-radius)<.004*GROWTH]
        angles = np.arctan2(contact[:,1],contact[:,0])
        assert len(contact) >= 15, (part,len(contact))
        assert np.ptp(contact[:,0])>1.65*radius and np.ptp(contact[:,1])>1.65*radius
        assert (np.histogram(angles,bins=8,range=(-np.pi,np.pi))[0]>0).sum()>=5
        assert r.min() > radius - .0038*GROWTH


def test_pilot_arm_codes_follow_the_skin_and_only_rotate_the_moving_parts():
    from build_kp2a_cockpit import cockpit_record
    from kp2_cabin_trim import fit_pilot_equipment, grip_centres
    from kp2_trim import Trim
    controls=cockpit_record()[1]
    seat=np.array([1.70,.55,0.])
    body=aboard.seated(aboard.PILOT,controls=controls,seat=seat)
    tags=body['inceptor_weights']
    assert len(tags)==len(body['positions'])
    assert np.isfinite(tags).all() and set(np.unique(tags[tags<2]))=={np.float32(.85)}
    xyz=seat+(body['positions']+[0.,0.,aboard.HIP_FORWARD])@aboard.SEATED.T*aboard.UNIT
    grips=grip_centres(controls)
    kit=Trim()
    sections=fit_pilot_equipment(kit,controls)
    geometry,tri=kit.arrays()
    moving=np.zeros(len(geometry['POSITION']),np.int32)
    for index,part in enumerate(['stick','throttle']):
        start=2+4*index
        for lower in range(start,start+3):
            assert np.sum((tags>lower)&(tags<lower+1))>10
        assert (tags==start+3).sum()>360
        assert np.linalg.norm(xyz[tags==start+3]-grips[part],axis=1).max()<.123
        moving[sections[part]]=index+1
        assert np.min(np.linalg.norm(geometry['POSITION'][sections[part]]-grips[part],axis=1))<.016
    assert not np.ptp(moving[tri],axis=1).any()
    assert not np.any(moving[geometry['POSITION'][:,1]<.81])
    assert np.all(moving[geometry['POSITION'][:,1]>1.0]==0)
    assert set(moving)=={0,1,2}


def test_seated_head_follows_only_the_neck_and_head_bones():
    from build_kp2a_cockpit import cockpit_record
    seat=np.array([1.70,.55,0.])
    for i in (0, 2):
        body=aboard.seated(aboard.PILOT,controls=cockpit_record()[1],seat=seat) if not i else aboard.seated(aboard.PASSENGERS[i-1])
        w=body['neck_weights']
        assert len(w)==len(body['positions'])
        assert np.all((w>=0)&(w<=1))
        assert (w==1).sum()>700
        assert np.any((w>0)&(w<1))
        if i==0:
            assert np.all(body['inceptor_weights'][w>0]==np.float32(.85))
        assert body['positions'][w>0,1].min()>.72
        assert np.ptp(body['positions'][w==1],axis=0)[1]>.15
