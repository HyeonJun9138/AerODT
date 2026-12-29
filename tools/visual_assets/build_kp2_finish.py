"""Rebuild the three close-range flight visuals. Run into a separate staging folder.

From the checkout root, after the original cockpit, gear and livery passes:

    python tools/visual_assets/build_kp2_finish.py --output data/workspace/visual_assets/kp2_review

Use --refresh-people with the visual-assets Python environment to pose the
current walking cast on the seats. The published result itself can also be used as input.
With --kp2a-only, stage both KP-2A variants including distance models and previews.
No original CAD mesh, performance data or recorded state is written. Validate before release.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from fit_kp2a_cockpit import fitted
from kp2_cabin_trim import fit_coaming, fit_cockpit, fit_footwell, fit_overhead, fit_seals, fit_windows
from kp2_finish_mesh import FinishMesh, normal_tangents
from split_rotor_nodes import read_glb
from kp2_outer_skin import fit_airframe, fit_miniature, fit_moving, fit_wiper
from kp2_trim import Trim
from kp2a_body_finish import (clear_cabin_glazing, fair_tail, fit_body_joints,
                              fit_door_leaves, finish_cabin, pack_opaque_paint)


ROOT = Path(__file__).resolve().parents[2]
FLEET = ROOT/'models/visual_assets/aircraft/civilian'
TARGETS = {'kp2a': 'flight_visual','kp2a_skid': 'flight_visual','drone_kp2_mini':'vdt_visual'}
PAINT = ('MI_CarPaint_White', 'MI_CarPaint_Silver', 'MI_CarPaint_Blue', 'KP2A_pearl_paint',
         'KP2A_SKID_lower_slate', 'KP2A_SKID_cheat_line_teal', 'KP2A_SKID_pearl_trim',
         'Porcelain', 'Opaque white fuselage')
METAL = ('Motor bell', 'Motor cap', 'Machined metal', 'KP2A_gear_chrome', 'KP2A_gear_leg_paint',
         'KP2A_SKID_skid_satin_metal', 'KP2A_brushed_steel', 'KP2A_chrome_rod', 'MI_Metal_Steel')
CABIN_COAT = {'ck_overhead':1, 'ck_lens_white':2, 'ck_shell':3, 'ck_red':4}
COCKPIT = {'ck_warn':32, 'ck_caution':33, 'ck_led':34, 'ck_screen':35,
           'ck_metal':36,'ck_chrome':36, 'ck_black':37, 'ck_glare':37, 'ck_bezel':37}


def _wing_lights(scene):
    # Keep the navigation lens, its paint reflection and the moving surface
    # in the same model. Only two existing materials need variable masks.
    lamps = []
    for name,side in (("AircraftLight_Green",1),("AircraftLight_Red",-1)):
        for light in scene.select(name):
            xyz = light.world
            lamps.append(((xyz.min(axis=0)+xyz.max(axis=0))*.5,side))
    if not lamps:
        return
    for piece in scene.surfaces:
        if piece.finish not in ("MI_CarPaint_White","MI_CarPaint_Blue"):
            continue
        xyz = piece.world
        strength = np.zeros(len(xyz))
        for source,sign in lamps:
            d = np.linalg.norm(xyz-source,axis=1)
            strength += sign*np.maximum(0.,1.-(d/.30)**2)**2/(1.+(d/.094)**2)
        if np.any(strength):
            piece.cols['TEXCOORD_1'][:,1] = strength


def _mark_materials(scene):
    # The shader reads constant per-triangle labels at -21..-39. Existing
    # shaft UVs and colour/occlusion channels pass through unchanged.
    for p in scene.surfaces:
        name = p.finish
        if name=='ck_led':
            p.material['pbrMetallicRoughness']['baseColorFactor'] = [.106,.136,.131,1.]
            p.material['emissiveFactor'] = [.034,.049,.048]
        elif name in ('ck_warn','ck_caution'):
            p.material['emissiveFactor'] = [.11,.11,.11]
        if name in CABIN_COAT:
            if 'TEXCOORD_1' not in p.cols:
                p.tag(26)
            p.cols['TEXCOORD_1'][:,1] = CABIN_COAT[name]
            continue
        if 'TEXCOORD_1' in p.cols:
            tag = p.cols['TEXCOORD_1']
            tag[tag[:,0]==-24,1] = 0.
            continue
        if name in PAINT:
            p.tag(24)
        elif name in ('KADA_Logo_restored','VIBUM_Logo_restored','KP2A_stencils'):
            p.tag(38)
        elif name=='KP2A_beacon_lens' or name.startswith('AircraftLight_'):
            p.tag(39, 1. if name=='KP2A_beacon_lens' else 0.)
        elif name in METAL:
            p.tag(29,.78)
        elif name.startswith('ck_'):
            p.tag(COCKPIT.get(name,26))
        elif name in ('KP2A_tyre_rubber','KP2A_SKID_rubber','Elastomer','Carbon boom','Graphite composite'):
            p.tag(31)
        elif name.startswith('KP2A_occupant_'):
            p.tag(30,.85)
        elif name.startswith('KP2A_cabin_'):
            p.tag(30,.5)
    _wing_lights(scene)


def _digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _pilot_kit(surface, controls, seat, white_uv, weights):
    """Share the figure material and seat visibility, with no added draw or texture."""
    from kp2_cabin_trim import fit_pilot_equipment

    kit = Trim()
    moving = fit_pilot_equipment(kit, controls)
    attrs, triangles = kit.arrays()
    codes = np.full(kit.count, .85, np.float32)
    codes[moving['stick']] = 5.
    codes[moving['throttle']] = 9.
    # The upper straps reach the microphone's height in an upright pose.
    for part in moving["headset"]:
        codes[part] = 11.
    xyz = attrs["POSITION"]-seat
    surface.faces = np.vstack([surface.faces, triangles+len(surface.cols["POSITION"])]).astype(np.uint32)
    attrs["POSITION"] = xyz
    attrs["TEXCOORD_0"] = np.tile(np.rint(np.array(white_uv)*65535),(len(xyz),1))
    for key,col in surface.cols.items():
        surface.cols[key] = np.vstack([col,attrs[key].astype(col.dtype)])
    surface.tag(30, np.concatenate([weights, codes]))


def refresh_cast(scene, record, cache):
    """Re-bake just the five occupants; retain live seat nodes and material slots."""
    import kp2a_cabin_people as aboard
    import build_people as people

    doc = scene.doc
    from build_kp2a_cockpit import cockpit_record

    turn = aboard.SEATED
    controls = cockpit_record()[1]
    pilot_seat = np.array(next(n['translation'] for n in doc['nodes'] if n.get('name')==aboard.PILOT_NODE))
    record.update(cast_version=people.VERSION,version=aboard.VERSION)
    for name, item in [*record['passengers'].items(),(record['pilot']['node'],record['pilot'])]:
        key = item['figure']
        pilot = name == record['pilot']['node']
        slot = (key,tuple(pilot_seat) if pilot else None)
        if slot not in cache:
            cache[slot] = aboard.seated(key, controls=controls if pilot else None, seat=pilot_seat)
        figure = cache[slot]
        surface = scene.one(name.replace('Cabin_', 'KP2A_'), name+'_figure')
        positions = (figure['positions']+[0.,0.,aboard.HIP_FORWARD]) @ turn.T * aboard.UNIT
        rgba = np.c_[figure['colours'],np.ones(len(positions))]
        surface.cols = dict(POSITION=positions.astype(np.float32),
                            NORMAL=(figure['normals']@turn.T).astype(np.float32),
                            COLOR_0=np.uint16(np.rint(rgba*65535)),
                            TEXCOORD_0=np.uint16(np.rint(figure['uv']*65535)))
        surface.faces = figure['faces'].astype(np.uint32)
        surface.normalized = {'TEXCOORD_0','COLOR_0'}
        if pilot:
            _pilot_kit(surface, controls, pilot_seat, people.WHITE_UV, figure['inceptor_weights'])
            item['eye'] = aboard.seat_eye(pilot_seat, 1, figure)
            row = 0
        else:
            surface.tag(30, .85)
            row = aboard.PASSENGERS.index(key)+1
        neck = figure['neck_weights']
        active = np.flatnonzero(neck > 0)
        surface.cols['TEXCOORD_1'][active, 1] = 10.+2*row+neck[active]
        item.update(triangles=len(surface.faces),material=surface.finish)
        # Texture bytes belong to the existing image, so the render count
        # and texture sampler remain the same even after repeated builds.
        texture = surface.material['pbrMetallicRoughness']['baseColorTexture']['index']
        image = doc['images'][doc['textures'][texture]['source']]
        scene.image_bytes[image['bufferView']] = figure['texture']


def finish_model(asset_id, source, output, *, occupants=None, cast=None):
    if Path(source).resolve()==Path(output).resolve():
        raise ValueError('Output must differ from source')
    scene = FinishMesh(source)
    kit = Trim(surface=27)
    if asset_id=='drone_kp2_mini':
        fit_miniature(scene,kit)
        kit.attach(scene,'KP2C_precision_trim')
    elif asset_id in ('kp2a','kp2a_skid'):
        if occupants is not None:
            refresh_cast(scene, occupants, cast if cast is not None else {})
        fair_tail(scene)
        clear_cabin_glazing(scene)
        fit_windows(scene)
        fit_moving(scene)
        fit_door_leaves(scene)
        # The shared cockpit module (fit_kp2a_cockpit.py, 2026-12-29) carries its own bezels, brow and overhead
        # fittings. Only the pedal deck under it still belongs to this airframe.
        module = fitted(scene.doc)
        if not module:
            fit_cockpit(kit)
            fit_coaming(kit)
        fit_footwell(scene,kit,module)
        if not module:
            fit_overhead(scene,kit)
        fit_seals(kit)
        finish_cabin(kit)
        fit_body_joints(scene,kit)
        fit_airframe(scene,kit,asset_id=='kp2a_skid')
        kit.attach(scene,'KP2A_cabin_precision_trim')
        fit_wiper(scene)
        pack_opaque_paint(scene)
    else:
        raise ValueError("Unknown KP-2 airframe")
    _mark_materials(scene)
    normal_tangents(scene.surfaces)
    scene.write(output)
    return dict(bytes=Path(output).stat().st_size, sha256=_digest(output),
                triangles=sum(len(p.faces)*p.instances for p in scene.surfaces),
                draws=sum(p.instances for p in scene.surfaces))


def packed_light_counts(path):
    """Count the remaining light-baked faces and vertices after mesh edits."""
    doc, _ = read_glb(path)
    vertices = triangles = 0
    for node in doc['nodes']:
        if 'mesh' not in node:
            continue
        for p in doc['meshes'][node['mesh']]['primitives']:
            attrs = p['attributes']
            if 'COLOR_1' in attrs:
                vertices += doc['accessors'][attrs['COLOR_1']]['count']
                triangles += doc['accessors'][p.get('indices',attrs['POSITION'])]['count']//3
    return dict(vertices=vertices,triangles=triangles)


def boarding_profile(metadata, path):
    """Sample actual seating anchors. Interior models sit facing each other."""
    import kp2a_cabin_people as cast

    from build_kp2a_cockpit import cockpit_record
    visual, cabin = metadata['flight_visual'], metadata['cockpit']
    cabin['controls'] = cockpit_record()[1]
    scale = visual['display_extent_m']/visual['measured_extent_m']
    doc, _ = read_glb(path)
    nodes = {node.get('name'):node for node in doc['nodes']}
    seated = []
    for figure, view in zip(cast.PASSENGERS, cabin['viewpoints'], strict=True):
        x, y, z = nodes[view['occupant_node']]['translation']
        sign = view['forward'][0]
        seated.append(dict(figure=figure, forward_m=round(x*scale + sign*cast.HIP_FORWARD, 6),
                           right_m=round(z*scale, 6), facing_deg=0 if sign>0 else 180))
    # The pilot's camera is his own eye as he is seated with the controls (refresh_cast).
    eye = visual.get('cabin_people', {}).get('pilot', {}).get('eye')
    if eye:
        cabin['eye'] = eye
    # At 78° the outer door's curved trim left 16 mm to the walking
    # centreline. The same pivots at 96° clear the shoulder and stair.
    cabin['ground_door']['open_deg'] = 96
    cabin['ground_door']['cabin_path']['boarding'] = dict(
        version=1, run_m=1.68, treads=6, step_s=.51, aisle_mps=.62, seat_s=1.55,
        seat_top_m=round(cast.seat_top(),6), seats=seated)


def _write_asset(path,metadata,raw):
    text = json.dumps(metadata,ensure_ascii=b'\\u' in raw,indent=2)+'\n'
    path.write_bytes(text.replace('\n','\r\n' if b'\r\n' in raw else '\n').encode('utf-8'))


def _stage_variants(folder,metadata,raw):
    """Generate every derivative from the same verified rig, outside the live library."""
    spec = metadata['flight_visual']
    manifest = folder/'asset.json'
    def path(key):
        file = folder/spec[key]
        if file.resolve().parent!=folder.resolve():
            raise ValueError("Expected variant beside the flight model")
        return file

    def run(tool,*args):
        result = subprocess.run(['node',Path(__file__).with_name(tool),*args],
                                stdout=subprocess.PIPE,check=True)
        return json.loads(result.stdout)

    distant = run('build_kp2a_exterior_lod.cjs',path('path'),path('distant_path'),spec['sha256'],manifest)
    spec.update(distant_sha256=distant['sha256'],distant_bytes=distant['bytes'])
    if 'compact_path' in spec:
        _write_asset(manifest,metadata,raw)
        compact = run('build_kp2a_compact.cjs',manifest,path('compact_path'))
        spec.update(compact_sha256=compact['sha256'],compact_bytes=compact['bytes'],
                    compact_source_sha256=spec['distant_sha256'])
    with tempfile.TemporaryDirectory(dir=folder) as directory:
        report = run('render_aircraft_views.cjs','--model',path('path'),'--out',directory,
                     '--views','thumbnail,practice','--portrait','fitted','--validate','yes')
        if report['sha256']!=spec['sha256'] or report['errors'] or report['gltf']['warnings']:
            raise ValueError("Unverified aircraft preview")
        image = Path(directory)/'thumbnail.jpg'
        digest = _digest(image)
        filename = 'thumbnail_flight_'+digest[:12]+'.jpg'
        (folder/filename).write_bytes(image.read_bytes())
        (folder/'practice.webp').write_bytes((Path(directory)/'practice.webp').read_bytes())
        metadata['thumbnail'] = dict(path=filename,bytes=image.stat().st_size,sha256=digest,
            source_model_sha256=spec['sha256'],variant='flight',width=960,height=640,
            view='fitted front three-quarter',renderer='render_aircraft_views.cjs (three.js in headless Edge)')
    _write_asset(manifest,metadata,raw)


def build(source, output, *, refresh_people=False, kp2a_only=False):
    import aircraft_ground_footprint as ground
    from build_kp2a_cockpit import cockpit_record

    if source.resolve()==output.resolve():
        raise ValueError("Output fleet must differ from source")
    results, cast = {}, {}
    for name, key in TARGETS.items():
        if kp2a_only and name not in ('kp2a','kp2a_skid'):
            continue
        folder = output/name
        raw = (source/name/'asset.json').read_bytes()
        metadata = json.loads(raw)
        spec = metadata[key]
        model = source/name/spec['path']
        staged = folder/spec['path']
        if _digest(model)!=spec['sha256']:
            raise ValueError(f"Unverified source model for {name}")
        if staged.resolve().parent!=folder.resolve() or folder.resolve()==(source/name).resolve():
            raise ValueError("Expected a separate staging folder")
        # An older drawing carries the two outboard pivots. Always move the
        # pilot and exterior proxies with those pivots, even on a plain rebuild.
        occupants = None
        if key=='flight_visual' and (refresh_people or metadata['cockpit']['controls']!=cockpit_record()[1]):
            occupants = spec['cabin_people']
        result = finish_model(name,model,staged,occupants=occupants,cast=cast)
        spec['sha256'] = result['sha256']
        if key=='vdt_visual':
            spec['validation']['triangles'] = result['triangles']
        else:
            boarding_profile(metadata,staged)
            spec['bytes'] = result['bytes']
            # On the skid the library and the flight share the same file.
            # The wheel asset also has a separate original CAD conversion.
            if metadata.get('model',{}).get('path')==spec['path']:
                metadata['model'].update(bytes=result['bytes'],sha256=result['sha256'])
            spec['interior_finish']['light'].update(packed_light_counts(staged))
            if 'variant_of' in spec:
                spec['variant_of']['flight_sha256'] = results['kp2a']['sha256']
        _write_asset(folder/'asset.json',metadata,raw)
        if kp2a_only:
            _stage_variants(folder,metadata,raw)
        if key=='flight_visual':
            previous = ground.FLEET
            try:
                ground.FLEET = output
                ground.write(name)
            finally:
                ground.FLEET = previous
        results[name] = result
        print(name, json.dumps(result),flush=True)
    return results


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source",type=Path,default=FLEET)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--refresh-people",action="store_true",help="Re-seat the latest cast (requires Open3D)")
    parser.add_argument("--kp2a-only", action="store_true", help="Build only the wheel and skid KP-2A flight visuals")
    args = parser.parse_args()
    build(args.source,args.output,refresh_people=args.refresh_people,kp2a_only=args.kp2a_only)
