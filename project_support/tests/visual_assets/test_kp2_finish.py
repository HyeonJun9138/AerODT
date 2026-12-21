"""The detail pass must fit the existing KP-2 shafts, seats, flight camera and draw budget."""
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
FLEET = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian"


@pytest.mark.parametrize('name', ['kp2a','kp2a_skid'])
def test_clock_rim_is_centred_on_the_printed_digits(name):
    from io import BytesIO
    from PIL import Image
    from glb_scene import accessor, read_glb
    from kp2_cabin_trim import F0, RIGHT, UP, OUT
    from build_kp2a_cockpit import panel_uv

    folder = FLEET / name
    spec = json.loads((folder/'asset.json').read_bytes())['flight_visual']
    doc, blob = read_glb(folder/spec['path'])
    trim, = [n for n in doc['nodes'] if n.get('name') == 'KP2A_cabin_precision_trim']
    points = np.vstack([accessor(doc, blob, p['attributes']['POSITION'])
                        for p in doc['meshes'][trim['mesh']]['primitives']])
    local = (points - F0) @ np.stack([RIGHT, UP, OUT], axis=1)
    b, a, depth = local.T
    rim = local[(abs(b-.3375)<.020) & (a>-.010) & (a<.045) & (abs(depth-.0012)<.0021)]
    assert len(rim) == 140
    centre = (rim.min(0) + rim.max(0)) / 2
    np.testing.assert_allclose(centre[:2], [.3375, .024], atol=1e-5)

    # Check the actual baked text too, even when the camera overlay is off.
    panel, = [m for m in doc['materials'] if m.get('name') == 'ck_panel']
    texture = doc['textures'][panel['emissiveTexture']['index']]
    view = doc['bufferViews'][doc['images'][texture['source']]['bufferView']]
    offset = view.get('byteOffset', 0)
    with Image.open(BytesIO(blob[offset:offset+view['byteLength']])) as image:
        uv = panel_uv(F0 + centre[0]*RIGHT + centre[1]*UP)
        x, y = np.rint(uv * image.size).astype(int)
        mask = np.asarray(image.crop((x-34, y-35, x+34, y+35)))[:, :, 1] > 45
        rows, cols = np.nonzero(mask)
        assert len(rows) > 12
        assert abs((rows.min()+rows.max())/2 - 35) < 4
        assert abs((cols.min()+cols.max())/2 - 34) < 4


@pytest.mark.parametrize('name', ['kp2a','kp2a_skid'])
def test_kp2a_tail_and_motor_ends_are_short_blunt_and_closed(name):
    from kp2_finish_mesh import FinishMesh
    base = FLEET / name
    spec = json.loads((base/'asset.json').read_bytes())['flight_visual']
    mesh = FinishMesh(base/spec['path'])
    for batch, centre, shoulder, limits in [('010',.002,-2.306,(.125,.16)),
            ('012',1.626,-1.427,(.08,.11)),('012',-1.624,-1.427,(.08,.11))]:
        p = mesh.one('MI_CarPaint_White','AeroDTStaticBatch_'+batch)
        v = p.world
        region = (np.abs(v[:,2]-centre)<.17)&(v[:,1]<1.78)
        length = shoulder-v[region,0].min()
        assert limits[0] < length < limits[1]
        # A broad shoulder must turn into a rounded face, without a spike or flat cut.
        width = np.ptp(v[region & (v[:,0] < shoulder),2])
        tip = v[region & (v[:,0] < shoulder-.85*length)]
        assert .54*width < np.ptp(tip[:,2]) < .85*width
        assert len(np.unique(tip[:,0].round(5))) >= 4
        tri = v[p.faces]
        tail = tri[region[p.faces].all(axis=1)&(tri[:,:,0].min(axis=1)<shoulder-.005)]
        # Count geometrical edges even where a material seam duplicates vertices.
        _, idx = np.unique(tail.reshape(-1,3).round(6),axis=0,return_inverse=True)
        idx = idx.reshape(-1,3)
        edges = np.stack((idx,np.roll(idx,-1,axis=1)),axis=-1).reshape(-1,2)
        points = np.unique(tail.reshape(-1,3).round(6),axis=0)
        edges = edges[(points[edges,0].min(axis=1)<shoulder-.015)]
        _, uses = np.unique(np.sort(edges,axis=1),axis=0,return_counts=True)
        assert np.all(uses==2)


@pytest.mark.parametrize('name', ['kp2a','kp2a_skid'])
def test_kp2a_cabin_glass_has_no_old_door_bars_or_duplicate_surface_seal(name):
    from kp2_finish_mesh import FinishMesh
    base = FLEET/name
    rig = json.loads((base/'asset.json').read_bytes())['flight_visual']
    scene = FinishMesh(base/rig['path'])
    panes = scene.select('MI_Glass_Windshield_Tinted')
    lit = [p for p in scene.surfaces if 'COLOR_1' in p.cols]
    assert rig['interior_finish']['light']['triangles'] == sum(len(p.faces)*p.instances for p in lit)
    assert len(scene.select('KP2A_door_gasket')) == 2
    for seal in scene.select('KP2A_door_gasket'):
        # Retain the glazing returns at the actual cut, not the old inset outline.
        tri = seal.world[seal.faces]
        assert np.all((abs(tri[:,:,0]-.1)<1e-5).all(1) |
                      (abs(tri[:,:,0]-.72)<1e-5).all(1) |
                      (abs(tri[:,:,1]-1.46)<1e-5).all(1))
    for part in scene.select('MI_CarPaint_KP2_Black_Inst') + scene.select('KP2A_cabin_rubber'):
        x,y,z = part.world.T
        assert not np.any((x>.14)&(x<1.31)&(abs(z)>.50)&(y>1.065)&(y<1.432))
    # Check actual two-skin coverage at the three former black bands on each side.
    for sign in (-1,1):
        for x in (.240,.905,1.078):
            hits = [set() for _ in range(3)]
            for p in panes:
                if p.name.startswith('KP2A_door_panel_') != (x<.72):
                    continue
                tri = p.world[p.faces]
                side = (tri[:,:,2]*sign>.50).all(1)
                labels = p.cols['TEXCOORD_1'][p.faces[:,0],0]
                for y, seen in zip((1.14,1.25,1.38), hits):
                    d = tri[:,:,:2]-[x,y]
                    e = np.roll(d,-1,axis=1)
                    cross = d[:,:,0]*e[:,:,1]-d[:,:,1]*e[:,:,0]
                    seen.update(labels[side & ((cross.min(1)>=0)|(cross.max(1)<=0))])
            assert hits == [{-21,-22}]*3


@pytest.mark.parametrize('name', ['kp2a','kp2a_skid'])
def test_both_door_frames_and_recessed_handles_are_on_the_moving_leaf(name):
    from kp2_finish_mesh import FinishMesh
    base = FLEET / name
    spec = json.loads((base/'asset.json').read_bytes())['flight_visual']
    mesh = FinishMesh(base/spec['path'])
    for sign in (-1,1):
        part, = [p for p in mesh.select('KP2A_pearl_paint') if p.name.startswith('AeroDTStaticBatch_')
                 and p.frame[2,3]*sign>.5]
        xyz = part.world[part.cols['TEXCOORD_1'][:,0]==-28]
        assert len(xyz)>400
        assert xyz[:,0].min()>=.098 and xyz[:,0].max()<.722
        assert xyz[:,1].max()>1.447 and xyz[:,1].min()<.76
        assert np.ptp(xyz[xyz[:,1]>1.18,2])>.04
        assert np.any((xyz[:,1]<1.0)&(sign*xyz[:,2]<.49))


