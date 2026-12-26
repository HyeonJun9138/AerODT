"""Flight Lab components from the civilian aircraft shelf, in forward/up/right metres.

Cabin and propulsion references are independent. The layout continues to own
the spar, ground datum, motor pivot, blade radius and direction of rotation.
"""
from functools import lru_cache
import math

import numpy as np

from .electric_airframes import (_DRONE, _blend, _fit_windows, _letter_plate,
                                 _library, _local, _material, _mounts)
from .electric_finishes import channels, finish, source
from .packages.electric_lab.library_layout import JOINED, boom_fit


def unit(v):
    return v / np.maximum(1.e-12, np.linalg.norm(v, axis=1, keepdims=True))


@lru_cache(maxsize=5)
def pieces(form):
    """Named subassemblies, excluding hidden variants, occupants, logos and blur disks."""
    doc, _, data = source(form)
    parts = []
    rotors = {"urban":"AeroDT_Rotor_28", "tilt":"AeroDT_Rotor_21", "cruise":"AeroDT_Rotor_11"}

    def visit(index, axes, offset):
        node = doc["nodes"][index]
        name = node.get("name","")
        matrix, translation = _local(node)
        axes, offset = axes @ matrix, offset + axes @ translation
        if np.linalg.norm(axes) < 1.e-3:
            return
        for child in node.get("children", []):
            visit(child, axes, offset)
        if "mesh" not in node:
            return
        rotor = name == rotors.get(form)
        if not rotor and not name.startswith(("VSP_Fuselage","VSP_LandingGear","VSP_FuelTank_1_050",
                "VSP_EngineGroup-5-cowling","VSP_Rotor_1_Support","Cabin_","DRONE_GIMBAL","Airframe")):
            return
        if name.startswith("Cabin_occupant"):
            return
        for item in doc["meshes"][node["mesh"]]["primitives"]:
            mat = item["material"]
            label = doc["materials"][mat]["name"]
            if label == "Equipment label" or "Logo" in label:
                continue
            attr = item["attributes"]
            pos = data(attr["POSITION"]) @ axes.T
            if not rotor:
                pos += offset
            normals = unit(data(attr["NORMAL"]) @ np.linalg.inv(axes))
            faces = data(item["indices"]).reshape(-1,3)
            if np.linalg.det(axes) < 0:
                faces = faces[:,::-1]
            parts.append((name, label, mat, pos, normals, faces, channels(data, attr)))

    for root in doc["scenes"][doc.get("scene",0)]["nodes"]:
        visit(root, _DRONE if form == "utility" else np.eye(3), np.zeros(3))
    return parts


def coating(b, form, label, mat, role=None):
    key = role or "stock_"+label.replace(" ","_")
    if key not in b.paints:
        material = source(form)[0]["materials"][mat]
        pbr = material.get("pbrMetallicRoughness",{})
        rgb = np.clip(pbr.get("baseColorFactor",(1.,1.,1.))[:3],0.,1.)**(1/2.2)
        b.paints[key] = ("#"+bytes(np.rint(rgb*255).astype("u1")).hex(),
                         pbr.get("metallicFactor",1.),pbr.get("roughnessFactor",1.))
    return finish(b,key,form,mat)


# The instrument panel of these forms is recessed behind the tapered windscreen, by a part of the height.
_RECESSED = {"cruise", "tilt"}
_RECESS = np.array([.12,.072,0.])


