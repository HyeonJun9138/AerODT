"""EVTOL-only reflectance repair must leave geometry, rig and atlas untouched."""
import copy
import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

def tool():
    spec = importlib.util.spec_from_file_location('evtol_finish', ROOT / 'tools/visual_assets/repair_evtol_finish.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def test_finish_is_shared_and_idempotent_without_changing_other_materials():
    source = {'materials': [{'name': 'evtol_mat', 'doubleSided': True,
        'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'roughnessFactor': .75, 'metallicFactor': 0},
        'extensions': {'KHR_materials_specular': {'specularColorFactor': [2, 2, 2]}, 'KHR_materials_ior': {'ior': 1.52}}},
        {'name': 'unrelated', 'pbrMetallicRoughness': {'metallicFactor': 1}}],
        'nodes': [{'name': 'rotor', 'rotation': [0, 0, 0, 1]}]}
    before = copy.deepcopy(source)
    fixed = tool().repair(source)
    assert source == before
    assert fixed['materials'][1] == before['materials'][1]
    assert fixed['nodes'] == before['nodes']
    material = fixed['materials'][0]
    assert material['pbrMetallicRoughness']['baseColorTexture'] == {'index': 0}
    assert material['extensions'] == {'KHR_materials_specular': {'specularFactor': .25}}
    assert material['pbrMetallicRoughness']['roughnessFactor'] == .55
    assert tool().repair(fixed) == fixed

def test_source_and_flight_receive_identical_finish():
    mod = tool()
    source = {'materials': [{'name': 'evtol_mat', 'extensions': {'KHR_materials_ior': {'ior': 1.52}}}]}
    flight = {'materials': [{'name': 'evtol_mat'}]}
    assert mod.repair(source)['materials'] == mod.repair(flight)['materials']

def test_published_evtol_pair_has_same_finish_and_valid_digests():
    import hashlib
    import json
    import struct
    directory = ROOT / 'models/visual_assets/aircraft/civilian/amvlab_evtol'
    meta = json.loads((directory / 'asset.json').read_text(encoding='utf-8'))
    materials = []
    redesigned = 'airframe' in meta['flight_visual']
    for key in ('model', 'flight_visual'):
        binary = (directory / meta[key]['path']).read_bytes()
        assert hashlib.sha256(binary).hexdigest() == meta[key]['sha256']
        assert len(binary) == meta[key]['bytes']
        size = struct.unpack_from('<I', binary, 12)[0]
        document = json.loads(binary[20:20+size])
        if key == 'flight_visual' and redesigned:
            # build_amvlab_airframe replaces the old exterior atlas with painted panels.
            drawn = {primitive['material'] for mesh in document['meshes'] for primitive in mesh['primitives']}
            finishes = {document['materials'][index]['name']: document['materials'][index] for index in drawn}
            assert 'evtol_mat' not in finishes
            assert 'KHR_materials_clearcoat' in document['extensionsUsed']
            for name in ('AMV | Pearl white paint', 'AMV | Deep blue metallic paint', 'AMV | Silver line'):
                paint = finishes[name]
                assert paint['extensions']['KHR_materials_clearcoat']['clearcoatFactor'] == 1
                assert len(paint['pbrMetallicRoughness']['baseColorFactor']) == 4
                assert 0 <= paint['normalTexture']['index'] < len(document['textures'])
            far = (directory / meta[key]['distant_path']).read_bytes()
            assert hashlib.sha256(far).hexdigest() == meta[key]['distant_sha256']
            assert len(far) == meta[key]['distant_bytes']
            continue
        material = next(m for m in document['materials'] if m['name'] == 'evtol_mat')
        materials.append(material)
        assert 'KHR_materials_specular' in document['extensionsUsed']
        if key == 'flight_visual' and 'exterior_refine' in meta[key]:
            # the flight model's paint was refined after (refine_amvlab_exterior.py, 2026-11-24): clear-coated
            assert material['extensions']['KHR_materials_specular']['specularFactor'] == .5
            assert material['extensions']['KHR_materials_clearcoat']['clearcoatFactor'] > 0
            assert 'KHR_materials_clearcoat' in document['extensionsUsed']
        else:
            assert material['extensions']['KHR_materials_specular']['specularFactor'] == .25
    if redesigned:
        assert len(materials) == 1
        assert 'baseColorTexture' in materials[0]['pbrMetallicRoughness']
    elif 'exterior_refine' not in meta['flight_visual']:
        assert materials[0] == materials[1]
    else:
        assert materials[0]['pbrMetallicRoughness']['baseColorTexture'] == materials[1]['pbrMetallicRoughness']['baseColorTexture']
    assert meta['flight_visual']['source_sha256'] == meta['model']['sha256']
    assert meta['thumbnail']['source_model_sha256'] == meta['flight_visual']['sha256']
    image = (directory / meta['thumbnail']['path']).read_bytes()
    assert hashlib.sha256(image).hexdigest() == meta['thumbnail']['sha256']
