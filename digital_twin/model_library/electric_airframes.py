"""Fixed first-party airframe meshes adapted to Flight Lab axes and pivots.

Only these embedded, indexed GLBs are accepted. No model or texture path comes
from a request. The owner-scoped builder repacks geometry, never source files.
"""
from functools import lru_cache
import math

import numpy as np

from .electric_finishes import _FILES, channels, finish, source
from .packages.electric_lab.library_layout import JOINED, MULTI, boom_offsets

# Existing Drone exports have +Z forward and -X to starboard.
_DRONE = np.array([[0.,0.,1.],[0.,1.,0.],[-1.,0.,0.]])
_UPRIGHT = np.array([[0.,-1.,0.],[1.,0.,0.],[0.,0.,1.]])


def _local(node):
    x,y,z,w = node.get("rotation", (0.,0.,0.,1.))
    rot = np.array([[1-2*y*y-2*z*z, 2*x*y-2*z*w, 2*x*z+2*y*w],
                    [2*x*y+2*z*w, 1-2*x*x-2*z*z, 2*y*z-2*x*w],
                    [2*x*z-2*y*w, 2*y*z+2*x*w, 1-2*x*x-2*y*y]])
    return rot*node.get("scale", (1.,1.,1.)), np.array(node.get("translation", (0.,0.,0.)))


@lru_cache(maxsize=len(_FILES))
def _library(form):
    doc, _, data = source(form)
    parts, joints = [], {}

    def walk(index, frame, pos, joint="", rotor=False):
        node = doc["nodes"][index]
        name = node.get("name") or ""
        local, offset = _local(node)
        if name.startswith(("KP2_front_", "DRONE_TILT_")):
            joint = name
        if "PublicParts_Propeller" in name or name.startswith("DRONE_ROTOR_"):
            rotor = True
            joint = joint or name
        frame, pos = frame@local, pos + frame@offset
        if joint and joint not in joints:
            joints[joint] = pos
        if "mesh" in node:
            for section in doc["meshes"][node["mesh"]]["primitives"]:
                mat = doc["materials"][section["material"]]
                color = mat["name"]
                if color in ("KP2A_rotor_motion_blur", "Propeller sweep", "Equipment label") or "Logo" in color:
                    continue
                attr = section["attributes"]
                coords = data(attr["POSITION"])@frame.T+pos
                normals = data(attr["NORMAL"])@np.linalg.inv(frame)
                if joint:
                    coords -= joints[joint]
                    if joint.startswith(("KP2_front_", "DRONE_TILT_")):
                        # The source is built with the front nacelles facing forward.
                        coords, normals = coords@_UPRIGHT.T, normals@_UPRIGHT.T
                tris = data(section["indices"]).reshape(-1,3)
                pbr = mat.get("pbrMetallicRoughness", {})
                rgb = np.clip(pbr.get("baseColorFactor",(1.,1.,1.))[:3],0.,1.)**(1/2.2)
                paint = ("#"+bytes(np.rint(rgb*255).astype("u1")).hex(),pbr.get("metallicFactor",1.),
                         pbr.get("roughnessFactor",1.))
                uv = channels(data,attr)
                parts.append((joint, rotor, color, paint, coords, normals, tris, uv, section["material"]))
        for child in node.get("children", []):
            walk(child, frame, pos, joint, rotor)

    for root in doc["scenes"][doc.get("scene",0)]["nodes"]:
        walk(root, np.eye(3) if form.startswith("kp2a") else _DRONE, np.zeros(3))
    return joints, parts


def _blend(t):
    t = np.clip(t, 0., 1.)
    return t*t*(3.-2.*t)


def _multicopter(v, d):
    """Scale the payload bay independently. Keep arm sockets and motor bells continuous."""
    ref_l, ref_w, arm, _, _, _ = MULTI[d["shell"]]
    length, beam, station = d["length_m"]/ref_l, d["width_m"]/ref_w, d["span_m"]/arm
    r = np.hypot(v[:,0], v[:,2])/arm
    mix = _blend((r-.235)/.18)
    return v*np.column_stack((length+(station-length)*mix, np.full(len(v),beam),
                              beam+(station-beam)*mix))