@pytest.mark.parametrize('name', ['kp2a','kp2a_skid'])
def test_bulkhead_and_threshold_details_clear_the_baggage_and_cabin_path(name):
    from kp2_finish_mesh import FinishMesh
    base = FLEET/name
    data = json.loads((base/'asset.json').read_bytes())
    mesh = FinishMesh(base/data['flight_visual']['path'])
    trim = mesh.one('KP2A_cabin_precision_trim').world
    wall = trim[(trim[:,0]<-.54)&(trim[:,0]>-.61)&(abs(trim[:,2])<.32)&(trim[:,1]>1.)]
    assert len(wall)>200 and wall[:,1].max()<1.56
    for sign in (-1,1):
        sill = trim[(trim[:,0]>.28)&(trim[:,0]<.71)&(trim[:,1]>.734)&(trim[:,1]<.742)&
                    (trim[:,2]*sign>.41)&(trim[:,2]*sign<.53)]
        assert np.ptp(sill[:,0])>.32
        assert (sill[:,2]*sign).min()>.41


@pytest.mark.parametrize('name', ['kp2a','kp2a_skid'])
def test_preview_and_flight_assets_identify_the_same_kp2a_revision(name):
    base = FLEET / name
    meta = json.loads((base/'asset.json').read_bytes())
    rig = meta['flight_visual']
    for key in ('model','thumbnail','flight_visual'):
        record = meta[key]
        file = base / record['path']
        assert file.stat().st_size == record['bytes']
        assert hashlib.sha256(file.read_bytes()).hexdigest() == record['sha256']
    assert meta['thumbnail']['source_model_sha256'] == rig['sha256']
    assert hashlib.sha256((base/rig['distant_path']).read_bytes()).hexdigest() == rig['distant_sha256']
    assert (base/rig['distant_path']).stat().st_size == rig['distant_bytes']


def test_exact_indexing_cannot_merge_a_hard_normal_uv_or_colour_boundary():
    from kp2_finish_mesh import reindex
    pos = np.array([[0,0,0], [1,0,0], [0,1,0]] * 4, np.float32)
    normals = np.tile([0,0,1], (12,1)).astype(np.float32)
    normals[3,2] = -1
    colour = np.full((12,4), 255, np.uint8)
    colour[5,0] -= 1
    uv = np.zeros((12,2), np.float32)
    uv[4,1] = -.000001
    attributes = dict(POSITION=pos, NORMAL=normals, TEXCOORD_1=uv, COLOR_0=colour)
    triangles = np.arange(12).reshape(-1,3)[::-1]
    slim, index = reindex(attributes, triangles)
    assert len(slim['POSITION']) == 6
    assert index.dtype == np.uint16
    for name, column in attributes.items():
        assert slim[name].dtype == column.dtype
        assert np.array_equal(slim[name][index], column[triangles])


def test_large_detail_batch_never_wraps_the_16_bit_index():
    from kp2_finish_mesh import reindex
    values = np.arange(65538*3, dtype=np.float32).reshape(-1,3)
    t = np.arange(65538).reshape(-1,3)
    slim, index = reindex(dict(POSITION=values), t)
    assert index.dtype == np.uint32
    np.testing.assert_array_equal(slim['POSITION'][index], values[t])


def test_new_render_geometry_does_not_rebind_shared_mesh_instances_or_move_controls(tmp_path):
    from kp2_finish_mesh import FinishMesh, column
    from split_rotor_nodes import read_glb
    source = FLEET / 'kp2a' / 'flight_kp2a_batched_model.glb'
    before, payload = read_glb(source)
    scene = FinishMesh(source)
    path = tmp_path / 'indexed.glb'
    scene.write(path)
    after, binary = read_glb(path)
    assert len(after['meshes']) == len(before['meshes'])
    assert len(after['nodes']) == len(before['nodes'])
    for i, node in enumerate(before['nodes']):
        assert node == after['nodes'][i]
    for m, out in zip(before['meshes'], after['meshes']):
        assert len(m['primitives']) == len(out['primitives'])
        for a, b in zip(m['primitives'], out['primitives']):
            assert a.get('material') == b.get('material')
            for name, old in a['attributes'].items():
                def unpack(d, blob, prim, k):
                    array = column(d,blob,k)
                    return array[column(d,blob,prim['indices']).ravel()] if 'indices' in prim else array
                np.testing.assert_array_equal(unpack(before, payload, a, old),
                                              unpack(after, binary, b, b['attributes'][name]))
                assert before['accessors'][old].get('normalized') == after['accessors'][b['attributes'][name]].get('normalized')
    assert len(binary) <= len(payload)
    with pytest.raises(ValueError, match="source"):
        scene.write(source)


def test_trim_cross_sections_keep_their_normals_and_share_one_opaque_draw(tmp_path):
    from kp2_finish_mesh import FinishMesh
    from kp2_trim import Trim
    kit = Trim()
    kit.tube([[.1,0,0],[.2,0,0],[.27,.03,0]], .003, "454d58")
    kit.plate([0,0,0], [1,0,0], [0,1,0], .10, .11, .009, .0025, "bcd2d6")
    kit.head([.02,.02,.006], [0,0,1], .0034)
    scene = FinishMesh(FLEET / "kp2a" / 'flight_kp2a_batched_model.glb')
    count = len(scene.surfaces)
    kit.attach(scene, 'inspection')
    assert len(scene.surfaces) == count+1
    trim = scene.one('inspection')
    a,b,c = trim.world[trim.faces].swapaxes(0,1)
    normal = np.cross(b-a, c-a)
    assert np.min(np.linalg.norm(normal,axis=1)) > 1.e-12
    assert (np.sum(normal * trim.cols['NORMAL'][trim.faces].mean(axis=1),axis=1) > 0).all()
    assert 'COLOR_0' in trim.normalized
    assert np.all(trim.cols['TEXCOORD_1'][:,0] < 0)
    target = tmp_path / 'test.glb'
    scene.write(target)
    check = FinishMesh(target).one('inspection')
    assert np.allclose(check.world[check.faces],trim.world[trim.faces])


@pytest.mark.parametrize("name", ["kp2a", "kp2a_skid"])
def test_glazing_separates_reflection_and_transmission_without_fusing_the_doors(name):
    from kp2_finish_mesh import FinishMesh, unit
    from kp2_cabin_trim import fit_windows
    source = FLEET/name
    scene = FinishMesh(source / json.loads((source/'asset.json').read_bytes())['flight_visual']['path'])
    panels = scene.select('MI_Glass_Windshield_Tinted')
    assert len(panels) == 4
    mounts = [p.node for p in panels]
    before = [p.world[p.faces] for p in panels]
    fit_windows(scene)
    assert [p.node for p in panels] == mounts
    assert len({id(p) for p in mounts}) == 3
    for p,raw in zip(panels, before):
        a,b,c = raw.swapaxes(0,1)
        keep = np.linalg.norm(np.cross(b-a,c-a),axis=1)>2e-9
        np.testing.assert_array_equal(raw[keep], p.world[p.faces])
        uv = p.cols['TEXCOORD_0']
        tags = p.cols['TEXCOORD_1'][:,0]
        assert {-21,-22} <= set(tags) <= {-21,-22,-23}
        assert np.ptp(tags[p.faces],axis=1).max() == 0
        assert np.isfinite(uv).all() and np.min(np.ptp(uv,axis=0))>.2
        a,b,c = p.world[p.faces].swapaxes(0,1)
        normal = unit(np.cross(b-a,c-a))
        transformed = unit(p.cols['NORMAL'][p.faces]@np.linalg.inv(p.frame[:3,:3]))
        mask = tags[p.faces[:,0]] != -23
        assert (np.sum(transformed[mask]*normal[mask,None],axis=2)>.62).all()
        assert p.material['alphaMode']=='BLEND'
        assert 0 < p.material['pbrMetallicRoughness']['baseColorFactor'][3] < .25


