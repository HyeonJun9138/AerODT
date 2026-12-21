"""Cabin/glazing contracts; geometry and rig preservation are checked separately."""
import json, math, sys
from pathlib import Path
import pytest
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'tools/visual_assets'))
from split_rotor_nodes import read_glb
LIB=ROOT/'models/visual_assets/aircraft/civilian'
# kp2a: four since 2026-11-23 (two facing rows and a baggage bay; the kit's third row is retired).
# joby_s4, projectairsim_airtaxi, amvlab_evtol: as many full-size people as each holds since 2026-12-14
# (refit_uam_cabins.py): the Joby's published pilot and four, the AirTaxi's forward club row, three rows of two.
CAPACITIES={'joby_s4':4,'projectairsim_airtaxi':2,'kp2a':4,'amvlab_evtol':6,'x_57':4}
# The aircraft the September rig chain still builds (flight_model.glb: build_flight_rigs.py, build_uam_cabins.py,
# clear_uam_glazing.py). The KP-2A left it on 2026-11-30 and has no flight_model.glb; its cabin shell and glazing
# are checked by test_kp2a_cabin_liner.py and test_kp2a_refined_visual.py.
RIG_CHAIN=[asset_id for asset_id in CAPACITIES if asset_id!='kp2a']
@pytest.mark.parametrize('asset_id,capacity',CAPACITIES.items())
def test_cabin_seats_and_authored_scene_profile(asset_id,capacity):
 meta=json.loads((LIB/asset_id/'asset.json').read_text(encoding='utf-8'))
 assert 'cockpit' in meta
 p=meta['cockpit']; assert p['schema_version']==1
 assert p['passenger_seats']==capacity
 assert p['forward']==[1,0,0] and p['up']==[0,1,0]
 assert len(p['eye'])==3 and all(math.isfinite(v) for v in p['eye'])
 assert len(p['screens'])==3
 for screen in p['screens']:
  assert screen['center'][0]>p['eye'][0] and screen['width']>0 and screen['height']>0
 d,b=read_glb(LIB/asset_id/meta.get('flight_visual',meta['model'])['path'])
 roles=[n.get('extras',{}).get('cabin_role') for n in d['nodes']]
 assert roles.count('pilot_seat')==1 and roles.count('passenger_seat')==capacity
 assert sum(n.get('name')=='AeroDT_Cabin' for n in d['nodes'])==1
