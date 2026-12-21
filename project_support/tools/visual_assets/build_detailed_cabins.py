"""Refine the existing UAM interiors, without replacing exterior or flight rig."""
import argparse
import copy
import hashlib
import io
import json
import math
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image

from build_uam_cabins import LAYOUTS
from cabin_detail_geometry import Furniture, tangents
from fit_cabin_floor import drawn, local_matrix, NOT_BODY
from mesh_inside import Shell
from split_rotor_nodes import read_glb, write_glb, read_accessor, add_accessor

ROOT = Path(__file__).resolve().parents[3]
LIB = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian'
SOURCES = {name: 'cabin_section_fitted_model.glb' for name in ('joby_s4', 'kp2a', 'amvlab_evtol')}
SOURCES['projectairsim_airtaxi'] = 'turnaround_model.glb'
VERSION = 'detailed_cabin_20260923'


def texture(doc, binary, pixels, name):
    stream = io.BytesIO()
    Image.fromarray(np.uint8(np.clip(pixels, 0, 255))).save(stream, format='PNG')
    data = stream.getvalue()
    binary.extend(b'\0' * (-len(binary) % 4))
    at = len(doc['bufferViews'])
    doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(binary), 'byteLength': len(data)})
    binary.extend(data)
    image = len(doc.setdefault('images', []))
    doc['images'].append({'name': name, 'bufferView': at, 'mimeType': 'image/png'})
    sampler = len(doc.setdefault('samplers', []))
    doc['samplers'].append({'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497})
    index = len(doc.setdefault('textures', []))
    doc['textures'].append({'source': image, 'sampler': sampler})
    return index


def palette(doc, binary):
    # Small, shared, deterministic maps. No runtime procedural shader or light pass.
    rng = np.random.default_rng(923)
    y, x = np.mgrid[:256, :256]
    grain = rng.random((256, 256))
    weave = .5+.23*np.sin(x*np.pi/2)*np.sin(y*np.pi/2)+.12*grain
    maps = {}
    for name, field, strength in (('grain', grain, .22), ('weave', weave, .36)):
        base = np.repeat((224+field*26)[:, :, None], 3, axis=2)
        dx = (np.roll(field, -1, 1)-np.roll(field, 1, 1))*strength
        dy = (np.roll(field, -1, 0)-np.roll(field, 1, 0))*strength
        normal = np.stack([-dx, -dy, np.ones_like(dx)], axis=2)
        normal /= np.linalg.norm(normal, axis=2, keepdims=True)
        rough = np.stack([np.ones_like(field)*255, 213+field*35, np.zeros_like(field)], axis=2)
        maps[name] = [texture(doc, binary, base, name+'_albedo'), texture(doc, binary, (normal*.5+.5)*255, name+'_normal'), texture(doc, binary, rough, name+'_roughness')]
    materials = {}
    specs = [
        ('panel', [.035, .043, .049], .9, 0, 'grain'),
        ('rubber', [.014, .018, .020], .94, 0, 'grain'),
        ('leather', [.57, .53, .46], .84, 0, 'grain'),
        ('insert', [.49, .45, .39], .90, 0, 'grain'),
        ('liner', [.50, .48, .43], .98, 0, 'weave'),
        ('shell', [.35, .37, .36], .76, 0, 'grain'),
        ('carpet', [.055, .063, .065], 1, 0, 'weave'),
        ('belt', [.065, .073, .079], .98, 0, 'weave'),
        ('metal', [.38, .43, .45], .36, .78, None),
        ('stitch', [.68, .63, .54], .96, 0, None),
        ('light', [.95, .85, .65], .6, 0, None),
    ]
    for name, color, rough, metal, field in specs:
        material = {'name': VERSION+'_'+name, 'pbrMetallicRoughness': {'baseColorFactor': color+[1], 'roughnessFactor': rough, 'metallicFactor': metal}}
        if field:
            albedo, normal, packed = maps[field]
            material['pbrMetallicRoughness'].update(baseColorTexture={'index': albedo}, metallicRoughnessTexture={'index': packed})
            material['normalTexture'] = {'index': normal, 'scale': .35}
        # Baked low-intensity fill keeps deep indoor materials readable in Cesium's IBL.
        material['emissiveFactor'] = [v*(.42 if name == 'light' else .025) for v in color]
        materials[name] = len(doc['materials']); doc['materials'].append(material)
    return materials


def seat(f, m, s):
    def box(mat, at, size, radius=.03, rotation=0):
        f.box(m[mat], np.array(at)*s, np.array(size)*s, radius*s, rotation, grain=12/s)
    # Pedestal, seat-track runners and a sculpted cushion over a rigid lower shell.
    for side in (-1, 1):
        box('metal', [0, .045, side*.29], [1.08, .065, .06], .012)
        box('rubber', [-.06, .105, side*.29], [.54, .06, .11], .014)
    box('panel', [-.08, .24, 0], [.58, .28, .59], .08)
    box('shell', [.01, .40, 0], [1.01, .15, .96], .065)
    box('leather', [.035, .525, 0], [1.00, .25, .92], .12)
    box('insert', [.08, .633, 0], [.74, .04, .60], .018)
    # Backrest leans rearward (negative X). Shoulder wings blend into the headrest.
    tilt = math.radians(7)
    box('shell', [-.40, 1.06, 0], [.19, 1.18, .93], .08, tilt)
    box('leather', [-.325, 1.12, 0], [.23, .99, .86], .10, tilt)
    box('insert', [-.192, 1.14, 0], [.035, .71, .59], .016, tilt)
    box('leather', [-.185, .79, 0], [.14, .25, .65], .064)
    for side in (-1, 1):
        box('leather', [-.24, 1.10, side*.36], [.29, .88, .18], .088, tilt)
        box('metal', [-.425, 1.60, side*.16], [.035, .24, .035], .014)
        box('shell', [-.20, .74, side*.50], [.065, .30, .07], .024)
        box('panel', [.015, .925, side*.50], [.77, .14, .155], .06)
        box('belt', [.13, .670, side*.205], [.14, .027, .36], .009)
        # Welt seam on the cushion and two subtly contrasting backrest stitch lines.
        f.tube(m['stitch'], np.array([[.47,.60,side*.405],[.26,.65,side*.43],[-.23,.65,side*.43]])*s, .004*s, 6)
        for k in range(25):
            height = .90+k*.026
            box('stitch', [-.178-(height-1.05)*.12, height, side*.265], [.006, .014, .005], 0)
    box('leather', [-.38, 1.67, 0], [.255, .31, .66], .115)
    box('metal', [.14, .692, 0], [.16, .028, .13], .012)
    box('panel', [.143, .709, .004], [.105, .013, .076], .006)


def instrument_mount_surface(doc, binary, meta, s, floor):
    """Sample the acquired nose skin, not the constant centre-cabin floor.

    Both painted skin and glazing are needed where the rising belly meets the
    canopy. Interior furniture cannot be used as a boundary for its own fit.
    This runs only at asset-build time, never during a rendered flight.
    """
    nav = next(p for p in kit_screens(meta) if p['id'] == 'nav')
    x, y, _ = nav['center']
    ceiling = y-nav['height']*.65
    skin = []
    for i, world in drawn(doc):
        node = doc['nodes'][i]
        name = node.get('name', '')
        if name.startswith(('Cabin_', 'Premium_', VERSION)) or any(t in name.lower() for t in NOT_BODY):
            continue
        for p in doc['meshes'][node['mesh']]['primitives']:
            points = np.array(read_accessor(doc, binary, p['attributes']['POSITION']))
            points = points@world[:3, :3].T+world[:3, 3]
            ids = np.array(read_accessor(doc, binary, p['indices'])).ravel() if 'indices' in p else np.arange(len(points))
            faces = points[ids[:len(ids)//3*3]].reshape(-1, 3, 3)
            near = (faces.max(axis=1)[:, 0] > x-nav['height']*.8) & (faces.min(axis=1)[:, 0] < x+s*.45)
            skin.append(faces[near])
    shell = Shell(skin)
    vertices = shell.tri.reshape(-1, 3)[:, [0, 2]]

    def height(cx, cz, depth, width):
        low, high = np.array([cx-depth/2, cz-width/2]), np.array([cx+depth/2, cz+width/2])
        # Corners alone miss an interior crest of a triangulated shell. Include
        # the enclosed skin vertices and a bounded grid across the full shoe.
        samples = [[xx, zz] for xx in np.linspace(low[0], high[0], 17)
                   for zz in np.linspace(low[1], high[1], 17)]
        samples.extend(vertices[((vertices >= low) & (vertices <= high)).all(axis=1)])
        bottom = floor
        found = False
        for xx, zz in samples:
            hits = shell.reach([xx, floor, zz], 1)
            below = [] if hits is None else hits[hits < ceiling]
            if not len(below):
                # Some acquired skins have a gear-slot opening. The surrounding
                # footprint samples still bound the entire rigid mounting shoe.
                continue
            found = True
            bottom = max(bottom, float(max(below))+max(.003, s*.02))
        if not found:
            raise ValueError(f'No nose skin under instrument mounting footprint: {cx}, {cz}')
        return bottom

    return height


def kit_screens(meta):
    """The screens this kit's dashboard is built round. Where the KP-2A cockpit module has been transplanted into
    the cabin (build_realistic_cabins.py), the cockpit record's screens are that module's, and the kit's own are kept
    in its record. The KP-2A's own module keeps them too (cockpit_module.kit_screens): its displays stand higher
    than the kit panel it replaced (build_kp2a_cockpit.PANEL_RAISE, 2026-12-14)."""
    module = meta['cockpit'].get('cockpit_module', {})
    kept = module.get('transplant', {}).get('kit_screens') or module.get('kit_screens')
    return kept or meta['cockpit']['screens']


def dashboard(f, m, meta, s, floor, mount_floor=None):
    screens = kit_screens(meta)
    nav = next(p for p in screens if p['id'] == 'nav')
    x, y, z = nav['center']; width = max(p['center'][2]+p['width']/2 for p in screens)-min(p['center'][2]-p['width']/2 for p in screens)
    h = nav['height']; left = z-width/2; right = z+width/2
    mount_floor = mount_floor or (lambda *_: floor)
    # All parts are behind the original apertures or outside them; projection unchanged.
    # Keep the nose-side depth within the old instrument rack. Extra depth here
    # pokes through the narrowing nose, even though the pilot's view looks clear.
    f.box(m['panel'], [x+s*.20, y+h*.5+s*.10, z], [s*.34, s*.12, width+s*.17], s*.044)
    f.tube(m['stitch'], [[x+s*.033,y+h*.5+s*.10,left-s*.045],[x+s*.033,y+h*.5+s*.10,right+s*.045]], .0028*s)
    f.box(m['panel'], [x+s*.22, y, z], [s*.30, h*1.14, width+s*.11], .055*s)
    for p in screens:
        px, py, pz = p['center']; w, hh = p['width'], p['height']
        f.ring(m['rubber'], [px+s*.012,py,pz], w+s*.034, hh+s*.030, s*.025, s*.012)
        f.ring(m['metal'], [px+s*.016,py,pz], w+s*.052, hh+s*.048, s*.031, s*.003)
        for a in (-1, 1):
            for b in (-1, 1):
                # Recessed fasteners outside the HTML hit rectangle (no fake input).
                cy, cz = py+a*(hh/2+s*.020), pz+b*(w/2+s*.022)
                f.box(m['metal'], [px+s*.004,cy,cz], [s*.004,s*.014,s*.014], s*.004)
                f.box(m['panel'], [px+s*.001,cy,cz], [s*.002,s*.002,s*.009])
    # Lower display backing retains the large clear face. Two stiffeners, not a solid wall.
    low = y-h*.65
    for side in (-1, 1):
        cz=z+side*width*.32
        bottom = mount_floor(x+s*.25, cz, s*.24, s*.09)
        f.box(m['shell'], [x+s*.25, (low+bottom)/2, cz], [s*.24, max(.02,low-bottom), s*.09], s*.038)
    f.box(m['panel'], [x+s*.22, low-s*.05, z], [s*.28,s*.13,width*.97], s*.04)
    # The instrument rack has a continuous rear enclosure, not a view of open sky
    # between bare legs. Its face is aft of every original MFD aperture.
    body_floor = mount_floor(x+s*.23, z, s*.28, width*.89)
    body_height = max(s*.20, low-body_floor)
    f.box(m['panel'], [x+s*.23,body_floor+body_height/2,z], [s*.28,body_height,width*.89],s*.075)
    shoe_floor = mount_floor(x+s*.235, z, s*.27, width*.84)
    f.box(m['shell'], [x+s*.235,shoe_floor+s*.06,z], [s*.27,s*.12,width*.84],s*.045)
    # Removable access cover and recessed seam on the left half, clear of lower MFDs.
    f.ring(m['rubber'],[x+s*.103,body_floor+body_height*.52,z-width*.24],width*.26,body_height*.65,s*.04,s*.003)
    # Supporting columns end exactly underneath the original moving control bases.
    for cz in (z,z-nav['width']*1.10):
        top = y-h*1.20-h*.09
        bottom = mount_floor(x-h*.40, cz, h*.50, nav['width']*.48)
        f.box(m['panel'],[x-h*.40,(top+bottom)/2,cz],[h*.31,max(.02,top-bottom),nav['width']*.32],s*.04)
        f.box(m['metal'],[x-h*.40,bottom+s*.023,cz],[h*.50,s*.045,nav['width']*.48],s*.015)
    # Side vents and a narrow anti-glare lip leave the view through the windscreen open.
    for side in (-1, 1):
        cz = z+side*(width/2+s*.058)
        f.ring(m['metal'], [x+s*.17,y+h*.30,cz], s*.083,s*.083,s*.04,s*.007)
        for k in range(5):
            f.box(m['rubber'], [x+s*.16,y+h*.30+(k-2)*s*.012,cz], [s*.012,s*.005,s*.06])


def map_primitive(doc, binary, primitive, material):
    p = copy.deepcopy(primitive)
    positions = np.array(read_accessor(doc, binary, p['attributes']['POSITION']))
    normals = np.array(read_accessor(doc, binary, p['attributes']['NORMAL']))
    # Triplanar-at-build-time unwrap; no extra shader cost, metres-based texel scale.
    axis = np.argmax(abs(normals), axis=1)
    uv = [[point[(a+1)%3]*32, point[(a+2)%3]*32] for point,a in zip(positions,axis)]
    p['attributes']['TEXCOORD_0'] = add_accessor(doc, binary, uv, kind='VEC2', component=5126, target=34962)
    indices = np.array(read_accessor(doc,binary,p['indices'])).ravel()
    triangles = indices.reshape(-1,3)
    face = np.cross(positions[triangles[:,1]]-positions[triangles[:,0]],positions[triangles[:,2]]-positions[triangles[:,0]])
    reversed_faces = (face*normals[triangles].mean(axis=1)).sum(axis=1)<0
    triangles[reversed_faces] = triangles[reversed_faces][:,[0,2,1]]
    p['indices'] = add_accessor(doc,binary,[(i,) for i in triangles.ravel()],kind='SCALAR',component=5123 if len(positions)<65536 else 5125,target=34963)
    p['attributes']['TANGENT'] = add_accessor(doc,binary,tangents(positions,normals,uv,indices),kind='VEC4',component=5126,target=34962)
    p['material'] = material
    return p


def window_seals(doc, binary, worlds, materials, scale, layout):
    """Trace actual glazing edges, including doors, rather than guessed window boxes."""
    for i, world in worlds.items():
        node = doc['nodes'][i]
        if 'mesh' not in node or node.get('name','').startswith(('Cabin_', 'Premium_')):
            continue
        parts = Furniture()
        opaque_edges = set()
        for primitive in doc['meshes'][node['mesh']]['primitives']:
            material = doc['materials'][primitive.get('material',0)]
            if material.get('alphaMode','OPAQUE') != 'OPAQUE':
                continue
            vertices = np.array(read_accessor(doc,binary,primitive['attributes']['POSITION']))
            vertices = vertices@world[:3,:3].T+world[:3,3]
            keys = [tuple(p.round(5)) for p in vertices]
            indices = np.array(read_accessor(doc,binary,primitive['indices'])).ravel().reshape(-1,3)
            opaque_edges.update(tuple(sorted((keys[a],keys[b]))) for tri in indices for a,b in zip(tri,np.roll(tri,-1)))
        for primitive in doc['meshes'][node['mesh']]['primitives']:
            material = doc['materials'][primitive.get('material',0)]
            if material.get('alphaMode') != 'BLEND' or not any(t in material.get('name','').lower() for t in ('glass','glaz')):
                continue
            vertices = np.array(read_accessor(doc,binary,primitive['attributes']['POSITION']))
            indices = np.array(read_accessor(doc,binary,primitive['indices'])).ravel().reshape(-1,3)
            vertices = vertices@world[:3,:3].T+world[:3,3]
            # Welding by position joins duplicated face vertices at material/UV seams.
            keys = [tuple(p.round(5)) for p in vertices]
            edges = Counter(tuple(sorted((keys[a],keys[b]))) for tri in indices for a,b in zip(tri,np.roll(tri,-1)) if keys[a]!=keys[b])
            for (a,b),count in edges.items():
                # A material split/door cut can leave diagonal glass-only edges.
                # Only an edge physically adjacent to opaque structure is a gasket.
                if count != 1 or (a,b) not in opaque_edges:
                    continue
                a,b = np.array(a),np.array(b)
                middle = (a+b)/2
                if not (min(layout['rows'])-scale < middle[0] < layout['eye'][0]+scale*3.1 and layout['floor']+scale*.6 < middle[1] < layout['eye'][1]+scale*1.7):
                    continue
                if not scale*.012 < np.linalg.norm(a-b) < scale*3:
                    continue
                # Offset the gasket just inside the glass; retain the original transparency.
                center = np.array([middle[0],layout['floor']+scale*1.45,0])
                inward = center-middle
                inward /= max(1e-8,np.linalg.norm(inward))
                parts.tube(materials['rubber'],[a+inward*scale*.012,b+inward*scale*.012],scale*.012,6)
        if not parts.parts:
            continue
        # Rest transform cancellation keeps the gasket attached to its actual animated door.
        mesh = parts.write(doc,binary,VERSION+'_window')
        child = len(doc['nodes'])
        doc['nodes'].append({'name':VERSION+'_window_'+str(i),'mesh':mesh,'matrix':np.linalg.inv(world).T.ravel().tolist()})
        node.setdefault('children',[]).append(child)


def inner_panels(doc, binary, worlds, materials, scale, layout, meta):
    """Inward-facing lining copied from actual opaque shell sections, not new walls.

    The acquired exterior and glass remain untouched. Door trim follows its existing
    hinge because each local lining is a child of the source node.
    """
    floor = layout['floor']
    roof = max(layout['eye'][1]+scale*.62,floor+scale*2.24)
    lower = np.array([min(layout['rows'])-scale*.72,floor-scale*.04,-layout['width']*.90])
    upper = np.array([kit_screens(meta)[0]['center'][0]+scale*.65,roof+scale*.28,layout['width']*.90])
    for i,world in worlds.items():
        node = doc['nodes'][i]
        name = node.get('name','')
        if 'mesh' not in node or name.startswith(('Cabin_','Premium_')) or any(t in name.lower() for t in ('rotor','prop','blade','gear','wheel','seat')):
            continue
        lining = Furniture()
        for primitive in doc['meshes'][node['mesh']]['primitives']:
            material = doc['materials'][primitive.get('material',0)]
            if material.get('alphaMode','OPAQUE')!='OPAQUE' or not any(t in material.get('name','').lower() for t in ('paint','plastic','body','evtol_mat')):
                continue
            vertices = np.array(read_accessor(doc,binary,primitive['attributes']['POSITION']))
            vertices = vertices@world[:3,:3].T+world[:3,3]
            triangles = np.array(read_accessor(doc,binary,primitive['indices'])).ravel().reshape(-1,3)
            faces = vertices[triangles]
            keep = ((faces>=lower)&(faces<=upper)).all(axis=(1,2))
            faces = faces[keep]
            if not len(faces):
                continue
            normal = np.cross(faces[:,1]-faces[:,0],faces[:,2]-faces[:,0])
            length = np.linalg.norm(normal,axis=1)
            faces,normal,length = faces[length>1e-9],normal[length>1e-9],length[length>1e-9]
            normal /= length[:,None]
            center = faces.mean(axis=1)
            inside = center.copy();inside[:,1]=(floor+roof)/2;inside[:,2]=0
            inward = inside-center
            facing = (normal*inward).sum(axis=1)
            normal[facing<0]*=-1
            faces[facing<0]=faces[facing<0][:,[0,2,1]]
            faces += normal[:,None,:]*scale*.006
            for lower_trim in (False,True):
                selected = (center[:,1] < floor+scale*.90)==lower_trim
                if not selected.any():
                    continue
                v = faces[selected].reshape(-1,3)
                n = np.repeat(normal[selected],3,axis=0)
                axis = np.argmax(abs(n),axis=1)
                uv = [[p[(a+1)%3]*12/scale,p[(a+2)%3]*12/scale] for p,a in zip(v,axis)]
                lining.append(materials['panel' if lower_trim else 'liner'],v,n,uv,range(len(v)))
        if lining.parts:
            child = len(doc['nodes'])
            doc['nodes'].append({'name':VERSION+'_lining_'+str(i),'mesh':lining.write(doc,binary,VERSION+'_lining'),'matrix':np.linalg.inv(world).T.ravel().tolist()})
            node.setdefault('children',[]).append(child)


def refine(doc, binary, meta, asset):
    if asset not in SOURCES:
        raise ValueError(asset)
    m = palette(doc, binary)
    layout = LAYOUTS[asset]; s, w, floor = layout['seat'], layout['width'], layout['floor']
    initial_nodes = len(doc['nodes'])
    static = Furniture()
    worlds = dict(drawn(doc))
    mount_floor = instrument_mount_surface(doc,binary,meta,s,floor)
    window_seals(doc,binary,worlds,m,s,layout)
    inner_panels(doc,binary,worlds,m,s,layout,meta)
    # Preserve each moving/hidden seat root. One shared seat mesh replaces 26 draw calls.
    seats = Furniture(); seat(seats, m, s)
    seat_mesh = seats.write(doc, binary, VERSION+'_seat')
    for i, node in enumerate(doc['nodes'][:initial_nodes]):
        name = node.get('name', '')
        if node.get('extras', {}).get('cabin_role') in ('pilot_seat', 'passenger_seat'):
            node['children'] = [len(doc['nodes'])]
            doc['nodes'].append({'name':name+'_upholstery', 'mesh':seat_mesh})
        if name in ('Cabin_dashboard', 'Cabin_dashboard_pedestal'):
            node.pop('mesh', None)
        # Keep the fitted floor topology/transform exactly; only give it a woven finish.
        if name == 'Cabin_floor':
            old = doc['meshes'][node['mesh']]
            node['mesh'] = len(doc['meshes'])
            doc['meshes'].append({'name':VERSION+'_floor','primitives':[map_primitive(doc,binary,p,m['carpet']) for p in old['primitives']]})
    dashboard(static, m, meta, s, floor, mount_floor)
    # Existing fitted static trim is dressed and consolidated, not regenerated from
    # an old rectangular cabin envelope (which would reintroduce shell penetration).
    old_palette = {'Premium_liner':'liner','Premium_shell':'shell','Premium_carpet':'carpet','Premium_metal':'metal','Premium_led':'light','Premium_diffuser':'light','Cabin_trim':'panel','Cabin_metal':'metal'}
    for i, node in enumerate(doc['nodes'][:initial_nodes]):
        name = node.get('name','')
        if 'mesh' not in node or i not in worlds:
            continue
        if not name.startswith('Premium_'):
            continue
        world = worlds[i]
        for p in doc['meshes'][node['mesh']]['primitives']:
            material = old_palette.get(doc['materials'][p.get('material',0)].get('name'),'liner')
            v = np.array(read_accessor(doc,binary,p['attributes']['POSITION']))
            n = np.array(read_accessor(doc,binary,p['attributes']['NORMAL']))
            v = v@world[:3,:3].T+world[:3,3]
            n = n@np.linalg.inv(world[:3,:3]); n /= np.linalg.norm(n,axis=1,keepdims=True)
            axis = np.argmax(abs(n),axis=1)
            uv = [[point[(a+1)%3]*12/s,point[(a+2)%3]*12/s] for point,a in zip(v,axis)]
            indices = np.array(read_accessor(doc,binary,p['indices'])).ravel()
            if name.startswith('Premium_headliner_'):
                # Cambered upholstery follows the existing panel bounds. A thin inward
                # curved surface replaces the old flat suspended rectangular slab.
                low,high = v.min(axis=0),v.max(axis=0)
                center_z = (low[2]+high[2])/2
                half_z = (high[2]-low[2])/2
                vs,ns,tex,ids = [],[],[],[]
                for xx in (low[0],high[0]):
                    for zz in np.linspace(low[2],high[2],17):
                        u=(zz-center_z)/max(half_z,1e-9)
                        vs.append([xx,low[1]-s*.10*u*u,zz])
                        normal=np.array([0.,-1.,-2*s*.10*u/max(half_z,1e-9)])
                        ns.append(normal/np.linalg.norm(normal));tex.append([xx*12/s,zz*12/s])
                for k in range(16):
                    ids.extend([k,k+17,k+18,k,k+18,k+1])
                static.append(m['liner'],vs,ns,tex,ids)
                continue
            static.append(m[material],v,n,uv,indices)
        node.pop('mesh')
    # Rail shoes, panel junctions and reading-light/vent bezels along the cabin.
    roof = max(layout['eye'][1]+s*.62, floor+s*2.24)
    front, back = max(layout['rows'])+s*.55, min(layout['rows'])-s*.60
    for side in (-1,1):
        for row, x in enumerate(layout['rows']):
            z = side*w*.407
            static.ring(m['metal'], [x+s*.18,roof-s*.288,z], s*.13,s*.10,s*.032,s*.005,plane='xz')
            for k in range(5):
                static.box(m['rubber'],[x-s*.20+k*s*.038,roof-s*.283,z],[s*.020,s*.009,s*.12],s*.004)
            # Panel expansion joint and slim recessed grab handle below the glazing.
            static.box(m['rubber'],[x-s*.65,floor+s*.40,side*w*.466],[s*.008,s*.51,s*.010])
            static.tube(m['metal'], [[x+s*.20,floor+s*.62,side*w*.455],[x+s*.18,floor+s*.55,side*w*.43],[x-s*.12,floor+s*.55,side*w*.43],[x-s*.14,floor+s*.62,side*w*.455]], s*.015)
        static.tube(m['rubber'],[[back,floor+s*.77,side*w*.465],[front,floor+s*.77,side*w*.465]],s*.010)
    root = len(doc['nodes'])
    doc['nodes'].append({'name':VERSION,'mesh':static.write(doc,binary,VERSION+'_static'),'extras':{'visual_only':True,'certified':False}})
    doc['scenes'][doc.get('scene',0)]['nodes'].append(root)
    return doc, binary


def build(asset, library=LIB):
    if asset not in SOURCES:
        raise ValueError(asset)
    folder = library/asset
    meta_path = folder/'asset.json'
    meta = json.loads(meta_path.read_text(encoding='utf-8'))
    doc, binary = read_glb(folder/SOURCES[asset])
    doc, binary = refine(doc,binary,meta,asset)
    target = folder/'detailed_cabin_model.glb'
    temporary = target.with_suffix('.glb.tmp')
    write_glb(temporary,doc,binary)
    temporary.replace(target)
    # Do not mutate the acquired model, source variant, cockpit coordinates or rig metadata.
    meta['flight_visual'].update(path=target.name,sha256=hashlib.sha256(target.read_bytes()).hexdigest(),bytes=target.stat().st_size,validation='pending')
    meta['cockpit']['interior_refinement'] = VERSION+'; PBR upholstery, instrument bezels and batched trim; display-only, not certified'
    meta_temporary = meta_path.with_suffix('.json.tmp')
    meta_temporary.write_text(json.dumps(meta,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    meta_temporary.replace(meta_path)
    return {'asset':asset,'bytes':target.stat().st_size,'draw_primitives':sum(len(doc['meshes'][doc['nodes'][i]['mesh']]['primitives']) for i,_ in drawn(doc))}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--asset',choices=list(SOURCES))
    args = parser.parse_args()
    print(json.dumps([build(asset) for asset in ([args.asset] if args.asset else SOURCES)],indent=2))