def test_panel_hardware_sits_on_the_instrument_frame_and_keeps_viewing_apertures_clear():
    from kp2_trim import Trim
    from kp2_cabin_trim import fit_cockpit, F0, RIGHT, UP, OUT
    kit = Trim()
    fit_cockpit(kit)
    v = np.concatenate(kit.vertices)
    assert len(v)>300
    b, a, d = (v-F0)@RIGHT, (v-F0)@UP, (v-F0)@OUT
    for x in (-.207,0,.207):
        assert not np.any((abs(b-x)<.092)&(abs(a)<.072)&(d>.001)&(d<.10))
    assert not np.any((abs(b-.1035)<.184)&(abs(a+.138)<.036)&(d>-.0035)&(d<.10))
    assert not np.any((abs(b+.255)<.031)&(abs(a+.122)<.029)&(d>.0021)&(d<.10))
    for x in (-.304,.304):
        assert np.any((abs(x-b)<.003)&(abs(a-.069)<.004)&(d>.006))


def test_surface_details_conform_to_curved_skin_instead_of_floating_over_it():
    from kp2_outer_skin import Projection
    # Two layers, inclined surface. Any misses must stop a build, not draw a streak at z=0.
    p = np.array([[0,0,0],[1,0,.5],[0,1,.4]])
    cover = np.stack([p,p+[0,0,.75]])
    xy = [[.4,.2],[.25,.31]]
    for sign,level in [(1,.75),(-1,0)]:
        xyz, n = Projection(cover,2,sign).sample(xy)
        np.testing.assert_allclose(xyz, [[u,v,level+.5*u+.4*v]for u,v in xy])
        assert np.min(n[:,2]*sign) > .82
    with pytest.raises(ValueError,match="skin"):
        Projection(cover,2).sample([[1,1]])


@pytest.mark.parametrize("name", ["kp2a", "kp2a_skid"])
def test_motor_trim_follows_the_barrel_and_seats_on_the_boom(name):
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import Projection
    from kp2a_tilt_joint import lug_outline, lug_outer_w
    folder = FLEET / name
    rig = json.loads((folder / 'asset.json').read_bytes())['flight_visual']
    scene = FinishMesh(folder / rig['path'])
    for side in ('L', 'R'):
        p = next(s for s in scene.surfaces if s.name == f'KP2A_{side}_tilt_cowl')
        detail = p.cols['TEXCOORD_1'][:, 0] == -28
        w = p.world
        skin = w[p.faces[~detail[p.faces].any(axis=1)]]
        hub = next(s.frame[:3, 3] for s in scene.surfaces
                   if 'PublicParts_PropellerA_' in s.name and s.name.endswith('_' + side))
        # Measure each cooling bank against its own actual triangles, in the moving frame.
        slots = w[detail & (w[:, 0] > hub[0] - .09) & (w[:, 0] < hub[0] - .03)] - hub
        sectors = np.rint(np.arctan2(slots[:, 2], slots[:, 1]) * 6 / np.pi).astype(int) % 12
        assert len(np.unique(sectors)) == 10
        recess = detail & (p.cols["TEXCOORD_1"][:, 1] > -.025)
        assert recess.any() and (p.cols["TEXCOORD_1"][recess, 1] < 0).all()
        np.testing.assert_allclose(p.cols["COLOR_0"][recess, :3], .06, atol=1.e-6)
        for k in np.unique(sectors):
            angle = k * np.pi / 6
            c, s = np.cos(angle), np.sin(angle)
            frame = np.array([[1, 0, 0], [0, -s, c], [0, c, s]])
            pts = slots[sectors == k] @ frame.T
            hit, _ = Projection((skin - hub) @ frame.T, 2).sample(pts[:, :2])
            gap = pts[:, 2] - hit[:, 2]
            assert -.001 < gap.min() < 0 < gap.max() < .001
        ring = w[detail & (w[:, 0] < p.frame[0, 3] + .06)] - p.frame[:3, 3]
        assert .126 < abs(ring[:, 2]).max() < .132
        assert np.linalg.norm(ring[:, :2], axis=1).max() < .06

        # Brushed fork faces need one continuous reflection on each side.
        # The old fan had coincident triangles and opposing normals at its centre.
        u, v = lug_outline().mean(axis=0)
        plates = [q for q in scene.select('KP2A_brushed_steel') if q.name.startswith('AeroDTStaticBatch_')]
        for sign in (-1, 1):
            centre = p.frame[:3, 3] + [u, v, sign*lug_outer_w(u, v)]
            normals = np.concatenate([q.cols['NORMAL'][np.linalg.norm(q.world-centre, axis=1) < 1e-6]
                                      for q in plates])
            assert len(normals) == 1 and sign*normals[0, 2] > .95

        mount = scene.one('KP2A_cabin_precision_trim').world
        centre = next(s.frame[:3, 3] for s in scene.surfaces
                      if 'PublicParts_PropellerB_' in s.name and s.name.endswith('_' + side))
        rel = mount - centre
        seat = rel[(abs(rel[:, 0]) < .184) & (abs(rel[:, 2]) < .17) &
                   (rel[:, 1] > -.095) & (rel[:, 1] < .001)]
        assert len(seat) > 250
        assert np.ptp(seat[:,2]) > .325
        assert -.001 < seat[:,1].max() <= 0
        for sign in (-1, 1):
            assert np.min(seat[seat[:,2] * sign > .1, 1]) < -.035


@pytest.mark.parametrize("name", ["kp2a", "kp2a_skid"])
def test_spinners_and_wheel_details_keep_their_motion_frames(name):
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import fit_moving
    base = FLEET/name
    asset = json.loads((base/'asset.json').read_bytes())['flight_visual']
    scene = FinishMesh(base/asset['path'])
    def protected():
        return [(p.name,p.cols['POSITION'][p.faces].tobytes()) for p in scene.surfaces
                if 'blade' in p.finish or 'blur' in p.finish or 'control_surface' in p.name]
    rotor = protected()
    count = len(scene.surfaces)
    fit_moving(scene)
    assert len(scene.surfaces)==count
    assert protected()==rotor
    for rig in asset["rotors"]["nodes"]:
        spinner = next(p for p in scene.surfaces if p.name==rig['name'])
        assert len(spinner.faces)>450
        xy = spinner.cols['POSITION'][:,[0,2]]
        assert np.max(np.linalg.norm(xy,axis=1))*.72239 < .176
        assert "COLOR_0" in spinner.cols
    for p in scene.surfaces:
        if p.name.endswith('tilt_cowl') or p.finish=='KP2A_wheel_alloy':
            tags = p.cols['TEXCOORD_1'][p.faces,0]
            assert -28 in tags
            assert not np.any(np.ptp(tags,axis=1))
    counts = [len(p.faces) for p in scene.surfaces]
    fit_moving(scene)
    assert counts == [len(p.faces) for p in scene.surfaces]