@pytest.mark.parametrize('asset_id',CAPACITIES)
def test_glazing_is_separate_from_opaque_airframe(asset_id):
 meta=json.loads((LIB/asset_id/'asset.json').read_text(encoding='utf-8'))
 d,b=read_glb(LIB/asset_id/meta.get('flight_visual',meta['model'])['path'])
 names={'joby_s4':'Joby | Tinted glazing','projectairsim_airtaxi':'AirTaxi_Glass','kp2a':'MI_Glass_Windshield_Tinted','amvlab_evtol':'AeroDT_Cabin_Glazing','x_57':'Dark blue cabin glass'}
 # the AMVLab designed again on its cabin rig (build_amvlab_airframe.py, 2026-12-16) draws its own glazing
 redesigned=asset_id=='amvlab_evtol' and 'airframe' in meta['flight_visual']
 if redesigned:names['amvlab_evtol']='AMV | Tinted glazing'
 glass=next((m for m in d['materials'] if m.get('name')==names[asset_id]),{})
 assert glass.get('alphaMode', 'OPAQUE') == 'BLEND'
 # the AMVLab's exterior refinement (refine_amvlab_exterior.py, 2026-11-24) gives it the KP-2A's tinted windshield
 if asset_id=='kp2a':
  # The weather-aware canopy is authored by kp2_cabin_trim.py.
  assert glass['pbrMetallicRoughness']['baseColorFactor']==pytest.approx([.083,.151,.192,.157])
  assert glass['pbrMetallicRoughness']['roughnessFactor']==pytest.approx(.066)
  assert glass['doubleSided'] and glass['extensions']['KHR_materials_clearcoat']['clearcoatFactor']>0
 elif asset_id=='amvlab_evtol' and 'exterior_refine' in meta['flight_visual'] and not redesigned:
  assert glass['pbrMetallicRoughness']['baseColorFactor']==pytest.approx([.051,.111,.168,.36])
  assert glass['pbrMetallicRoughness']['roughnessFactor']==pytest.approx(.17)
  assert glass['extensions']['KHR_materials_clearcoat']['clearcoatFactor']>0
 elif asset_id=='joby_s4' or redesigned:
  # the redrawn airframes (build_joby_airframe.py, 2026-11-25; build_amvlab_airframe.py, 2026-12-16) let the cabin
  # show through a dark tint
  red, green, blue, opacity = glass['pbrMetallicRoughness']['baseColorFactor']
  assert 0 < red < green < blue < .20 and .6 <= opacity <= .9
  assert not glass['doubleSided'] and glass['extensions']['KHR_materials_clearcoat']['clearcoatFactor'] > 0
  inner = next(m for m in d['materials'] if m.get('name') == ('AMV | Cabin-facing glazing' if redesigned else 'Joby | Cabin-facing glazing'))
  assert inner['alphaMode'] == 'BLEND' and not inner['doubleSided']
  assert inner['pbrMetallicRoughness']['baseColorFactor'][3] <= .20
 else:
  assert glass['pbrMetallicRoughness']['baseColorFactor']==pytest.approx([.82,.87,.90,.12])
  assert glass['pbrMetallicRoughness']['roughnessFactor']==pytest.approx(.12)
 assert glass['pbrMetallicRoughness']['metallicFactor']==0
 if asset_id=='amvlab_evtol':
  body=next(m for m in d['materials'] if m.get('name')==('AMV | Pearl white paint' if redesigned else 'evtol_mat'))
  assert body.get('alphaMode','OPAQUE')=='OPAQUE'


def test_joby_exterior_finish_retains_flight_rig_and_cabin_geometry(tmp_path):
    import hashlib
    import numpy as np
    from fit_cabin_floor import drawn
    from split_rotor_nodes import islands_of, read_accessor

    folder = LIB / 'joby_s4'
    meta = json.loads((folder / 'asset.json').read_text(encoding='utf-8'))
    flight = meta['flight_visual']
    source, original_binary = read_glb(folder / 'detailed_cabin_model.glb')
    # The current publish batches meshes. Check the non-batched operation at its own output.
    from build_joby_refined_visual import build
    build(folder / 'detailed_cabin_model.glb', tmp_path / 'refined.glb')
    document, binary = read_glb(tmp_path / 'refined.glb')
    assert flight['path'] != 'detailed_cabin_model.glb'
    assert flight['sha256'] == hashlib.sha256((folder / flight['path']).read_bytes()).hexdigest()
    assert meta['thumbnail']['source_model_sha256'] == flight['sha256']
    old_nodes, model_nodes = source['nodes'], document['nodes']
    assert model_nodes[1:len(old_nodes)] == old_nodes[1:]
    nose_gear = model_nodes[len(old_nodes):]
    assert [node['name'] for node in nose_gear] == ['Joby_nose_gear_mount', 'Joby_nose_gear_fork']
    assert model_nodes[0] == {**old_nodes[0], 'children': old_nodes[0]['children'] + [len(old_nodes), len(old_nodes) + 1]}
    assert binary.startswith(original_binary)
    for previous, current in zip(source['meshes'], document['meshes']):
        for old, new in zip(previous['primitives'], current['primitives']):
            assert new['attributes']['POSITION'] == old['attributes']['POSITION']
            assert new.get('indices') == old.get('indices')

    for rotor in flight['rotors']['nodes']:
        node = next(node for node in document['nodes'] if node.get('name') == rotor['name'])
        primitive, = document['meshes'][node['mesh']]['primitives']
        attrs = primitive['attributes']
        vertices = read_accessor(document, binary, attrs['POSITION'])
        indices = [value for value, in read_accessor(document, binary, primitive['indices'])]
        assert len(islands_of(vertices, indices)) == 5
        assert len(read_accessor(document, binary, attrs['TEXCOORD_0'])) == len(vertices)
        finish = document['materials'][primitive['material']]['pbrMetallicRoughness']
        assert 'baseColorTexture' in finish

    worlds = dict(drawn(document))
    for name, paint_marks in [('AeroDTExport_joby_s4', 2), ('Ground_door_left', 1), ('Ground_door_right', 1)]:
        index = next(i for i, node in enumerate(model_nodes) if node.get('name') == name)
        node = model_nodes[index]
        previous = source['meshes'][node['mesh']]['primitives']
        current = document['meshes'][node['mesh']]['primitives']
        added = current[len(previous):]
        markings = [p for p in added if document['materials'][p['material']]['alphaMode'] == 'MASK']
        assert len(markings) == paint_marks
        outer = [p for p in previous if source['materials'][p['material']]['name'] == '03_-_Default']
        inner = [p for p in added if document['materials'][p['material']]['name'] == 'Joby | Cabin-facing glazing']
        assert len(inner) == len(outer) > 0
        for outside, inside in zip(outer, inner):
            a = np.array(read_accessor(source, original_binary, outside['attributes']['POSITION']))
            b = np.array(read_accessor(document, binary, inside['attributes']['POSITION']))
            inset = (b - a) @ worlds[index][:3, :3].T
            assert np.linalg.norm(inset, axis=1) == pytest.approx(.002, abs=1e-6)
            front_indices = read_accessor(source, original_binary, outside['indices'])
            back_indices = read_accessor(document, binary, inside['indices'])
            assert back_indices == [front_indices[i + offset] for i in range(0, len(front_indices), 3)
                                    for offset in (0, 2, 1)]