def island_bounds(v, faces):
    """Find rigid islands in a material batch, once per library asset.

    A cabin door, motor tube and wing can share a paint and touch in space.
    Moving vertices according to height alone tears the top of the cabin off.
    Group by indexed edge connectivity, including coincident UV seam vertices.
    """
    ids = np.unique(v.round(5), axis=0, return_inverse=True)[1].ravel()
    tris = ids[faces]
    parent = np.arange(ids.max()+1)
    while True:
        corners = parent[tris]
        lowest = corners.min(axis=1)[:,None]
        if np.all(corners == lowest):
            break
        np.minimum.at(parent, corners, lowest)
        parent = parent[parent]
    group = parent[ids]
    lo, hi = np.full((len(parent),3), np.inf), np.full((len(parent),3), -np.inf)
    np.minimum.at(lo, group, v)
    np.maximum.at(hi, group, v)
    return lo[group], hi[group]


def _attachments(v, faces, p):
    lo, hi = island_bounds(v,faces)
    radius = np.maximum(abs(lo[:,2]), abs(hi[:,2]))
    near = np.maximum(lo[:,2], -hi[:,2])
    on_boom = (radius < p["boom"]*1.29) & (near > p["boom"]*.77)
    above = lo[:,1] > p["root"] - .155*p["height"]
    frame = above & ((radius > .53*p["beam"]) |
                     (hi[:,0] < p["center"] - .17*p["length"]) |
                     (hi[:,1] > p["root"] + .22*p["height"]))
    return frame, on_boom & above


@lru_cache(maxsize=len(JOINED))
def _mounts(form):
    return [None if joint else _attachments(v, faces, JOINED[form])
            for joint, _, _, _, v, _, faces, _, _ in _library(form)[1]]


def _joined(v, d, g, mounts):
    """Transform the lower wing and its lift booms as a joined assembly.

    The tail stays seated on its original dorsal saddle. The continuous tip
    frame blends the wing transform into the tail over the upper return spar.
    """
    p = JOINED[d["shell"]]
    frame, boom = mounts
    k = d["span_m"]/p["span"]
    body = d["width_m"]/p["beam"]
    l = d["length_m"]/p["length"]
    x, y, z = v.T
    x = x-p["center"]
    z = z - (-.00042 if d["shell"]=="kp2c" else .00127)
    t, xx = np.abs(z)/p["span"], x/p["length"]
    level = (y-p["root"])/p["height"]
    # Every point on the lower spar, including the joined root, moves with
    # the wing. Return panels meet the lower spar exactly at the tip.
    main = frame * _blend((xx+.185)/.114) * (1.-_blend((level-.148)/.34))
    corner = _blend((t-.18)/.295)
    follow = np.maximum(main,frame*corner)
    station = .18 - t*p["span"]/p["length"]*math.tan(math.radians(12))
    sweep = math.tan(math.radians(d["sweep_deg"]))-math.tan(math.radians(12))
    move = (.32-d["wing_pct"]*.01)*d["length_m"] - t*d["span_m"]*sweep
    base_ar = 2**2/.696 if d["shell"]=="kp2c" else 10**2/17.6311
    ratio = max(.45, min(2.,base_ar*d["area_m2"]/d["span_m"]**2))
    stretch = (xx-station)*d["length_m"]
    axial = x*l + follow*move + main*stretch*(ratio-1.)
    rise = t*d["span_m"]*math.tan(math.radians(d["dihedral_deg"]))
    up = (.43*p["height"]*body + (y-p["root"])*k +
          follow*(g["wing_z_m"]-.43*p["height"]*body+rise) +
          main*stretch*math.sin(math.radians(d["incidence_deg"]-2.)))
    tail = frame*(1.-follow)*_blend((-xx-.17)/.14)
    axial += tail*(xx+.42)*d["length_m"]*(math.sqrt(d["tail_ratio"]/.22)-1.)
    up += tail*(y-p["root"])*k*(math.sqrt(d["fin_ratio"]/.17)-1.)
    position = np.column_stack((x*l, (y-p["root"]+.43*p["height"])*body, z*body))
    position[frame] = np.column_stack((axial,up,z*k))[frame]
    if np.any(boom):
        shift, lift = boom_offsets(d)
        position[boom] = np.column_stack((x*l+shift, (y-p["root"])*k+g["wing_z_m"]+lift, z*k))[boom]
    return position