def interior(b, form, transform):
    # Fitted cabin meshes are a separate source from the light exterior LOD.
    # Keep the seat group below the glazing; never add its hidden passengers.
    node = b.node("Interior",0)
    for name, label, mat, v, n, f, uv in pieces(form):
        if not name.startswith("Cabin_"):
            continue
        if name.startswith("Cabin_passenger_"):
            if int(name.split("_")[2]) > b.d["seats"]:
                continue
        if form == "interior" and name.startswith(("Cabin_passenger_", "Cabin_pilot")):
            if not name.endswith(("_cushion","_back_shell","_back_pad","_headrest","_pan","_pedestal")):
                continue
        pos, norm = transform(v,n)
        if form in _RECESSED and name.startswith(("Cabin_panel", "Cabin_screen")):
            pos = pos-_RECESS*b.g["height_m"]
            if name.startswith("Cabin_panel"):
                # Narrower, so that its ends stay inside the skin. The screens keep their width and fill it.
                pos[:,2] *= .60
                norm = unit(norm/[1.,1.,.60])
        # The panel stands behind the two small displays under the screens as well (cockpit_console.js).
        if name == "Cabin_panel":
            pos[pos[:,1] < pos[:,1].mean(),1] -= .18*np.ptp(pos[:,1])
        elif name == "Cabin_dashboard_pedestal":
            pos[:,2] *= 1.21
            norm = unit(norm/[1.,1.,1.21])
        b.parts.append((node,coating(b,form,label,mat),pos,norm,f,uv))


def kp_fit(d, g, form):
    """The donor's body stretched over this design: how its points move, and the three factors."""
    ref = JOINED[form]
    length, width, height = d["length_m"],d["width_m"],g["height_m"]
    sx, sy, sz = length/ref["length"],height/ref["height"],width/ref["beam"]
    def transform(v,n):
        x,y,z = v.T
        xx = (x-ref["center"])*sx
        yy = (y-ref["root"])*sy + .43*height
        if g["wing"]:
            yy -= .213*height*_blend((-xx/length-.18)/.25)
        return np.column_stack((xx,yy,(z-.00127)*sz)),unit(n/[sx,sy,sz])
    return transform,(sx,sy,sz)


def kp_cabin(b, form, body, gear, sleeve):
    ref = JOINED[form]
    d, g = b.d,b.g
    transform,(sx,sy,_) = kp_fit(d,g,form)
    ground = g["clearance_m"]
    # Preserve the tyre section even when the cabin is stretched. Blend
    # into the original strut attachment above the axle, at the belly.
    for item, masks in zip(_library(form)[1],_mounts(form)):
        joint,_,label,paint,v,n,f,uv,mat = item
        if joint or masks[0].all():
            continue
        keep = ~masks[0]
        if not keep.all():
            f = (np.cumsum(keep)-1)[f[keep[f].all(axis=1)]]
            v,n = v[keep],n[keep]
            uv = uv[keep] if uv is not None else None
        pos, norm = transform(v,n)
        node = body
        if label.startswith(("KP2A_gear_","KP2A_tyre_","KP2A_wheel_","KP2A_SKID_skid","KP2A_SKID_rubber")):
            node = gear
            x,y,z = v.T
            foot = (y-ref["belly"])*sy-ground
            if form == "kp2a":
                pivot = np.where(x>1.,2.218,.215)
                pos[:,0] += (x-pivot)*(sy-sx)*(1.-_blend((y-.28)/.22))
            pos[:,1] = foot+(pos[:,1]-foot)*_blend((y-.28)/.23)
        if form=="kp2a_skid" and label=="MI_CarPaint_Blue":
            label="KP2A_pearl_paint"
        key = finish(b,_material(b,label,paint),form,mat)
        if sleeve is not None and label in ("MI_Glass_Windshield_Tinted","KP2A_door_gasket"):
            if _fit_windows(b,pos,norm,f,key,sleeve,body):
                continue
        b.parts.append((node,key,pos,norm,f,uv))
    interior(b,"interior",transform)


# Measured mould-line centre, length, beam, belly and roof, in donor axes.
_CABINS = {
    "urban": (.152,6.400,1.959,.530,2.612),
    "cruise": (-.246,9.144,1.874,.794,2.680),
    "tilt": (.0295,8.337,1.722,.578,2.271),
}