def digest(value):
 import hashlib
 return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

@pytest.mark.parametrize('asset_id',RIG_CHAIN)
def test_original_geometry_rigs_and_textures_unchanged(asset_id):
 import hashlib,copy
 from collections import Counter
 from split_rotor_nodes import read_accessor
 baseline=json.loads((Path(__file__).with_name('uam_cabin_baseline.json')).read_text())[asset_id]
 d,b=read_glb(LIB/asset_id/'flight_model.glb')
 assert hashlib.sha256((LIB/asset_id/'model.glb').read_bytes()).hexdigest()==baseline['source_sha256']
 assert hashlib.sha256(b[:baseline['binary_length']]).hexdigest()==baseline['binary_sha256']
 assert digest(d['nodes'][:baseline['node_count']])==baseline['nodes_sha256']
 meshes=copy.deepcopy(d['meshes'][:baseline['mesh_count']])
 if asset_id=='amvlab_evtol':
  original=baseline['partitioned_primitive'];parts=meshes[0]['primitives']
  assert len(parts)==2
  def triangles(p):
   values=[v[0] for v in read_accessor(d,b,p['indices'])]
   return Counter(tuple(values[i:i+3]) for i in range(0,len(values),3))
  assert triangles(parts[0])+triangles(parts[1])==triangles(original)
  assert parts[0]['attributes']==original['attributes']==parts[1]['attributes']
  meshes[0]['primitives']=[original]
 assert digest(meshes)==baseline['meshes_sha256']

def test_kp2a_refined_model_keeps_the_original_and_the_full_detailed_cabin_input():
    import hashlib
    baseline = json.loads(Path(__file__).with_name('uam_cabin_baseline.json').read_bytes())['kp2a']
    folder = LIB / 'kp2a'
    flight = json.loads((folder / 'asset.json').read_bytes())['flight_visual']
    cabin = folder / 'detailed_cabin_model.glb'
    _, binary = read_glb(cabin)
    assert hashlib.sha256(binary[:baseline['binary_length']]).hexdigest() == baseline['binary_sha256']
    assert hashlib.sha256((folder / 'model.glb').read_bytes()).hexdigest() == flight['source_sha256'] == baseline['source_sha256']
    assert hashlib.sha256(cabin.read_bytes()).hexdigest() == flight['source_cabin_sha256'] == baseline['detailed_cabin_sha256']
    assert hashlib.sha256((folder / flight['path']).read_bytes()).hexdigest() == flight['sha256']