def _material(builder, color, paint):
    if color in ("KP2A_satin_carbon_blade","MI_Plastic_Clean","MI_Plastic_Rough","MI_Plastic_Satin","MI_CarPaint_KP2_Black_Inst"):
        key="finish_"+color
        builder.paints[key]=("#30373f" if color=="KP2A_satin_carbon_blade" else "#464e55",*paint[1:])
        return key
    if color in ("MI_CarPaint_White","KP2A_pearl_paint","Opaque white fuselage","Porcelain","Shell satin"):
        return "shell"
    if color in ("MI_CarPaint_Blue","Safety ochre","Accent"):
        return "trim"
    if color in ("MI_Glass_Windshield_Tinted","Optical coating"):
        return "canopy"
    if color in ("Navigation light","AircraftLight_Green"):
        return "green"
    if color in ("Port light","AircraftLight_Red"):
        return "red"
    if color in ("KP2A_tyre_rubber","Elastomer"):
        return "rubber"
    if color in ("Blade tip","KP2A_blade_tip_safety_amber"):
        return "tip"
    if color in ("KP2A_SKID_rubber",):
        return "rubber"
    if color=="MI_Metal_Steel":
        return "rim"
    key = "stock_"+color.replace(" ","_")
    builder.paints[key] = paint
    return key


def _wing_sleeve(parts, mounts, d, g):
    """Padded section at the actual side of the cabin in the edited model."""
    w, h = d["width_m"], g["height_m"]
    if not d["shell"].startswith("kp2a"):
        return None
    samples = []
    for item, mount in zip(parts, mounts):
        if mount is None:
            continue
        frame, boom = mount
        v, faces = item[4], item[6]
        use = frame & ~boom & (v[:,1] < 1.8) & (v[:,0] > -.12)
        if not use.any():
            continue
        pts = _joined(v,d,g,mount)
        triangles = pts[faces[use[faces].all(axis=1)]]
        for radius in (.38*w,.505*w):
            for a,b in ((0,1),(1,2),(2,0)):
                start,end = triangles[:,a],triangles[:,b]
                take = (start[:,2] > radius) != (end[:,2] > radius)
                if not take.any():
                    continue
                u,v = start[take],end[take]
                t = (radius-u[:,2])/(v[:,2]-u[:,2])
                samples.extend(u[:,:2]+t[:,None]*(v-u)[:,:2])
    if not samples:
        return None
    angle = np.arange(16)*math.pi/8
    axes = np.stack((np.cos(angle),np.sin(angle)),axis=1)
    limit = np.max(np.asarray(samples)@axes.T,axis=0)+h*.039
    return axes,limit


def _fit_windows(builder, pos, normals, faces, paint, sleeve, node=0):
    """Partition glass into glazed and opaque triangles at the wing box.

    Interpolate the original vertex normals at each cut. Both sides reuse
    the same intersections so there is no gap and no coplanar overlay.
    """
    axes,limit = sleeve
    margin = pos[:,:2]@axes.T-limit
    distances = margin[faces]
    clear = (distances.min(axis=1)>0.).any(axis=1)
    if clear.all():
        return False
    inside = (distances.max(axis=1)<=0.).all(axis=1)
    mixed = ~(inside|clear)
    attr = np.column_stack((pos,normals,margin))
    glass,frame = [],[]

    def add(target, polygon):
        for j in range(1,len(polygon)-1):
            target.append((polygon[0][:6],polygon[j][:6],polygon[j+1][:6]))

    for face in faces[mixed]:
        poly=list(attr[face])
        for k in range(6,attr.shape[1]):
            if not poly:
                break
            keep,outside=[],[]
            a=poly[-1]
            for b in poly:
                if (a[k]>0.) != (b[k]>0.):
                    p=a+(b-a)*(a[k]/(a[k]-b[k]))
                    keep.append(p)
                    outside.append(p)
                (outside if b[k]>0. else keep).append(b)
                a=b
            add(glass,outside)
            poly=keep
        add(frame,poly)

    for triangles,mask,color in ((glass,clear,paint),(frame,inside,"shell")):
        if mask.any():
            used,indices=np.unique(faces[mask],return_inverse=True)
            builder.parts.append((node,color,pos[used],normals[used],indices.reshape(-1,3),None))
        if triangles:
            patch=np.asarray(triangles).reshape(-1,6)
            n=patch[:,3:]
            n/=np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1.e-9)
            builder.parts.append((node,color,patch[:,:3],n,np.arange(len(patch)).reshape(-1,3),None))
    return True


