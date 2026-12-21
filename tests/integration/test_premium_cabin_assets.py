"""Non-NASA premium cabin geometry and preservation regression tests."""
import copy,json,sys,shutil
from pathlib import Path
import pytest
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'tools/visual_assets'))
import build_premium_cabins as builder
from split_rotor_nodes import read_glb, write_glb
from build_uam_cabins import add_cabin


def make_cabin_input(asset_id, tmp_path, monkeypatch):
    """Recreate the pre-upgrade input privately, without an operator's old scratch directory."""
    source = builder.LIB / asset_id
    target = tmp_path / 'library' / asset_id
    target.mkdir(parents=True)
    document, binary = read_glb(source / 'model.glb')
    document.setdefault('materials', [])
    cockpit = add_cabin(document, binary, asset_id)
    write_glb(target / 'flight_model.glb', document, binary)
    meta = dict(asset_id=asset_id, flight_visual={'path':'flight_model.glb'}, cockpit=cockpit)
    (target / 'asset.json').write_text(json.dumps(meta), encoding='utf-8')
    monkeypatch.setattr(builder, 'LIB', target.parent)
    monkeypatch.setattr(builder, 'BACKUP', tmp_path / 'backup')
    return target

@pytest.mark.parametrize('asset_id',list(builder.LAYOUTS))
def test_premium_cabin_preserves_input_geometry_and_profile(asset_id, tmp_path, monkeypatch):
    rig, _ = read_glb(builder.LIB / asset_id / 'flight_model.glb')
    assert sum(n.get('name') == builder.VERSION for n in rig['nodes']) == 1
    make_cabin_input(asset_id, tmp_path, monkeypatch)
    builder.build(asset_id)
    original,binary=read_glb(builder.BACKUP/asset_id/'model.glb')
    current,current_binary=read_glb(builder.LIB/asset_id/'flight_model.glb')
    assert current_binary[:len(binary)]==binary
    for key in ('meshes','materials','accessors','bufferViews'):
        assert current[key][:len(original[key])]==original[key]
    for i,node in enumerate(original['nodes']):
        actual=copy.deepcopy(current['nodes'][i]); expected=copy.deepcopy(node)
        if node.get('extras',{}).get('cabin_role') in ('passenger_seat','pilot_seat') or node.get('name')=='Cabin_refinement_20260917':
            actual.pop('children',None);expected.pop('children',None)
        assert actual==expected
    before=json.loads((builder.BACKUP/asset_id/'asset.json').read_text(encoding='utf-8'))
    after=json.loads((builder.LIB/asset_id/'asset.json').read_text(encoding='utf-8'))
    for key in ('eye','screens','viewpoints','forward','up'):
        assert after['cockpit'].get(key)==before['cockpit'].get(key)
    assert sum(n.get('name')==builder.VERSION for n in current['nodes'])==1


def test_rebuild_is_idempotent_and_nasa_rejected(tmp_path,monkeypatch):
    asset='joby_s4'
    folder = make_cabin_input(asset, tmp_path, monkeypatch)
    builder.build(asset);first=(folder/'flight_model.glb').read_bytes()
    builder.build(asset);assert first==(folder/'flight_model.glb').read_bytes()
    with pytest.raises(AssertionError):builder.build('nasa_anything')


@pytest.mark.parametrize("step", ["premium", "glazing", "cabin", "flight"])
def test_historical_build_steps_cannot_overwrite_a_different_published_variant(step, tmp_path, monkeypatch):
    import build_flight_rigs as rigs
    import build_uam_cabins as cabins
    import clear_uam_glazing as glazing
    asset = "joby_s4"
    source = builder.LIB / asset
    directory = tmp_path / "library" / asset
    directory.mkdir(parents=True)
    for module in (builder, rigs, cabins):
        monkeypatch.setattr(module, "LIB", directory.parent)
    for module in (builder, cabins):
        monkeypatch.setattr(module, "BACKUP", tmp_path / "backup")
    metadata = json.loads((source / "asset.json").read_bytes())
    metadata["flight_visual"]["path"] = "current.glb"
    (directory / "asset.json").write_text(json.dumps(metadata), encoding="utf-8")
    (directory / "current.glb").write_bytes(b"current published visual")
    shutil.copy2(source / "model.glb", directory / "model.glb")
    shutil.copy2(source / "flight_model.glb", directory / "flight_model.glb")
    prior = {f.name: f.read_bytes() for f in directory.iterdir()}
    with pytest.raises(ValueError, match="flight_model.glb"):
        if step == "premium":
            builder.build(asset)
        elif step == "glazing":
            glazing.update_asset(directory)
        elif step == "cabin":
            cabins.build(asset)
        else:
            rigs.Rig(asset).finish("check")
    assert {f.name: f.read_bytes() for f in directory.iterdir()} == prior
    assert not (tmp_path / "backup").exists()