def wheeled_gear(b, gear, form, scale):
    """Fit the KP-2A forks, oleos, wheels and brakes at the original axle stations."""
    center = _CABINS[form][0]
    # Nose X, main X, half track in each donor's model space.
    nose, main, track = {"tilt":(2.947,.314,.793), "cruise":(3.271,.223,.915)}[form]
    h = b.g["height_m"]
    k = h/JOINED["kp2a"]["height"]
    for _,_,label,paint,v,n,f,uv,mat in _library("kp2a")[1]:
        if not label.startswith(("KP2A_gear_", "KP2A_tyre_", "KP2A_wheel_")):
            continue
        x,y,z = v.T
        front = x>1.
        # Scale the rotating parts uniformly. Only the leg above the
        # wheel inclines inwards, so the upper fittings meet the hull.
        top = _blend((y-.28)/.20)
        xx = (np.where(front,nose,main)-center)*scale[0]+(x-np.where(front,2.218,.215))*k
        yy = y*k - b.g["clearance_m"] + .078*h*top
        lateral = track*scale[2] + (.35*b.d["width_m"]-track*scale[2])*top
        zz = (z-.00127)*k+np.where(front,0.,np.sign(z)*(lateral-.846*k))
        key = finish(b,_material(b,label,paint),"kp2a",mat)
        b.parts.append((gear,key,np.column_stack((xx,yy,zz)),n,f,uv))


def nasa_fit(d, g, form):
    center,l,w,belly,roof = _CABINS[form]
    h = g["height_m"]
    scale = np.array([d["length_m"]/l,h/(roof-belly),d["width_m"]/w])
    def transform(v,n):
        pos = (v-[center,(belly+roof)/2,0.])*scale
        if g["wing"] and form!="urban":
            pos[:,1] -= .17*h*_blend((-pos[:,0]/d["length_m"]-.18)/.25)
        return pos,unit(n/scale)
    return transform,scale


def nasa_cabin(b, form, body, gear, sleeve):
    _,_,_,belly,_ = _CABINS[form]
    d,g = b.d,b.g
    h = g["height_m"]
    transform,scale = nasa_fit(d,g,form)

    roles = {"NASA_Glazing":"canopy","NASA_Livery_body":"shell","NASA_Livery_Pillar":"pillar",
             "NASA_Livery_belly":"belly","NASA_Livery_stripe":"trim","NASA_Livery_boom":"sponson",
             "NASA_Livery_Metal":"rim"}
    if form != "urban":
        wheeled_gear(b,gear,form,scale)
    for name,label,mat,v,n,f,uv in pieces(form):
        if not name.startswith(("VSP_Fuselage","VSP_LandingGear","VSP_FuelTank","VSP_EngineGroup")):
            continue
        pos, norm = transform(v,n)
        node = body
        if name.startswith("VSP_LandingGear"):
            if form != "urban":
                continue
            node = gear
            # The quadrotor keeps its original runners on the parking plane.
            sy = (g["clearance_m"]-.50*h)/belly
            pos[:,1] = np.where(v[:,1]<belly,sy*v[:,1]-g["clearance_m"],pos[:,1])
            norm = unit(n/[scale[0],sy,scale[2]])
        key = coating(b,form,label,mat,roles.get(label))
        if sleeve is not None and key in ("canopy","pillar") and _fit_windows(b,pos,norm,f,key,sleeve,body):
            continue
        b.parts.append((node,key,pos,norm,f,uv))
    interior(b,form,transform)


def body_form(d, g):
    """Whose body the design wears."""
    return d.get("body_style") or ("kp2a" if d["seats"]==4 else "urban" if not g["wing"] else
                                   "cruise" if g["pusher"] else "tilt")


# How far the pilot's eye is behind the screens in the metres of the donor, before the back of his seat. A large cabin does not
# lengthen his arm. The screens are 28 degrees below the horizon, as in the finished cockpit of KP-2A.
_REACH = {"interior": .60, "tilt": .70, "cruise": .72, "urban": .75}
_ARM_M = .76
_BELOW = math.tan(math.radians(28.))
# The column of the weather and its gap, of the width of the lower display (cockpit_console.css: 550 + 24 of 1727 px).
_WEATHER_PART = 574/1727