# KP-2A 37.0 -> 37.5 MB (2026-12-14): the true-size cabin's seats, raised panel and moved overhead panel divide
# about 2,000 more faces in the cabin light bake (the published model is 37.14 MB, it was 36.79 MB).
@pytest.mark.parametrize("name,budget,draws", [
    ("kp2a",37_500_000,222), ("kp2a_skid",40_000_000,211), ("drone_kp2_mini",1_850_000,73)])
def test_production_finish_is_bounded_rebuildable_and_preserves_every_mount(tmp_path,name,budget,draws):
    from kp2_finish_mesh import FinishMesh
    from build_kp2_finish import finish_model
    source = FLEET/name
    entry = json.loads((source/'asset.json').read_bytes())
    spec = entry["vdt_visual" if name == "drone_kp2_mini" else "flight_visual"]
    path = source/spec["path"]
    check = hashlib.sha256(path.read_bytes()).hexdigest()
    result = tmp_path/"result.glb"
    stats = finish_model(name,path,result)
    assert stats['bytes']<budget
    assert stats['draws']<=draws
    assert check==hashlib.sha256(path.read_bytes()).hexdigest()
    old, new = FinishMesh(path), FinishMesh(result)
    name_to_matrix = {p.name:p.frame for p in new.surfaces}
    for p in old.surfaces:
        np.testing.assert_array_equal(name_to_matrix[p.name],p.frame)
    assert new.one("KP2C_precision_trim" if name=="drone_kp2_mini" else "KP2A_cabin_precision_trim")
    for p in new.surfaces:
        assert p.faces.max()<len(p.cols['POSITION'])
        assert np.isfinite(p.world).all()
        if "TEXCOORD_1" not in p.cols:
            continue
        t = p.cols['TEXCOORD_1'][:,0]
        if t.min()<0:
            assert t.max() <= -21 and t.min() >= -39
            assert (np.ptp(t[p.faces],axis=1)==0.).all()
    repeat = tmp_path/"repeat.glb"
    second = finish_model(name,result,repeat)
    assert second["triangles"]==stats["triangles"]
    assert second["draws"]==stats["draws"]
    assert second["sha256"]==stats["sha256"]
    with pytest.raises(ValueError, match="source"):
        finish_model(name,path,path)


def test_tangent_pass_orthogonalizes_degenerate_uvs_and_preserves_mirrored_chart_signs():
    from kp2_finish_mesh import normal_tangents
    from types import SimpleNamespace
    positions = np.array([[0,0,0],[1,0,0],[0,1,0]], np.float32)
    tri = np.array([[0,1,2],[0,3,2],[0,4,2]])
    sample = SimpleNamespace(
        cols=dict(POSITION=positions[[0,1,2,1,1]],
                  NORMAL=np.tile(np.float32([0,0,1]),(5,1)),
                  TEXCOORD_0=np.float32([[0,0],[1,0],[0,1],[-1,0],[0,0]])),
        faces=tri,material={"normalTexture":{"index":0}})
    normal_tangents([sample])
    t = sample.cols["TANGENT"][sample.faces]
    assert np.isfinite(t).all()
    np.testing.assert_allclose(np.linalg.norm(t[:,:,:3],axis=2),1,atol=1e-5)
    np.testing.assert_allclose(t[:,:,2],0,atol=1e-5)
    assert not np.ptp(t[:,:,3],axis=1).any()
    assert t[0,0,3] == -t[1,0,3]
    assert t[0,0,0]>.99 and t[1,0,0]<-.99


def test_homogeneous_tags_share_a_correctly_strided_buffer_without_affecting_the_accessors():
    from kp2_finish_mesh import _add, _reuse_constants, column
    doc=dict(accessors=[],bufferViews=[],meshes=[])
    buf=bytearray()
    for n,x in [(20,-26.),(50,-26.),(20,-28.)]:
        index = _add(doc,buf,np.tile(np.float32([x,.13]),(n,1)))
        doc["meshes"].append({"primitives":[{"attributes":{"TEXCOORD_1":index}}]})
    _reuse_constants(doc)
    a,b,c = doc['accessors']
    assert a["bufferView"]==b['bufferView']!=c['bufferView']
    assert doc['bufferViews'][b['bufferView']]['byteStride']==8
    for i, n in enumerate((20,50,20)):
        tag = column(doc,buf,i)
        assert tag.shape==(n,2)
        assert tag[0,0] == (-26 if i<2 else -28)

def test_side_bead_and_pedal_treads_clear_the_existing_liner_and_do_not_accumulate():
    from kp2_cabin_trim import fit_footwell, fit_seals
    from kp2_finish_mesh import FinishMesh
    from kp2_trim import Trim
    from kp2_outer_skin import Projection
    src = FLEET/'kp2a'
    scene = FinishMesh(src/json.loads((src/'asset.json').read_bytes())['flight_visual']['path'])
    fit_footwell(scene, Trim())
    pedals = scene.one('ck_tread')
    p = pedals.world.copy()
    assert p[:,1].min()>.664 and p[:,0].max()<2.164
    assert np.cov(p[:,:2].T)[0,1]>0, 'pedal treads must face the pilot above them'
    kit = Trim()
    fit_footwell(scene, kit)
    np.testing.assert_array_equal(p, pedals.world)
    positions = np.concatenate(kit.vertices)
    assert positions[:,0].min()<1.86 and positions[:,0].max()>2.22
    assert positions[:,1].min()>.51
    # The inboard finish must be visible over, never just inside, the sidewall.
    kit = Trim()
    fit_seals(kit)
    tri = np.concatenate([p.world[p.faces] for f in ('KP2A_cabin_liner','KP2A_cabin_lower')
                          for p in scene.select(f)])
    for sign in [-1,1]:
        def closest(tris):
            local = tris[sign*tris[...,2].mean(axis=1)>.34]
            hits,_ = Projection(local,2,-sign).sample([[1.42,.991],[1.61,.984],[1.79,.961],[1.995,.887]])
            return sign*hits[:,2]
        trim = np.concatenate(kit.vertices)[np.concatenate(kit.tris)]
        visible = closest(tri)-closest(trim)
        assert .003<visible.min() and visible.max()<.034

def test_nav_light_spill_stays_on_the_wingtips_and_is_rebuildable():
    from kp2_finish_mesh import FinishMesh
    from build_kp2_finish import _mark_materials
    src = FLEET/'kp2a'
    scene = FinishMesh(src/json.loads((src/'asset.json').read_bytes())['flight_visual']['path'])
    _mark_materials(scene)
    for name in ('MI_CarPaint_White','MI_CarPaint_Blue'):
        skin = max(scene.select(name),key=lambda p:len(p.faces))
        x,y,z = skin.world.T
        tag = skin.cols['TEXCOORD_1']
        spill = tag[:,1]
        assert spill.min()<-.5 and spill.max()>.5
        assert np.min(np.abs(z[spill!=0]))>3.23
        assert np.all(z[spill!=0]*spill[spill!=0]>0)
        _mark_materials(scene)
        np.testing.assert_array_equal(skin.cols['TEXCOORD_1'],tag)
    assert np.all(scene.one('KP2A_beacon_lens').cols['TEXCOORD_1'][:,0]==-39)