def _letter_plate(builder, form, hull=0):
    """Small equipment/registration strip, fitted to an actual exposed triangle patch."""
    if form in MULTI:
        # Replace the stock equipment label on the battery hatch.
        a, b, width, h = {"compact":(-.023,.001,.033,.0276), "camera":(-.036,-.003,.084,.056),
                          "hex":(-.036,.023,.167,.1117)}[form]
        def deck(stations, across):
            grid=np.array([[[x,h,z] for x in stations] for z in across])
            return _multicopter(grid.reshape(-1,3),builder.d).reshape(grid.shape)
        builder.sheet(deck([a,b],[-width*.5,width*.5]),"trim")
        plate=deck([a+.06*(b-a),b-.06*(b-a)],[-width*.46,width*.46])
        plate[:,:,1]+=builder.d["width_m"]*.002
        builder.sheet(plate,"stencil",uv=np.array([[1.,1.],[1.,0.],[0.,1.],[0.,0.]]))
        return
    # Intersect the mould line along the side of the fuselage. Both halves of the
    # plate follow the same curved shell even when the cross-section is rescaled.
    l, h = builder.d["length_m"], builder.g["height_m"]
    lo, hi, bottom, top = {
        "kp2c":(-.054,.15,-.34,-.24), "urban":(-.135,.112,-.36,-.28),
        "utility":(-.115,.105,-.095,.024),
        "tilt":(.043,.226,-.344,-.267), "cruise":(.045,.23,-.344,-.267),
    }.get(form, (-.045,.137,-.315,-.234))
    xs = np.linspace(lo*l,hi*l,35)
    ys = np.linspace(bottom*h,top*h,9)
    u, v = np.meshgrid(np.linspace(0.,1.,len(xs)),np.linspace(1.,0.,len(ys)),indexing="ij")
    X, Y = np.meshgrid(xs,ys,indexing="ij")
    width = np.zeros_like(X)
    for node,paint,pos,_,faces,_ in builder.parts:
        if node!=hull or paint not in ("shell","trim","belly","canopy","stripe","stock_KP2A_SKID_lower_slate","stock_Graphite_composite"):
            continue
        xyz = pos[faces]
        keep = ((xyz[:,:,0].min(1)<=xs[-1])&(xyz[:,:,0].max(1)>=xs[0])&
                (xyz[:,:,1].min(1)<=ys[-1])&(xyz[:,:,1].max(1)>=ys[0])&
                (xyz[:,:,2].max(1)<builder.d["width_m"]*.52)&(xyz[:,:,2].min(1)>0))
        for a,b,c in xyz[keep]:
            dx,dy,dz=b-a
            ex,ey,ez=c-a
            det=dx*ey-dy*ex
            if abs(det)<1.e-12:
                continue
            r=((X-a[0])*ey-(Y-a[1])*ex)/det
            s=((Y-a[1])*dx-(X-a[0])*dy)/det
            width=np.maximum(width,np.where((r>=0)&(s>=0)&(r+s<=1),a[2]+r*dz+s*ez,0.))
    valid=width>0
    if not np.any(valid):
        return
    for j in range(width.shape[1]):
        rows=valid[:,j]
        width[:,j]=np.interp(xs,xs[rows],width[rows,j]) if np.any(rows) else np.median(width[valid])
    for side in (-1,1):
        for offset,paint in ((.004,"trim"),(.006,"stencil")):
            grid=np.stack((X,Y,side*(width+offset*h)),axis=-1)
            uv=np.stack((u if side>0 else 1.-u,v),axis=-1).reshape(-1,2) if paint=="stencil" else None
            builder.sheet(grid, paint, flip=side<0, uv=uv)