def cockpit_record(d, g):
    """Where the pilot of this design sits and the three screens before him, as `cockpit` of a model's asset.json has it.

    In the frame of the model: forward, up, right in metres. None without seats."""
    if not d["seats"]:
        return None
    form = body_form(d,g)
    if form in JOINED:
        source_form = "interior"
        transform,scale = kp_fit(d,g,form)
    else:
        source_form = form
        transform,scale = nasa_fit(d,g,form)
    screens = []
    for name,_,_,v,n,_,_ in pieces(source_form):
        if not name.startswith("Cabin_screen_"):
            continue
        pos,_ = transform(v,n)
        if form in _RECESSED:
            pos = pos-_RECESS*g["height_m"]
        low,high = pos.min(axis=0),pos.max(axis=0)
        # Upright glass, its face towards the seats.
        screens.append(dict(id=name.removeprefix("Cabin_screen_"),
                            center=[float(low[0]),float((low[1]+high[1])/2),float((low[2]+high[2])/2)],
                            width=float(high[2]-low[2]),height=float(high[1]-low[1]),right=[0.,0.,1.],up=[0.,1.,0.]))
    nav = next(s for s in screens if s["id"]=="nav")
    middle = nav["center"]
    reach = min(_ARM_M,_REACH[source_form]*float(scale[0]))
    # The lower display (cockpit_console.css) has three parts, and the first, the weather, is the KP2A's alone. No lever
    # stands before this panel: the two others are in the middle under the screens.
    width = 2.1*nav["width"]
    lower = dict(nav,id="console",center=[middle[0],middle[1]-.96*nav["height"],middle[2]-_WEATHER_PART/2*width],width=width,height=.72*nav["height"])
    return dict(schema_version=1,eye=[middle[0]-reach,middle[1]+_BELOW*reach,0.],
                forward=[1.,0.,0.],up=[0.,1.,0.],passenger_seats=d["seats"],screens=screens,cockpit_module=dict(lower_display=lower))


def cabin(b):
    d,g = b.d,b.g
    form = body_form(d,g)
    body,gear = b.node("Fuselage",0),b.node("Gear",0)
    sleeve = None
    if g["wing"]:
        # Project the actual cambered root at the window, including edits to
        # wing incidence, sweep and dihedral, before partitioning glass.
        panels = [v for i,paint,v,*_ in b.parts if b.nodes[i]["name"]=="MainWing" and paint=="shell"]
        v = np.concatenate(panels)
        band = abs(v[:,2]) <= .51*d["width_m"]+.03*d["span_m"]
        a = np.arange(16)*math.pi/8
        axes = np.column_stack((np.cos(a),np.sin(a)))
        sleeve = axes,(v[band,:2]@axes.T).max(axis=0)+.023*g["height_m"]
    if form in JOINED:
        kp_cabin(b,form,body,gear,sleeve)
    else:
        nasa_cabin(b,form,body,gear,sleeve)
    b.parent = body
    _letter_plate(b,form,body)
    b.parent = 0

BLADE_SURFACES = {"KP2A_satin_carbon_blade","KP2A_blade_tip_safety_amber","Propeller","Blade tip"}


@lru_cache(maxsize=4)
def blade_sections(form):
    """Move the measured disk centre to the shaft. Keep blade twist, chord and tip caps."""
    sections = []
    if form in ("kp2a","kp2c"):
        front = "KP2_front_L" if form=="kp2a" else "DRONE_TILT_FL"
        axis = np.array([JOINED[form]["shaft"],.4 if form=="kp2a" else .121,0.])
        for joint,_,label,_,v,n,f,uv,mat in _library(form)[1]:
            if joint==front and label in BLADE_SURFACES:
                sections.append((label,mat,v-axis,n,f,uv))
    else:
        for name,label,mat,v,n,f,uv in pieces(form):
            if name.startswith("AeroDT_Rotor") and label in ("NASA_Livery_Blade","NASA_Livery_Blade_Tip","NASA_Livery_Erosion"):
                sections.append((label,mat,v,n,f,uv))
    radius = max(np.hypot(v[:,0],v[:,2]).max() for _,_,v,*_ in sections)
    return radius,sections