@pytest.mark.parametrize("aircraft", ["kp2a","kp2a_skid"])
def test_open_panel_leaves_room_for_the_step_and_a_passengers_shoulders(aircraft):
    from split_rotor_nodes import read_glb,read_accessor
    from static_mesh_batch import _active_worlds
    metadata=json.loads((FLEET/aircraft/'asset.json').read_bytes())
    visual=metadata['flight_visual']
    doc, binary = read_glb(FLEET/aircraft/visual['path'])
    scale=visual['display_extent_m']/visual['measured_extent_m']
    world=_active_worlds(doc)
    door=metadata['cockpit']['ground_door']
    for sign, side in [(1,'right'),(-1,'left')]:
        index=next(i for i,node in enumerate(doc["nodes"]) if node.get("name")==door["nodes"][side])
        pivot=world[index]
        angle=sign*np.deg2rad(door["open_deg"])
        s,c=np.sin(angle),np.cos(angle)
        turn=np.array([[c,0,s,0],[0,1,0,0],[-s,0,c,0],[0,0,0,1]])
        points=[]
        for j in doc["nodes"][index]['children']:
            if 'mesh' not in doc["nodes"][j]:
                continue
            pose=pivot@turn@np.linalg.inv(pivot)@world[j]
            for p in doc['meshes'][doc["nodes"][j]['mesh']]['primitives']:
                a=read_accessor(doc,binary,p['attributes']['POSITION'])
                points.append((a@pose[:3,:3].T+pose[:3,3])*scale)
        a=np.concatenate(points)
        frame=a[sign*a[:,2]>door['right_m']]
        clearance=frame[:,0].min()-door['forward_m']
        assert clearance > .295  # .548 m clear tread plus 12 mm centre offset
        # The door swings out 1.05 to 1.32 m as drawn 13.2 m across; at the true size (2026-12-14) 10/13.2 of that.
        assert 1.05*10/13.2 < (sign*frame[:,2]).max()-door['right_m'] < 1.32*10/13.2
        assert frame[:,1].max() < 2.75

def test_texture_replacement_never_resizes_the_array_backing_live_surface_views(tmp_path):
    from kp2_finish_mesh import FinishMesh
    from split_rotor_nodes import read_glb
    scene=FinishMesh(FLEET/'kp2a'/'flight_kp2a_batched_model.glb')
    dest=tmp_path/'repacked.glb'
    surface=scene.one('KP2A_occupant_01')
    view=scene.doc['images'][0]['bufferView']
    before=surface.cols['POSITION'].copy()
    checksum=hashlib.sha256(scene.binary).hexdigest()
    data=scene.doc['bufferViews'][view]
    image=bytes(scene.binary[data['byteOffset']:data['byteOffset']+data['byteLength']])
    scene.image_bytes[view]=image
    scene.write(dest)
    assert hashlib.sha256(scene.binary).hexdigest()==checksum
    np.testing.assert_array_equal(surface.cols['POSITION'],before)
    doc,raw=read_glb(dest)
    result=doc['bufferViews'][doc['images'][0]['bufferView']]
    assert raw[result['byteOffset']:result['byteOffset']+result['byteLength']]==image


def test_rounded_shell_flows_across_shared_edges_but_stops_at_a_panel_joint():
    from types import SimpleNamespace
    from kp2_finish_mesh import unit
    from kp2_outer_skin import round_shell
    # Two halves of a gently convex sheet. The diagonal is shared, the four
    # edges around it border open joints. No shift at a joint is allowed.
    corners = np.array([[-1,-1,0],[1,-1,0],[1,1,0],[-1,1,0]])*.02
    normals = unit(corners+[0,0,.16])
    def pair(split=False):
        f = np.array([[0,1,2],[0,2,3]])
        n = normals[f.ravel()].copy()
        if split:
            n[3:] = unit(np.array([.4,0,1.]))
        return SimpleNamespace(cols=dict(POSITION=corners[f.ravel()].astype('f'),
                                         NORMAL=n.astype('f')),faces=np.arange(6).reshape(2,3),
                               primitive={},frame=np.eye(4))
    part = pair()
    assert round_shell(part)
    points = part.cols['POSITION']
    assert len(part.faces)==8
    assert np.unique(points,axis=0).shape==(9,3)
    at_centre = np.linalg.norm(points[:,:2],axis=1)<1.e-6
    # For these endpoint normals, cubic midpoint rise = R*a²/(2*(R²+a²)).
    r, a2 = .16, 2.*.02**2
    np.testing.assert_allclose(points[at_centre,2], r*a2/(2.*(r*r+a2)),atol=1.e-8)
    assert (points[~at_centre,2]==0).all()
    assert not round_shell(part)
    assert len(part.faces)==8
    sharp = pair(True)
    round_shell(sharp)
    assert np.all(sharp.cols['POSITION'][:,2]==0)


def test_miniature_shell_has_continuous_highlights_without_moving_the_mounts_or_panel_cuts():
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import round_shell, orient_mould
    path = FLEET / 'drone_kp2_mini'
    scene = FinishMesh(path / json.loads((path/'asset.json').read_bytes())['vdt_visual']['path'])
    for p in (scene.one("Opaque white fuselage"), scene.one("Porcelain","Airframe")):
        orient_mould(p)
        original = p.world[p.faces].copy()
        if round_shell(p):
            new = p.world[p.faces].reshape(len(original),4,3,3)
            np.testing.assert_allclose(new[:,:3,0],original,atol=1.e-7)
            chord = (original+np.roll(original,-1,axis=1))*.5
            displacement = np.linalg.norm(new[:,3]-chord,axis=2)
            assert displacement.max()<=.00251
            if p.finish=='Opaque white fuselage':
                assert np.count_nonzero(displacement>.0002)>500
            def normals(t):
                return np.cross(t[...,1,:]-t[...,0,:],t[...,2,:]-t[...,0,:])
            assert (np.einsum('ijk,ik->ij',normals(new),normals(original))>=0.).all()
        assert not round_shell(p)
        verts=p.world[p.faces]
        a,b,c=verts.transpose(1,0,2)
        assert (np.einsum('ik,ijk->ij',np.cross(b-a,c-a),p.cols['NORMAL'][p.faces])>=-1.e-10).all()
        assert p.material.get("alphaMode","OPAQUE")=="OPAQUE"
        assert np.isfinite(p.world).all()
        np.testing.assert_allclose(np.linalg.norm(p.cols['NORMAL'],axis=1),1.,atol=1.e-5)
    assert np.ptp(scene.one("Porcelain","Airframe").world[:,0]) == pytest.approx(2.4,abs=1.e-5)


def test_kp2c_body_has_no_gap_between_the_solid_insert_and_the_lower_nose():
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import round_shell, close_mould
    folder = FLEET / 'drone_kp2_mini'
    scene = FinishMesh(folder / json.loads((folder/'asset.json').read_bytes())['vdt_visual']['path'])
    p = scene.one("Opaque white fuselage")
    round_shell(p)
    close_mould(p)
    assert not close_mould(p)
    assert p.material.get("alphaMode","OPAQUE")=="OPAQUE"
    # Every edge of the two closed solids has equal and opposite incidence.
    _,index = np.unique(p.world,axis=0,return_inverse=True)
    t = index.reshape(-1)[p.faces]
    edges = np.column_stack([t.ravel(),np.roll(t,-1,axis=1).ravel()])
    directed,counts = np.unique(edges,axis=0,return_counts=True)
    np.testing.assert_array_equal(np.unique(directed[:,::-1],axis=0),directed)
    assert np.all(counts==1)
    assert np.all(directed[:,0]!=directed[:,1])