def assemble_library(builder):
    from .electric_components import BLADE_SURFACES, blades, interior, unit
    d,g = builder.d,builder.g
    custom = "shell" not in d
    if custom:
        d = dict(d,shell="hex" if g["lift_count"]==6 else "camera")
    form = d["shell"]
    joints,parts = _library(form)
    linked = {}
    ref = JOINED.get(form)
    unassigned=set(range(len(g["motors"])))
    for name, origin in joints.items():
        angle = math.atan2(origin[2],origin[0])
        idx,m = max(((i,g["motors"][i]) for i in sorted(unassigned)),key=lambda item:
                    (not ref or (item[1]["tilt"] == name.startswith(("KP2_front_", "DRONE_TILT_"))),
                     math.cos(angle-math.atan2(item[1]["y"],item[1]["x"]))))
        unassigned.remove(idx)
        hinge = builder.node("Tilt_"+str(idx),0,(m["x"],m["z"],m["y"]))
        offset = m.get("shaft_x_m",0.)
        fan = builder.node("Rotor_"+str(idx),hinge,(offset,0.,0.))
        linked[name]=(hinge,fan,offset,m)
        if d.get("blade_set"):
            blades(builder,fan,d["blade_set"],m["spin"],offset=m["disk_up_m"],
                   small_hub=not form.startswith("kp2a"))
    if unassigned:
        raise ValueError("모터 수와 기체 배치를 확인하세요.")
    mounts = _mounts(form) if ref else None
    if ref:
        sleeve = _wing_sleeve(parts,mounts,d,g)
        joined = builder.node("JoinedWing",0)
        supports = builder.node("LiftBoom",0)
    for index,(joint,rotor,color,paint,v,n,f,uv,mat_id) in enumerate(parts):
        pos = v.copy()
        if joint:
            if rotor and d.get("blade_set") and color in BLADE_SURFACES:
                continue
            mount,fan,off,m = linked[joint]
            node = fan if rotor else mount
            k = d["span_m"]/(ref["span"] if ref else MULTI[form][2])
            if rotor and off:
                pos[:,0]-=ref["shaft"]
            pos *= k
            if rotor:
                radius = {"kp2a":.83384,"kp2a_skid":.83384,"kp2c":.24384,
                          "camera":.1625,"compact":.09128,"hex":.24075}[form]
                pos[:,(0,2)] *= .5*d["diameter_m"]/(k*radius)
                if not ref:
                    pos[:,1] = v[:,1]*d["width_m"]/MULTI[form][1]+m["disk_up_m"]
            normals = n.copy()
        else:
            node=0
            pos = _joined(v,d,g,mounts[index]) if ref else _multicopter(v,d)
            if custom:
                _,beam,arm,x,y,skid = MULTI[form]
                t = _blend((np.hypot(v[:,0],v[:,2])/arm-.235)/.18)
                if form=="camera":
                    r = d["span_m"]/(8**.5)
                    pos[:,0] += t*v[:,0]*(r/x-d["span_m"]/arm)
                    pos[:,2] += t*v[:,2]*(r/((arm*.5)**2-x*x)**.5-d["span_m"]/arm)
                mast = g["motors"][0]
                pos[:,1] = (v[:,1]*g["clearance_m"]/skid+
                            t*(mast["z"]+mast["disk_up_m"]-y*g["clearance_m"]/skid))
            # Preserve authored smooth normals at metal seams and hard edges.
            normals = n.copy()
            stretch = np.array([d["length_m"]/ref["length"], d["width_m"]/ref["beam"],
                                d["span_m"]/ref["span"]]) if ref else np.array([d["length_m"]/MULTI[form][0],
                                d["width_m"]/MULTI[form][1],d["width_m"]/MULTI[form][1]])
            normals /= stretch
        normals /= np.maximum(np.linalg.norm(normals,axis=1,keepdims=True),1.e-10)
        # The skid export batched its pearl shell and blue wing trim under
        # the same material name. Only the lower batch includes the cabin.
        if form=="kp2a_skid" and color=="MI_CarPaint_Blue" and np.min(v[:,1]) < 1.:
            color="KP2A_pearl_paint"
        material = _material(builder,color,paint)
        if material not in ("red","green") and color!="AircraftLight_White":
            finish(builder,material,form,mat_id)
        if ref and not joint:
            if (sleeve is not None and color in ("MI_Glass_Windshield_Tinted","KP2A_door_gasket")
                    and _fit_windows(builder,pos,normals,f,material,sleeve)):
                continue
            frame, boom = mounts[index]
            # Keep parts distinct for oblique pressure cuts, even when the
            # importer put their skins into the same glTF material batch.
            for part, group in ((0,~frame),(joined,frame & ~boom),(supports,boom)):
                if not group.any():
                    continue
                if group.all():
                    builder.parts.append((part,material,pos,normals,f,uv))
                else:
                    triangles=f[group[f[:,0]]]
                    indices=np.cumsum(group)-1
                    builder.parts.append((part,material,pos[group],normals[group],indices[triangles],
                                          uv[group] if uv is not None else None))
        else:
            builder.parts.append((node,material,pos,normals,f,uv))
    if form.startswith("kp2a"):
        scale = np.array([d["length_m"]/ref["length"],d["width_m"]/ref["beam"],d["width_m"]/ref["beam"]])
        origin = [ref["center"],ref["root"]-.43*ref["height"],.00127]
        interior(builder,"interior",lambda v,n: ((v-origin)*scale,unit(n/scale)))
    _letter_plate(builder,"utility" if custom else form)