def blades(b, fan, form, spin, sign=1, offset=0., small_hub=False):
    radius,sections = blade_sections(form)
    size = .5*b.d["diameter_m"]/radius
    # Reverse the blade hand with the drive. A pushing station points down
    # at zero tilt; reflect chord and winding along with the shaft.
    scale = np.array([size,sign*size,-spin*sign*size])
    if small_hub and form!="kp2c":
        # Retain the small motor and its shaft. Fit a wider KP-2C clamping
        # plate for the 4/5/8-blade sets whose roots begin at up to .13 R.
        for joint,_,label,_,v,n,f,uv,mat in _library("kp2c")[1]:
            if joint=="DRONE_TILT_FL" and label=="Prop hub":
                adapt = .5*b.d["diameter_m"]*np.array([.148/.0175, .023/.009, .148/.0175])
                pos = (v-[JOINED["kp2c"]["shaft"],.121,0.])*adapt+[0.,offset,0.]
                b.parts.append((fan,coating(b,"kp2c",label,mat),pos,unit(n/adapt),f,uv))
    for label,mat,v,n,f,uv in sections:
        key = coating(b,form,label,mat)
        pos = v*scale
        pos[:,1] += offset
        b.parts.append((fan,key,pos,n*np.sign(scale),f[:,::-1] if spin>0 else f,uv))


def drive(b, index, m):
    d = b.d
    r = .5*d["diameter_m"]
    y = m["disk_up_m"]
    sign = 1 if y>0 else -1
    hinge = b.node("Tilt_"+str(index),0,(m["x"],m["z"],m["y"]),
                   [0,0,-.70710678,.70710678] if m["pusher"] else None)
    fan = b.node("Rotor_"+str(index),hinge,(0,y,0))
    # Use the real KP-2A front bearing, silver nacelle and spinner for
    # translating drives, and the low rear bell for fixed lift stations.
    front = m["tilt"] or m["pusher"]
    joints,parts = _library("kp2a")
    joint = "KP2_front_L" if front else next(name for name in joints if "PropellerB_CCW" in name)
    k = r*(.92 if front else .91)
    if b.g["wing"] and not m["pusher"]:
        k,_ = boom_fit(d,m["y"])
    disk = .4 if front else .19
    dy = min(abs(y)/disk, k)
    if abs(y) > dy*disk:
        # The aft disk sits below the wing. Its spacer moves WITH the
        # nacelle about the same local pivot as the propeller.
        b.parent = hinge
        b.tube((0,-sign*.016*r,0),(0,y-sign*dy*disk,0),.092*r,"trim",.105*r,n=24)
    for name,turning,label,paint,v,n,f,uv,mat in parts:
        if name!=joint or label not in ("MI_Plastic_Satin","MI_CarPaint_Silver","MI_Metal_Steel"):
            continue
        scale = np.array([k,sign*dy,k])
        pos = (v-[.05713 if front else 0.,disk,0.])*scale
        if not turning:
            pos[:,1] += y
        key = finish(b,_material(b,label,paint),"kp2a",mat)
        b.parts.append((fan if turning else hinge,key,pos,unit(n/scale),f[:,::-1] if sign<0 else f,uv))
    default = ("kp2c" if not d["seats"] else "urban" if d.get("body_style")=="urban" or
               (not b.g["wing"] and d["seats"]!=4 and not d.get("body_style")) else
               "tilt" if b.g["lift_count"]==8 else "kp2a")
    blades(b,fan,d.get("blade_set",default),m["spin"],sign)
    b.parent = 0


def bridle(b, m, width):
    """Paired bearing faces stay on the fixed boom at a tilting station."""
    x,y,z = m["x"],m["z"],m["y"]
    for s in (-1,1):
        b.tube((x,y,z+s*.58*width),(x,y,z+s*1.12*width),.61*width,"rim",.51*width,n=24)
        b.tube((x,y,z+s*1.10*width),(x,y,z+s*1.18*width),.36*width,"dark",n=24)


@lru_cache(maxsize=1)
def _fixed_socket():
    """The steel spindle runs from inside the original rail into the motor bell."""
    for item,masks in zip(_library("kp2a")[1],_mounts("kp2a")):
        _,_,label,_,v,n,f,uv,mat = item
        if masks is None or label!="MI_Metal_Steel":
            continue
        keep = masks[1] & (v[:,2]>0.)
        if keep.any():
            ref = JOINED["kp2a"]
            axis = [ref["rear"],ref["aft_up"],ref["boom"]+.00127]
            faces = (np.cumsum(keep)-1)[f[keep[f].all(axis=1)]]
            return v[keep]-axis,unit(n[keep]),faces,uv[keep] if uv is not None else None,mat
    raise ValueError("KP-2A 고정 로터 축을 확인하세요.")