def test_kp2c_daylight_reaches_open_surfaces_and_falls_under_a_real_wing():
    from kp2_outer_skin import sky_access
    # Two-sided plane above the viewer. Only the side facing the point
    # reflects the occluded hemisphere. No moving rotor baked into paint.
    flat = np.array([[[-.11,.06,-.11],[.11,.06,-.11],[.11,.06,.11]],
                     [[-.11,.06,-.11],[.11,.06,.11],[-.11,.06,.11]]])
    samples = np.array([[.0,.0,.0],[1.,0.,.0],[.0,.0,.0],[.0,.0,.0]])
    normals = np.array([[0,1,0],[0,1,0],[0,-1,0],[1,0,0]])
    f = sky_access(samples,normals,flat)
    assert f.shape==(4,) and np.all((f>=0.)&(f<=1.))
    assert f[0]<.78
    assert f[1]>.98 and f[2]==pytest.approx(1.)
    assert f[3]>f[0]
    np.testing.assert_allclose(sky_access(samples,normals,flat[:,::-1]),np.ones(4))
    np.testing.assert_allclose(sky_access(samples,normals,flat[:0]),np.ones(4))
    np.testing.assert_allclose(sky_access(samples,normals,flat*0),np.ones(4))


@pytest.mark.parametrize("code", ["FL","FR","RL","RR"])
def test_miniature_motor_finish_stays_on_the_original_shaft_and_wood_keeps_its_channel(code):
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import finish_motors
    folder = FLEET / 'drone_kp2_mini'
    scene = FinishMesh(folder / json.loads((folder/'asset.json').read_bytes())['vdt_visual']['path'])
    name = "DRONE_ROTOR_"+code
    p = scene.one("Motor bell",name)
    axis = 2 if code.startswith("F") else 1
    orig = p.cols['POSITION'][:,axis]
    blade = scene.one("Propeller",name)
    tips = scene.one("Blade tip",name)
    sweep = scene.one("Propeller sweep",name)
    keep = [(f.world.copy(),f.cols['TEXCOORD_1'].copy()) for f in (blade,tips,sweep)]
    draws = len(scene.surfaces)
    finish_motors(scene)
    count = len(p.faces)
    finish_motors(scene)
    assert count==len(p.faces)>620
    assert len(scene.surfaces)==draws
    r = np.linalg.norm(np.delete(p.cols['POSITION'],axis,axis=1),axis=1)
    assert r.max()==pytest.approx(.0362,abs=.00002)
    z = p.cols['POSITION'][:,axis]
    assert z.min()==pytest.approx(orig.min(),abs=1.e-6) and z.max()==pytest.approx(orig.max(),abs=1.e-6)
    assert np.unique(p.cols['COLOR_0'],axis=0).shape[0]>5
    assert np.isfinite(p.world).all()
    for f,(xyz,tags) in zip((blade,tips,sweep),keep):
        np.testing.assert_array_equal(f.cols['TEXCOORD_1'],tags)
        np.testing.assert_array_equal(f.world,xyz)
        if f is not sweep:
            grain = f.cols['TEXCOORD_0']
            assert np.ptp(grain[:,0])>.35 and np.ptp(grain[:,1])<.11


def test_miniature_seats_bridge_the_support_and_fixed_end_cap():
    from kp2_finish_mesh import FinishMesh
    folder = FLEET / 'drone_kp2_mini'
    rig = json.loads((folder / 'asset.json').read_bytes())['vdt_visual']
    scene = FinishMesh(folder / rig['path'])
    for code in ('FL', 'FR', 'RL', 'RR'):
        rotor = scene.one('Motor bell', 'DRONE_ROTOR_' + code)
        front = code.startswith('F')
        if front:
            mount = scene.one('Fastener', 'DRONE_TILT_' + code)
            points = mount.world[mount.cols['TEXCOORD_1'][:, 0] == -28]
        else:
            points = scene.one('KP2C_precision_trim').world
        # Measure in the local bearing frame. No collar should spin with the blades.
        axial = 2 if front else 1
        local = (points - rotor.frame[:3, 3]) @ rotor.frame[:3, :3]
        depth = local[:, axial] + (.0114 if front else 0.)
        radius = np.linalg.norm(np.delete(local, axial, axis=1), axis=1)
        near = (radius < .04) & (abs(depth) < .012)
        assert near.sum() > 140
        assert .034 < radius[near].max() < .0362
        assert depth[near].min() < (-.0036 if front else -.0045)
        assert .001 < depth[near].max() < .0038


def test_cable_retainer_feet_meet_the_underside_of_each_fixed_boom():
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import retainers
    from kp2_trim import Trim
    folder = FLEET / 'drone_kp2_mini'
    scene = FinishMesh(folder / json.loads((folder/'asset.json').read_bytes())['vdt_visual']['path'])
    p = scene.one("Carbon boom","Airframe")
    for sign in (-1,1):
        beam=p.world[p.world[:,0]*sign>0]
        kit=Trim(surface=27)
        retainers(kit,p,sign)
        attrs,_=kit.arrays()
        plate=attrs['POSITION']
        for direction in (-1,1):
            part=plate[plate[:,2]*direction>0]
            assert len(part)>0
            assert np.all(part[:,2]>beam[:,2].min()) and np.all(part[:,2]<beam[:,2].max())
            assert part[:,1].min()<beam[:,1].min()<part[:,1].max()
            assert np.ptp(part[:,1])<.0031


def test_pilot_kit_is_a_single_batch_at_the_grips_ears_and_lap():
    from kp2_cabin_trim import PILOT_SEAT, fit_pilot_equipment, grip_centres
    from kp2_trim import Trim
    from build_kp2a_cockpit import cockpit_record
    from kp2a_cabin_people import from_layout
    from kp2a_scale import GROWTH
    kit=Trim()
    controls=cockpit_record()[1]
    fit_pilot_equipment(kit,controls)
    columns,faces=kit.arrays()
    p=columns['POSITION']
    assert 1500 < len(faces) < 7500
    # The harness and headset follow the full-size pilot (true size, 2026-12-14); the inceptors stay put.
    aft=from_layout([[1.49,0.,0.]],PILOT_SEAT)[0,0]
    assert p[:,0].min()>aft and p[:,0].max()<1.953 and np.max(abs(p[:,2]))<.336
    assert np.isfinite(p).all()
    for part,target in grip_centres(controls).items():
        assert np.min(np.linalg.norm(p-target,axis=1))<.016*GROWTH       # the grips keep their metric size
        anchor=np.asarray(controls[part]['anchor'])
        foot=p[(abs(p[:,2]-anchor[2])<.035)&(abs(p[:,0]-anchor[0])<.04)]
        assert .8<foot[:,1].min()<.806
    for target in from_layout([[1.85,1.151,.012],[1.775,.867,0],[1.795,1.016,.046]],PILOT_SEAT):
        assert np.min(np.linalg.norm(p-target,axis=1))<.021*GROWTH


@pytest.mark.parametrize("name", ["kp2a","kp2a_skid"])
def test_every_quad_along_the_glazing_has_two_outward_triangles(name):
    from kp2_finish_mesh import FinishMesh, unit
    from kp2_cabin_trim import face_windscreen_lips
    src=FLEET/name
    mesh=FinishMesh(src/json.loads((src/'asset.json').read_bytes())['flight_visual']['path'])
    face_windscreen_lips(mesh)
    for label in ('KP2A_cabin_liner','KP2A_cabin_lower'):
        panel=next(a for a in mesh.select(label) if np.allclose(a.frame,np.eye(4)) and a.world[:,0].max()>2.37)
        tri=panel.world[panel.faces]
        c=tri.mean(axis=1)
        normal=unit(np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0]))
        side=(c[:,0]>1.65)&(c[:,1]>.63)&(abs((normal*unit(c*[0,1,1]-[0,1.05,0])).sum(1))<.065)
        assert sum(side)>200
        for h in (-1,1):
            front=side&(c[:,2]*h>0.)
            toward=np.c_[2.57-c[front,0],1.145-c[front,1],np.zeros(sum(front))]
            assert ((normal[front]*toward).sum(axis=1)>0.).all()
            shading=panel.cols['NORMAL'][panel.faces[front]].mean(axis=1)
            assert ((shading*normal[front]).sum(axis=1)>.70).all()
    assert face_windscreen_lips(mesh)==0