def test_builder_rejects_duplicate_cabin_input():
 import pytest
 from build_uam_cabins import add_cabin
 with pytest.raises(AssertionError,match='already contains'):
  add_cabin({'nodes':[{'name':'AeroDT_Cabin'}]},bytearray(),'joby_s4')

def test_metadata_eye_positions_are_aircraft_specific():
 eyes=[tuple(json.loads((LIB/id/'asset.json').read_text(encoding='utf-8'))['cockpit']['eye']) for id in CAPACITIES]
 assert len(set(eyes))==5

@pytest.mark.parametrize('asset_id',RIG_CHAIN)
def test_cockpit_shell_has_visible_interior_faces(asset_id):
 d,b=read_glb(LIB/asset_id/'flight_model.glb')
 assert all(m.get('doubleSided') is True for m in d['materials'] if m.get('alphaMode','OPAQUE')=='OPAQUE')

def test_airtaxi_three_screens_fit_forward_horizontal_70_degrees():
 meta=json.loads((LIB/'projectairsim_airtaxi'/'asset.json').read_text(encoding='utf-8'))
 profile=meta['cockpit'];eye=profile['eye']
 for screen in profile['screens']:
  far_side=abs(screen['center'][2]-eye[2])+screen['width']/2
  assert math.degrees(math.atan2(far_side,screen['center'][0]-eye[0]))<33

def test_x57_three_screens_fit_forward_horizontal_70_degrees():
 meta=json.loads((LIB/'x_57'/'asset.json').read_text(encoding='utf-8'))
 profile=meta['cockpit'];eye=profile['eye']
 for screen in profile['screens']:
  far_side=abs(screen['center'][2]-eye[2])+screen['width']/2
  assert math.degrees(math.atan2(far_side,screen['center'][0]-eye[0]))<33


@pytest.mark.parametrize('asset_id',RIG_CHAIN)
def test_clear_glazing_update_is_material_only_and_idempotent(asset_id,tmp_path):
 import copy,hashlib,shutil
 from clear_uam_glazing import update_asset,GLASS_NAMES
 target=tmp_path/asset_id;target.mkdir()
 for filename in ('flight_model.glb','asset.json','model.glb'):
  shutil.copy2(LIB/asset_id/filename,target/filename)
 before,binary=read_glb(target/'flight_model.glb')
 original=(target/'model.glb').read_bytes()
 meta=json.loads((target/'asset.json').read_text(encoding='utf-8'))
 # Exercise the old material tool only on its own intermediate rig in a private copy.
 meta['flight_visual']={'path':'flight_model.glb','rotors':meta['flight_visual']['rotors']}
 (target/'asset.json').write_text(json.dumps(meta),encoding='utf-8')
 update_asset(target)
 after,after_binary=read_glb(target/'flight_model.glb')
 assert binary==after_binary
 for i,m in enumerate(before['materials']):
  if m.get('name')==GLASS_NAMES[asset_id]:after['materials'][i]=copy.deepcopy(m)
 assert before==after  # Geometry, textures, rigs, cabin, and other materials.
 assert (target/'model.glb').read_bytes()==original
 result=json.loads((target/'asset.json').read_text(encoding='utf-8'))
 assert result['flight_visual']['sha256']==hashlib.sha256((target/'flight_model.glb').read_bytes()).hexdigest()
 assert result['flight_visual']['bytes']==(target/'flight_model.glb').stat().st_size
 for key in ('sha256','bytes','note'):
  result['flight_visual'].pop(key,None);meta['flight_visual'].pop(key,None)
 assert result==meta  # No cockpit/rotor/scale/capacity metadata reset.
 first=[(target/n).read_bytes() for n in ('flight_model.glb','asset.json')]
 update_asset(target)
 assert first==[(target/n).read_bytes() for n in ('flight_model.glb','asset.json')]