@lru_cache(maxsize=1)
def _kp_boom():
    """One straight KP-2A fairing and its nose cap, in original model axes."""
    from .electric_airframes import island_bounds
    for item,masks in zip(_library("kp2a")[1],_mounts("kp2a")):
        _,_,label,_,v,n,f,uv,_ = item
        if masks is None or label!="MI_CarPaint_White" or not masks[1].any():
            continue
        # The white paint batch includes four inserts contoured for the
        # stock joined wing. Leave those behind on the original aircraft.
        lo,hi = island_bounds(v,f)
        keep = masks[1] & (lo[:,2]>0.) & (hi[:,1]-lo[:,1]>.24)
        if keep.any():
            faces = (np.cumsum(keep)-1)[f[keep[f].all(axis=1)]]
            return v[keep],n[keep],faces,uv[keep] if uv is not None else None
    raise ValueError("KP-2A 붐 외피를 확인하세요.")


@lru_cache(maxsize=4)
def kp_boom(front_tilt, rear_tilt):
    """Keep the open KP-2A hinge socket only at ends that carry a tilting nacelle."""
    v,n,f,uv = _kp_boom()
    mid = .5*(v[:,0].min()+v[:,0].max())
    if front_tilt != rear_tilt:
        if front_tilt:
            return v,n,f,uv
        return v*[-1,1,1]+[2.*mid,0.,0.],n*[-1,1,1],f[:,::-1],uv

    # Two fixed rotors use two closed aft ends. Two tilt drives use
    # two forward sockets. Clip once, interpolate the cut and mirror the
    # exact same section, keeping the original contour and vertex colours.
    attr = np.column_stack((v,n,uv))
    distance = (v[:,0]-mid)*(1. if front_tilt else -1.)
    keep = distance>=0.
    ids = np.cumsum(keep)-1
    inside = keep[f]
    faces = ids[f[inside.all(1)]].tolist()
    points = list(attr[keep])
    seam = {}
    for tri in f[inside.any(1)&~inside.all(1)]:
        polygon = []
        i = tri[-1]
        for j in tri:
            if keep[i]!=keep[j]:
                edge = (min(i,j),max(i,j))
                if edge not in seam:
                    t = distance[i]/(distance[i]-distance[j])
                    point = attr[i]+t*(attr[j]-attr[i])
                    point[0],point[3] = mid,0.
                    seam[edge] = len(points)
                    points.append(point)
                polygon.append(seam[edge])
            if keep[j]:
                polygon.append(ids[j])
            i = j
        for k in range(2,len(polygon)):
            faces.append([polygon[0],polygon[k-1],polygon[k]])
    half = np.asarray(points)
    mirrored = half.copy()
    mirrored[:,0] = 2.*mid-half[:,0]
    mirrored[:,3] *= -1.
    both = np.vstack((half,mirrored))
    indices = np.asarray(faces)
    return (both[:,:3],unit(both[:,3:6]),np.vstack((indices,indices[:,::-1]+len(half))),both[:,6:])


def wing_boom(b, motors):
    """Fit a single rigid, straight rail through the wing and both motor seats."""
    d,g = b.d,b.g
    z = motors[0]["y"]
    scale,rise = boom_fit(d,z)
    ref = JOINED["kp2a"]
    x0 = g["wing_x_m"]-abs(z)*math.tan(math.radians(d["sweep_deg"]))
    chord = g["chord_m"]*(1.28-1.12*abs(z)/d["span_m"])
    aft = min(motors,key=lambda m:m["x"])
    fore = max(motors,key=lambda m:m["x"])
    # An end-mounted tilt joint sits just ahead of the cap. A vertical
    # motor needs a full section beneath it, like the KP-2A rear socket.
    front_tilt = fore["tilt"] and fore["x"]>0
    rear_tilt = aft["tilt"] and aft["x"]<0
    v,n,f,uv = kp_boom(front_tilt,rear_tilt)
    lo,hi = v.min(0),v.max(0)
    setback = ref["rear"]-lo[0]
    gap = ref["front"]-hi[0]
    rear = min(aft["x"]+(gap if rear_tilt else -setback)*scale,x0-.48*chord)
    front = max(fore["x"]+(-gap if front_tilt else setback)*scale,x0+.23*chord)
    stretch = np.array([(front-rear)/(hi[0]-lo[0]),scale,scale])
    pos = (v-[lo[0],ref["root"],.5*(hi[2]+lo[2])])*stretch
    pos += [rear,g["wing_z_m"]+rise,z]
    b.parts.append((b.parent,"shell",pos,unit(n/stretch),f,uv))
    for m in motors:
        if m["tilt"]:
            bridle(b,m,.127*scale)
        else:
            points,normals,faces,maps,mat = _fixed_socket()
            key = finish(b,"rim","kp2a",mat)
            b.parts.append((b.parent,key,points*scale+[m["x"],m["z"],z],normals,faces,maps))