@pytest.mark.parametrize('name', ['kp2a', 'kp2a_skid'])
def test_wiper_follows_the_outer_laminate_after_uv_packing(name):
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import Projection
    folder = FLEET / name
    scene = FinishMesh(folder / json.loads((folder / 'asset.json').read_bytes())['flight_visual']['path'])
    trim = scene.one('KP2A_cabin_precision_trim')
    tags = trim.cols['TEXCOORD_1']
    moving = (tags[:, 0] == -28) & (tags[:, 1] > 2)
    assert moving.any() and 'TEXCOORD_0' in trim.normalized
    assert np.all(moving[trim.faces].any(1) == moving[trim.faces].all(1))
    v = trim.world[moving]
    d0, d3 = tags[moving, 1], v[:, 0]
    d1, d2 = 2. + trim.cols['TEXCOORD_0'][moving].T.astype(float) / 65535
    assert np.min([d0, d1, d2, d3]) > 2.28
    panes = scene.select('MI_Glass_Windshield_Tinted')
    glass = Projection(np.concatenate([p.world[p.faces[p.cols['TEXCOORD_1'][p.faces[:, 0], 0] == -21]]
                                       for p in panes]), 0)
    # Check the actual rubber contact edge and its back, including angles
    # between the four samples. A collapsed UV stream sends these inside.
    gap = d3 - glass.sample(v[:, 1:])[0][:, 0]
    lip = gap < -.005
    back = gap > .012
    assert lip.sum() > 75 and back.sum() > 200
    y, z = v[:, 1] - .650, v[:, 2] - .001273
    radius = np.hypot(y, z)

    # Project the actual outer windscreen into the design eye, then intersect
    # horizontal and descending rays. Use the blade ends from the packed mesh,
    # not a rectangle in screen space or the dimensions of the shader mask.
    eye = np.array(json.loads((folder / 'asset.json').read_bytes())['cockpit']['eye'])
    triangles = np.concatenate([p.world[p.faces[p.cols['TEXCOORD_1'][p.faces[:, 0], 0] == -21]]
                                for p in panes])
    inner, outer = radius[lip].min(), radius[lip].max()
    park = np.median(np.arctan2(z[lip], y[lip]))
    assert abs(np.degrees(park) - 34) < .1
    for rise in [-.03676, 0., .03676]:
        origin = eye + [0., rise, 0.]
        front = triangles - origin
        front = front[(front[:, :, 0] > .1).all(axis=1)]
        ahead = front[:, :, 0].copy()
        front[:, :, 0] = 1.
        projected = Projection(front / ahead[:, :, None], 0)
        az, el = np.radians(np.mgrid[-20:21:2, -12:1:2].reshape(2, -1))
        slopes = np.c_[np.tan(el) / np.cos(az), np.tan(az)]
        inv_depth = projected.sample(slopes)[0][:, 0]
        vertical, side = (origin[1:] + slopes / inv_depth[:, None] - [.65, .001273]).T
        radial = np.hypot(vertical, side)
        assert inner < radial.min() and radial.max() < outer
        assert np.abs(np.arctan2(side, vertical)).max() < park
    for angle in np.linspace(0, 2*park, 21):
        vertical = y*np.cos(angle) + z*np.sin(angle)
        side = z*np.cos(angle) - y*np.sin(angle)
        t = 3*np.clip((radius-vertical)/np.maximum(radius-y, .00001), 0, 1.4)
        x = (-d0*(t-1)*(t-2)*(t-3) + 3*d1*t*(t-2)*(t-3)
             - 3*d2*t*(t-1)*(t-3) + d3*t*(t-1)*(t-2))/6
        distance = x - glass.sample(np.c_[.650+vertical, .001273+side])[0][:, 0]
        assert distance[lip].max() <= 0 and distance[back].min() > .004
    face = trim.world[(tags[:, 0] == -27) & (tags[:, 1] == -2)]
    if name == 'kp2a_skid':
        np.testing.assert_allclose(face.mean(axis=0), [2.18758, .510, 0.], atol=1.e-5)
    else:
        assert not len(face)


def test_taxi_reflector_and_both_lenses_match_the_downward_beam_and_fixed_mount():
    from kp2_finish_mesh import FinishMesh, unit

    base = FLEET / 'kp2a'
    meta = json.loads((base / 'asset.json').read_bytes())['flight_visual']
    source = FinishMesh(base / meta['path'])
    lens = source.one('KP2A_taxi_light_lens_on')
    mount = lens.frame[:3, 3]
    np.testing.assert_allclose(mount, [2.178471, .357635, 0], atol=1e-6)
    np.testing.assert_allclose(lens.frame[:3,:3], np.eye(3)*meta['landing_gear']['light']['collapsed_scale'], atol=1e-8)
    xyz = lens.cols['POSITION']
    axis = unit(xyz.min(axis=0)+xyz.max(axis=0))
    np.testing.assert_allclose(axis, unit(np.array([1., -.14, 0.])), atol=2e-6)
    shell = np.concatenate([p.world for p in source.select('KP2A_gear_leg_paint')])-mount
    near = shell[np.linalg.norm(shell,axis=1)<.035]
    axial = near @ axis
    # The collapsed dark face sits proud of the painted bezel. On extension
    # the active lens projects clear of the dark face and the retaining ring.
    assert np.count_nonzero(abs(axial-.006)<3e-6)>22
    assert abs(np.max(axial)-.0075)<3e-6
    assert abs(np.max(lens.cols['POSITION'] @ axis)-.0092)<3e-6
    assert abs(axis[2])<1e-6


@pytest.mark.parametrize('name',['kp2a','kp2a_skid'])
def test_overhead_controls_use_only_their_own_levers(name):
    from kp2_finish_mesh import FinishMesh
    from build_kp2a_cockpit import OVERHEAD_SHIFT

    src = FLEET/name
    scene = FinishMesh(src/json.loads((src/'asset.json').read_bytes())['flight_visual']['path'])
    p = scene.one('ck_chrome')
    np.testing.assert_array_equal(p.frame, np.eye(4))
    switches = np.array([-.175,-.145,-.115,-.085,.145])
    for i,z in enumerate(switches):
        tag = p.cols['TEXCOORD_1']
        selected = (tag[:,0]==-36)&(tag[:,1]==i+1)
        assert not np.any(np.ptp(selected[p.faces].astype(int),axis=1))
        handle = p.world[selected]-OVERHEAD_SHIFT-[1.842,1.346,z]
        assert len(handle)>110
        assert np.max(np.linalg.norm(handle,axis=1))<.015
        assert np.min(handle[:,1])<-.013
        assert np.sign(handle[:,0].mean())==(-1 if i in (0,1,4) else 1)
    x,y,z=(p.world-OVERHEAD_SHIFT).T
    assert (p.cols['TEXCOORD_1'][(x<1.83)|(x>1.854)|(y<1.33),1]==0).all()

def test_equal_rotor_columns_share_storage_but_remain_independently_editable(tmp_path):
    from kp2_finish_mesh import FinishMesh
    source = FLEET / 'kp2a' / 'flight_kp2a_batched_model.glb'
    target = tmp_path / 'shared.glb'
    FinishMesh(source).write(target)
    result = FinishMesh(target)
    seen = {}
    saved = 0
    for part in result.surfaces:
        columns = {**part.cols, 'indices': part.faces}
        refs = {**part.primitive['attributes'], 'indices': part.primitive.get('indices')}
        for k, index in refs.items():
            if index is None:
                continue
            a = columns[k]
            key = k, a.dtype, a.shape, k in part.normalized, a.tobytes()
            ref, other = seen.setdefault(key, (index, a))
            if other is a:
                continue
            assert ref == index, (k, a.shape, part.name)
            assert not np.shares_memory(a, other)
            saved += a.nbytes
    assert saved > 1_000_000


def test_roof_pointers_occupy_independent_knobs_and_remain_inside_the_collar():
    from kp2_cabin_trim import fit_overhead
    from kp2_finish_mesh import FinishMesh
    from kp2_trim import Trim
    from build_kp2a_cockpit import OVERHEAD_SHIFT
    scene = FinishMesh(FLEET/'kp2a'/'flight_kp2a_batched_model.glb')
    kit = Trim(surface=27)
    fit_overhead(scene,kit)
    assert kit.surface == 27
    attrs,faces = kit.arrays()
    tag = attrs['TEXCOORD_1']
    for code,z in [(6,.085),(7,.115)]:
        moving=(tag[:,0]==-36)&(tag[:,1]==code)
        assert not np.ptp(moving[faces].astype(int),axis=1).any()
        points=attrs['POSITION'][moving]-OVERHEAD_SHIFT-[1.842,1.33965,z]
        assert len(points)>12
        assert -.003 < points[:,1].min() < -.0005
        assert points[:,1].max() < 0.
        assert points[:,0].min()<-.005 and points[:,0].max()<0.
        assert np.linalg.norm(points[:,[0,2]],axis=1).max() < .0075


def test_coaming_vents_clear_the_compass_and_windshield_envelope():
    from kp2_cabin_trim import F0, OUT, RIGHT, UP, fit_coaming
    from kp2_trim import Trim
    kit=Trim(surface=27)
    fit_coaming(kit)
    attrs,faces=kit.arrays()
    pos=attrs['POSITION']-F0
    depth,x,z=pos@-OUT,pos@UP,np.abs(pos@RIGHT)
    assert 0. < depth.min() < .14
    assert .192 < depth.max() < .202
    assert -.094 < x.min() < -.02 and .106 < x.max() < .119
    assert z.max()<.276
    roof = x>.105
    assert np.min(z[roof])>.025
    assert not np.any((depth>.188) & (x>.089) & (z>.26))
    assert 200 < len(faces) < 7500

@pytest.mark.parametrize("name",["kp2a","kp2a_skid"])
def test_guarded_toggle_caps_stay_below_the_closed_shroud_and_lenses_differ_from_shell(name):
    from kp2_cabin_trim import fit_overhead
    from kp2_finish_mesh import FinishMesh
    from kp2_trim import Trim
    from build_kp2_finish import _mark_materials
    src=FLEET/name
    scene=FinishMesh(src/json.loads((src/'asset.json').read_bytes())['flight_visual']['path'])
    fit_overhead(scene,Trim(surface=27))
    _mark_materials(scene)
    from build_kp2a_cockpit import OVERHEAD_SHIFT
    red=scene.one('ck_red')
    assert np.allclose(red.frame,np.eye(4))
    guards=red.world
    for z in (-.175,-.145,.085,.115,.145,.175):
        def bottom(q):
            q=q-OVERHEAD_SHIFT
            return q[(abs(q[:,0]-1.902)<.012)&(abs(q[:,2]-z)<.012)&(q[:,1]>1.31),1].min()
        assert .0018<bottom(scene.one('ck_chrome').world)-bottom(guards)<.0036
    fit_overhead(scene,Trim(surface=27))
    np.testing.assert_array_equal(red.world,guards)
    for code,material in enumerate(('ck_overhead','ck_lens_white','ck_shell','ck_red'),1):
        assert (scene.one(material).cols['TEXCOORD_1']==[-26,code]).all()

def test_grain_axis_stays_on_the_same_tip_when_exporter_splits_a_seam():
    from kp2_finish_mesh import FinishMesh
    from kp2_outer_skin import finish_motors
    folder=FLEET/'drone_kp2_mini'
    scene=FinishMesh(folder/json.loads((folder/'asset.json').read_bytes())['vdt_visual']['path'])
    finish_motors(scene)
    blade=scene.one("Propeller","DRONE_ROTOR_FL")
    expected=blade.cols["TEXCOORD_0"].copy()
    tip=scene.one("Blade tip","DRONE_ROTOR_FL")
    start=len(tip.cols["POSITION"])
    for key,values in tip.cols.items():
        tip.cols[key]=np.concatenate([values,values[tip.faces[0]]])
    tip.faces[0]=np.arange(start,start+3)
    finish_motors(scene)
    np.testing.assert_array_equal(blade.cols["TEXCOORD_0"],expected)

def test_roof_controls_keep_the_printed_legends_visible_at_the_original_eye():
    # In the overhead panel's own frame (it is drawn OVERHEAD_SHIFT away since 2026-12-14), from the layout eye.
    from kp2_cabin_trim import fit_overhead
    from kp2_finish_mesh import FinishMesh
    from kp2_trim import Trim
    from build_kp2a_cockpit import OVERHEAD_SHIFT
    scene = FinishMesh(FLEET/'kp2a'/'flight_kp2a_batched_model.glb')
    kit=Trim(surface=27)
    fit_overhead(scene,kit)
    attrs,faces=kit.arrays()
    eye=np.array([1.8,1.14,0.])
    pos=attrs['POSITION']-OVERHEAD_SHIFT
    keep=pos[:,1]<1.3494
    rays=pos[keep]-eye
    projected=eye+rays*((1.3494-eye[1])/rays[:,1:2])
    # The painted legends centre at x=1.892, 10 mm from each axis.
    for z in (-.175,-.145,.085,.115,.145,.175):
        q=projected[np.abs(projected[:,2]-z)<.012]
        assert np.min(np.abs(q[:,0]-1.892))>.00275


def test_build_orders_equal_attributes_identically_even_from_unsorted_source(tmp_path):
    from kp2_finish_mesh import FinishMesh
    from split_rotor_nodes import read_glb

    scene = FinishMesh(FLEET/'kp2a'/'flight_kp2a_batched_model.glb')
    for p in scene.surfaces[::2]:
        p.cols = dict(reversed(p.cols.items()))
    path = tmp_path / 'layout.glb'
    scene.write(path)
    doc, _ = read_glb(path)
    families = {}
    for mesh in doc['meshes']:
        for p in mesh['primitives']:
            keys = tuple(p['attributes'])
            assert keys[0:2] == ('POSITION','NORMAL')
            assert families.setdefault(frozenset(keys),keys) == keys
    assert len(families) >= 5


@pytest.mark.parametrize('model', ['kp2a', 'kp2a_skid', 'drone_kp2_mini'])
def test_published_geometry_uses_one_vertex_layout_for_each_attribute_set(model):
    from split_rotor_nodes import read_glb

    folder = FLEET / model
    meta = json.loads((folder / 'asset.json').read_bytes())
    visual = meta.get('flight_visual') or meta['vdt_visual']
    data, _ = read_glb(folder/visual['path'])
    order = [tuple(p['attributes']) for mesh in data['meshes'] for p in mesh['primitives']]
    assert len(set(order)) == len(set(map(frozenset,order)))