def cross_beam(b,m):
    """One swept, tapered monocoque from the roof beam to the motor post."""
    d,g = b.d,b.g
    x,y,z = m["x"],m["z"],m["y"]
    side = 1 if z>0 else -1
    h = g["height_m"]
    r = min(.058*d["diameter_m"],.016*d["span_m"])
    # Adjacent arms share a roof saddle. No joints or spherical elbows.
    root = (0. if abs(x)<1.e-5 else math.copysign(.118*d["length_m"],x))
    p = np.array([root,.415*h,0.])
    q = np.array([x,y-.18*r,z])
    forward = np.array([abs(z),0.,-side*(x-root)])
    forward /= np.linalg.norm(forward)
    theta = np.linspace(0.,math.tau,41)[:,None]
    def section(t):
        center = p+(q-p)*t
        center[1] = p[1]+(q[1]-p[1])*_blend(t)
        chord = (1.13+1.09*(1.-t)**2+.12*t**8)*r
        half = (.62+.38*(1.-t)**2+.20*t**8)*r
        return center+forward*chord*np.cos(theta)+[0.,1.,0.]*(half*np.sin(theta))
    for start,end,mat in ((0.,.92,"shell"),(.92,.95,"trim"),(.95,1.,"shell")):
        b.sheet([section(t) for t in np.linspace(start,end,1+math.ceil((end-start)*20))],mat,flip=side>0)
    b.tube((x,y-.84*r,z),(x,y+.07*r,z),.77*r,"shell",1.04*r,n=32)
    b.tube((x,y-.91*r,z),(x,y-.82*r,z),.60*r,"rim",.78*r,n=32)

@lru_cache(maxsize=1)
def utility_parts():
    from .electric_airframes import island_bounds
    result = []
    for name,label,mat,v,n,f,uv in pieces("utility"):
        lo,hi = island_bounds(v,f)
        # The survey drone's wing, twin fins and motor posts share the
        # paint of the centre pod. Select whole islands, not a box clip.
        keep = (np.maximum(-lo[:,2],hi[:,2])<.20) & (hi[:,1]<.15)
        if not keep.any():
            continue
        faces = (np.cumsum(keep)-1)[f[keep[f].all(axis=1)]]
        result.append((name,label,mat,v[keep],n[keep],faces,uv[keep] if uv is not None else None))
    return result


def utility(b):
    d,g = b.d,b.g
    body,gear = b.node("Fuselage",0),b.node("Gear",0)
    scale = np.array([d["length_m"]/1.319,g["height_m"]/.236,d["width_m"]/.238])
    for name,label,mat,v,n,f,uv in utility_parts():
        pos = (v+[.0795,-.014,0.])*scale
        # Retain the ski and gimbal proportions down to the contact plane.
        pos[:,1] += _blend((-v[:,1]-.05)/.17)*(.234*scale[1]-g["clearance_m"])
        key = coating(b,"utility",label,mat,{"Porcelain":"shell","Graphite composite":"belly",
                      "Optical coating":"canopy"}.get(label))
        node = gear if label=="Carbon twill" else body
        b.parts.append((node,key,pos,unit(n/scale),f,uv))
    b.parent=body
    _letter_plate(b,"utility",body)
    b.parent=0
