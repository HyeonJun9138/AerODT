"""Rework the two KP-2A flight shells in their authored coordinates (+X forward, +Y up).

Keep the mechanical node tree intact. Aircraft skin, door furniture and cabin
parts use their existing material batches at all camera distances.
"""
from __future__ import annotations

import numpy as np

from kp2_finish_mesh import unit
from kp2_trim import Trim, _strip


_BODY_CAP = .143
_POD_CAP = .096
_CAP_SEAM = .23
_BODY_RISE = .005


def white_shells(scene):
    """The white batches holding the tail cone and the two boom ends: one shared batch, or one each."""
    def holding(x, z):
        found = []
        for p in scene.select('MI_CarPaint_White'):
            if p.name.startswith('AeroDTStaticBatch_'):
                v = p.world
                if np.any((v[:,0]<x)&(np.abs(v[:,2]-z)<.09)&(v[:,1]<1.78)):
                    found.append(p)
        if len(found) != 1:
            raise ValueError(f"Expected one white shell at x {x}, z {z}, found {len(found)}")
        return found[0]
    booms = holding(-1.43, 1.626)
    if holding(-1.43, -1.624) is not booms:
        raise ValueError("The two booms are in different batches")
    return holding(-2.31, .002), booms


def _hull_triangles(part):
    """The fuselage and fin feet out of a white batch that may also hold the booms and the wing."""
    tri = part.world[part.faces]
    return tri[np.abs(tri[:,:,2]).min(axis=1)<.9]


def _clip_station(part, station, centre, radius):
    """Clip through the continuous skin forward of the faceted end plate.

    Interpolate every corner attribute, including the existing light bake.
    Use each shared edge only once. A cut must yield a single radial contour.
    """
    xyz, faces = part.world, part.faces.astype(np.int64)
    radial = np.linalg.norm(xyz[:, 1:]-centre, axis=1)
    inside = (radial < radius) & (xyz[:, 0] < station)
    removal = inside[faces]
    crossing = faces[removal.any(axis=1) & ~removal.all(axis=1)]
    if not len(crossing) or np.any(radial[crossing] > radius):
        raise ValueError("Station intersects another part of the airframe")
    splits, replacements = {}, []
    for triangle in crossing:
        polygon = []
        for a, b in zip(triangle, np.roll(triangle, -1)):
            if not inside[a]:
                polygon.append(a)
            if inside[a] != inside[b]:
                key = (min(a,b), max(a,b))
                if key not in splits:
                    splits[key] = len(xyz)+len(splits)
                polygon.append(splits[key])
        for i in range(1, len(polygon)-1):
            replacements.append([polygon[0], polygon[i], polygon[i+1]])
    a, b = np.array(list(splits)).T
    w = ((station-xyz[a,0])/(xyz[b,0]-xyz[a,0]))[:,None]
    for key, col in part.cols.items():
        strip = (1-w)*col[a]+w*col[b]
        if key in ('NORMAL', 'TANGENT'):
            strip[:,:3] = unit(strip[:,:3])
            if key=='TANGENT':
                strip[:,3] = np.where(strip[:,3] < 0, -1., 1.)
        part.cols[key] = np.vstack((col, strip.astype(col.dtype)))
    part.faces = np.vstack((faces[~removal.any(axis=1)], replacements))
    return part.world[len(xyz):]


def _cap_rim(part, station, centre, radius, replace):
    if replace:
        # The first published loft has an exact boundary at this station.
        # Reuse its rim instead of clipping the already cut skin again.
        xyz = part.world
        inside = np.linalg.norm(xyz[:,1:]-centre,axis=1)<radius
        behind = xyz[:,0]<station-2e-6
        remove = inside[part.faces].all(1) & behind[part.faces].any(1)
        cap = xyz[part.faces[remove].ravel()]
        if not len(cap) or cap[:,0].max()>station+2e-6:
            raise ValueError("Cannot isolate the previous KP-2A end cap")
        pos = cap[abs(cap[:,0]-station)<2e-6]
        part.faces = part.faces[~remove]
    else:
        pos = _clip_station(part, station, centre, radius)
    # glTF stores separate copies of a vertex at a UV seam.
    _, unique = np.unique(pos.round(6),axis=0,return_index=True)
    rim = pos[unique]
    polar = np.arctan2(*(rim[:,1:]-centre).T[::-1]) % (2*np.pi)
    order = np.argsort(polar)
    return rim[order], polar[order]


def _stitch(angles, samples):
    """Join the non-uniform cut to equally spaced rings, without a fan pole."""
    n, m = len(angles), len(samples)
    a = np.r_[angles,angles[0]+2*np.pi]
    b = np.r_[samples,samples[0]+2*np.pi]
    i = j = 0
    triangles = []
    while i<n or j<m:
        u, v = i%n, n+j%m
        if j==m or (i<n and a[i+1]<b[j+1]):
            triangles.append((u, v, (i+1)%n))
            i += 1
        else:
            triangles.append((u, v, n+(j+1)%m))
            j += 1
    return np.array(triangles)


def _append_paint(part, points, normals, faces, shade):
    frame = part.frame
    pos = (points-frame[:3,3])@np.linalg.inv(frame[:3,:3]).T
    normal = unit(normals@frame[:3,:3])
    colours = np.c_[np.tile(shade[:,None],(1,3)),np.ones(len(pos))]
    uv = np.c_[points[:,0]+.43*points[:,1],points[:,2]+.61*points[:,1]]
    extra = dict(POSITION=pos, NORMAL=normal, COLOR_0=colours,
                 TEXCOORD_0=uv, TEXCOORD_1=np.tile([-24.,0.],(len(pos),1)))
    part.cols.pop('TANGENT',None)  # Recompute the affected normal-map charts once.
    offset = len(part.cols['POSITION'])
    for key,col in part.cols.items():
        values = extra[key]
        if key=='COLOR_0':
            values = values[:,:col.shape[1]]
            if key in part.normalized:
                values = np.rint(values*np.iinfo(col.dtype).max)
        part.cols[key] = np.vstack((col,values.astype(col.dtype)))
    part.faces = np.vstack((part.faces,faces+offset))


def _fair_end(part, station, y, z, *, replace, boom=False):
    centre = np.array([y,z])
    rim, angle = _cap_rim(part, station, centre, .21 if boom else .152, replace)
    count = 32
    phase = np.arange(count)*2*np.pi/count
    axis = np.c_[np.cos(phase), np.sin(phase)]
    # Intersect rays with the actual polygon edges. The underside of the
    # nacelle is nearly flat and a circular fit here would leave a lip.
    i = np.searchsorted(angle,phase)
    before = rim[i-1,1:]-centre
    edge = rim[i%len(rim),1:]-centre-before
    perp = np.c_[-axis[:,1],axis[:,0]]
    frac = -np.sum(perp*before,axis=1)/np.sum(perp*edge,axis=1)
    section = before+edge*frac[:,None]
    span = _POD_CAP if boom else _BODY_CAP
    rise = .009 if boom else _BODY_RISE
    radii = np.array([.095,.128] if boom else [.108,.111])
    # A short superelliptic cap retains the section well aft of the seam.
    # Sample more densely as the surface turns across its broad end face.
    stations = np.array([0.,.11,_CAP_SEAM,.36,.49,.61,.73,.81,.87,.925,.965,.989,.999])
    rings = []
    for t in stations:
        blend = min(t/.83,1.)
        blend = blend*blend*(3-2*blend)
        profile = (1-blend)*section+blend*radii*axis
        radius = (1-t**2.55)**(1/2.55)
        lift = rise*(1-(1-t)**2)
        yz = centre+profile*radius+[lift,0.]
        rings.append(np.c_[np.full(count,station-span*t),yz])
    rings = np.asarray(rings)
    across = np.roll(rings,-1,axis=1)-np.roll(rings,1,axis=1)
    normals = unit(np.cross(np.gradient(rings,stations,axis=0),across))
    near = np.column_stack([np.interp(angle,phase,n,period=2*np.pi) for n in normals[0].T])
    tip = [station-span,y+rise,z]
    points = np.vstack((rim,rings[1:].reshape(-1,3),tip))
    normal = np.vstack((unit(near),normals[1:].reshape(-1,3),[-1.,0.,0.]))
    stop = len(points)-1
    edge = np.arange(count)+stop-count
    triangles = np.vstack((_stitch(angle,phase),_strip(len(stations)-1,count)+len(rim),
                           np.c_[edge,np.roll(edge,-1),np.full(count,stop)]))
    a,b,c = points[triangles].swapaxes(0,1)
    flip = np.sum(np.cross(b-a,c-a)*normal[triangles].mean(axis=1),axis=1)<0.
    triangles[flip] = triangles[flip,::-1]
    shade = np.clip(.905+.077*normal[:,1],.74,.995)
    # The skin's own light bake runs on across the cut and gives way to the cap's over the first rings.
    skin, bake = part.world, part.cols['COLOR_0'][:,0].astype(float)
    if 'COLOR_0' in part.normalized:
        bake = bake/np.iinfo(part.cols['COLOR_0'].dtype).max
    near = np.flatnonzero(np.linalg.norm(skin[:,1:]-centre,axis=1)<.25)
    near = near[np.abs(skin[near,0]-station)<.06]
    at = np.array([bake[near[np.argmin(np.linalg.norm(skin[near]-p,axis=1))]] for p in rim])
    around = np.interp(phase,angle,at,period=2*np.pi)
    shade[:len(rim)] = at
    for k,t in enumerate(stations[1:]):
        i = slice(len(rim)+k*count,len(rim)+(k+1)*count)
        ease = np.clip(t/.6,0,1)
        ease = ease*ease*(3-2*ease)
        shade[i] = (1-ease)*around+ease*shade[i]
    _append_paint(part,points,normal,triangles,shade)


def _fin_roots(body):
    """Blend the fixed V-tail feet into the dorsal shell below the control hinges."""
    from kp2_outer_skin import Projection

    triangles = _hull_triangles(body)
    for sign in (1,-1):
        projection = Projection(triangles,2,sign)
        x = np.linspace(-2.220,-1.345,55)
        # Keep clear of the moving ruddervators (x <= -1.762, y >= 1.703).
        high = 1.699+.022*np.clip((x+1.763)/.072,0,1)
        high -= .015*np.clip((x+1.405)/.084,0,1)
        a = np.c_[x,np.full(len(x),1.641)]
        b = np.c_[x,high]
        lo,n0 = projection.sample(a)
        hi,n1 = projection.sample(b)
        # Cubic tangency at the two ends. Fair over the small crease
        # between the rising aft cone and the outward cant of the fin.
        n0 = -n0[:,1]/(n0[:,2]+1e-12)
        n1 = -n1[:,1]/(n1[:,2]+1e-12)
        u = np.linspace(0,1,9)[:,None]
        dy = high-1.641
        z = lo[:,2]*(1-u)**2*(1+2*u) + hi[:,2]*u*u*(3-2*u)
        z += dy*u*(1-u)*((1-u)*np.clip(n0,-1.4,1.4)-u*np.clip(n1,-1.4,1.4))
        raw = np.stack(np.broadcast_arrays(x,1.641+dy*u,z),axis=-1)
        skin = projection.sample(raw[:,:,:2].reshape(-1,2))[0][:,2].reshape(z.shape)
        feather = np.minimum(1.,np.minimum(x-x[0],x[-1]-x)/.050)
        raw[:,:,2] = skin+sign*(feather*np.maximum(0,(z-skin)*sign+.0036*np.sin(np.pi*u))-.0009)
        normal = sign*unit(np.cross(np.gradient(raw,axis=1),np.gradient(raw,axis=0)))
        faces = _strip(len(u),len(x),False)
        if sign<0:
            faces=faces[:,::-1]
        _append_paint(body,raw.reshape(-1,3),normal.reshape(-1,3),faces,
                      np.broadcast_to(.845+.028*np.cos(u*np.pi),z.shape).ravel())


def fit_body_joints(scene,kit):
    from kp2_outer_skin import Projection

    # Read a section from each new fairing. Keep a fine service break and
    # fastener heads out of the lower-detail meshes.
    hull,boom = white_shells(scene)
    for part,x,y,z,length in ((hull,-2.306,1.59,.002,_BODY_CAP),(boom,-1.427,1.656,1.626,_POD_CAP),
                              (boom,-1.427,1.656,-1.624,_POD_CAP)):
        xyz = part.world
        mask = (np.abs(xyz[:,0]-(x-_CAP_SEAM*length))<2e-6)&(np.abs(xyz[:,2]-z)<.16)&(xyz[:,1]<1.78)
        points = np.unique(xyz[mask],axis=0)
        order = np.argsort(np.arctan2(points[:,2]-z,points[:,1]-y))
        ring = points[order]
        if len(ring)!=32:
            raise ValueError("Unexpected end cap section")
        kit.tube(ring,.00165,'4d5b67',.18,n=6,loop=True)
        for i in range(0,len(ring),8):
            p = ring[i]
            n = unit(np.cross(ring[(i+1)%len(ring)]-ring[i-1],[1.,0.,0.]))
            kit.head(p+[.009,0.,0.]+n*.001,n,.0028,color='838c8e',socket=False)
    # Shallow unlit lens in a machined mounting ring. The glazing turns at
    # the pole so the silhouette stays round even when viewed in profile.
    centre = np.array([-2.306-_BODY_CAP+.004,1.59+_BODY_RISE,.002])
    for offset,depth,r,colour,metal in ((0,.004,.023,'263845',.28),(.004,.001,.021,'929fa8',.72)):
        p = centre-[offset,0.,0.]
        kit.tube([p,p-[depth,0.,0.]],r,colour,metal,n=24)
    az = np.arange(24)*2*np.pi/24
    radial = np.c_[np.zeros(24),np.cos(az),np.sin(az)]
    phi = np.linspace(0.,np.pi/2,6)[:,None,None]
    normal = np.cos(phi)*radial-np.sin(phi)*[1.,0.,0.]
    point = centre-[.005,0.,0.]+normal*[.002,.018,.018]
    kit.patch(point,unit(normal*[9.,1.,1.]),_strip(6,24),'cee2e4',.26)
    for sign in (-1,1):
        # The boot seam is well below the lowest moving root, on the fixed side.
        skin = Projection(_hull_triangles(hull),2,sign)
        x = np.linspace(-2.218,-1.36,38)
        path = np.c_[x,1.656+.006*np.sin(np.linspace(0,np.pi,len(x)))]
        p,norm = skin.sample(path,.00015)
        kit.tube(p,.0014,'526371',.20,n=5)
        for i in range(1,len(x),6):
            kit.head(p[i]+[0.,.006,0.]-norm[i]*.001,norm[i],.00235,color='768693',socket=False)


def fair_tail(scene):
    body,booms = white_shells(scene)
    # The source can itself be the published GLB. Do not resample a loft or
    # move the inner moulding twice.
    revision = body.primitive.get('extras',{}).get('kp2aTail',0)
    if revision==2:
        return
    if revision not in (0,1):
        raise ValueError("Unknown KP-2A tail revision")
    _fair_end(body,-2.306,1.590,.002,replace=revision==1)
    for z in (1.626,-1.624):
        _fair_end(booms,-1.427,1.656,z,boom=True,replace=revision==1)
    body.primitive.setdefault('extras',{})['kp2aTail'] = 2
    if revision==1:
        return
    _fin_roots(body)
    inner = scene.one('MI_Plastic_Rough')
    xyz = inner.world
    mask = xyz[:,0] < -1.74
    # The original inner moulding protrudes through the rising belly.
    xyz[mask,1:] += .32*(np.array([1.58,.002])-xyz[mask,1:])
    frame = inner.frame
    inner.cols['POSITION'][mask] = (xyz[mask]-frame[:3,3])@np.linalg.inv(frame[:3,:3]).T


def _retire_strip(scene, part):
    """Drop a superseded draw without changing parent indices or transforms."""
    if part.instances != 1:
        raise ValueError("Unexpected shared KP-2A window strip")
    mesh = part.node['mesh']
    batch = scene.parts[mesh]
    scene.doc['meshes'][mesh]['primitives'].pop(batch.index(part))
    batch.remove(part)
    scene.surfaces.remove(part)
    if not batch:
        part.node.pop('mesh')
        scene.parts.pop(mesh)


def _glaze_strip(pane, paint, mask):
    # Black infill replaces part of the outer ply in the source CAD. Transfer
    # those exact triangles to the adjoining pane, including its curved ends.
    # The fixed window uses a different local basis from the batched paint.
    indices = paint.faces[mask].ravel()
    basis = np.linalg.solve(pane.frame, paint.frame)
    pos = paint.cols['POSITION'][indices] @ basis[:3,:3].T + basis[:3,3]
    n = unit(paint.cols['NORMAL'][indices] @ np.linalg.inv(basis[:3,:3]))
    start = len(pane.cols['POSITION'])
    for key, values in [('POSITION',pos),('NORMAL',n)]:
        col = pane.cols[key]
        pane.cols[key] = np.vstack((col,values.astype(col.dtype)))
    # fit_windows regenerates both window UV sets in the final reference frame.
    pane.cols.pop('TEXCOORD_0',None)
    pane.cols.pop('TEXCOORD_1',None)
    pane.faces = np.vstack((pane.faces,np.arange(start,start+len(pos)).reshape(-1,3)))
    paint.faces = paint.faces[~mask]


def clear_cabin_glazing(scene):
    """Keep one real door surround and the cockpit frame on each side."""
    glass = 'MI_Glass_Windshield_Tinted'
    canopy = max(scene.select(glass),key=lambda p:len(p.faces))
    for paint in scene.select('MI_CarPaint_KP2_Black_Inst'):
        tri = paint.world[paint.faces]
        if paint.name.startswith('KP2A_door_panel_'):
            if not np.all((tri[:,:,0]>.23)&(tri[:,:,0]<.25)):
                raise ValueError("Unexpected door glazing layout")
            _glaze_strip(scene.one(glass,paint.name),paint,np.ones(len(tri),bool))
            _retire_strip(scene,paint)
        else:
            # Two narrow rails on the fixed passenger glass behind the cockpit.
            # Preserve the header and the forward windscreen pillar.
            x = tri[:,:,0]
            bands = (((x>.90)&(x<.91))|((x>1.07)&(x<1.09))).all(1)
            bands &= tri[:,:,1].min(1)<1.46
            if bands.any():
                _glaze_strip(canopy,paint,bands)
    for rubber in scene.select('KP2A_cabin_rubber'):
        if not rubber.name.startswith('detailed_cabin_20260923_window_'):
            continue
        tri = rubber.world[rubber.faces]
        x = tri[:,:,0]
        if np.all((x>.23)&(x<.25)):
            _retire_strip(scene,rubber)
        else:
            # The back of each rail was a separate opaque rubber extrusion.
            bars = (((x>.89)&(x<.92))|((x>1.06)&(x<1.10))).all(1)
            rubber.faces = rubber.faces[~bars]
    shade_header_return(scene)
    for seal in scene.select('KP2A_door_gasket'):
        # Keep the three returns along the glass cut. The later rounded
        # perimeter seal already follows the door leaf all the way around.
        tri = seal.world[seal.faces]
        returns = ((abs(tri[:,:,0]-.1)<1e-5).all(1) | (abs(tri[:,:,0]-.72)<1e-5).all(1)
                   | (abs(tri[:,:,1]-1.46)<1e-5).all(1))
        if not returns.any():
            raise ValueError("Missing KP-2A glazing returns")
        seal.faces = seal.faces[returns]


def shade_header_return(scene):
    """One quiet shade on the headliner's outer return below the roof frame.

    The light bake left every other corner of its narrow triangles dark, which read as saw teeth through the
    windscreen. Its corners face outward and are not shared with the ceiling."""
    for part in scene.select('KP2A_cabin_liner'):
        if 'COLOR_0' not in part.cols:
            continue
        xyz = part.world
        n = unit(part.cols['NORMAL'].astype(float)@np.linalg.inv(part.frame[:3,:3]))
        out = np.where(xyz[:,0]>2.05, np.maximum(n[:,0],n[:,2]*np.sign(xyz[:,2])), n[:,2]*np.sign(xyz[:,2]))
        edge = (xyz[:,0]>.72)&(xyz[:,1]>1.402)&(xyz[:,1]<1.474)&(out>.16)
        if not edge.any():
            continue
        colour = part.cols['COLOR_0']
        full = 65535. if colour.dtype==np.uint16 else 1.
        tint = colour[edge,:3].astype(float)
        level = .46-.16*np.clip((xyz[edge,1]-1.415)/.05,0,1)
        tint = tint/np.maximum(tint.max(axis=1,keepdims=True),1e-6)*level[:,None]*full
        colour[edge,:3] = (np.rint(tint) if full>1 else tint).astype(colour.dtype)


def _round_path(x, y, width, height, radius, divisions=4):
    # Extra stations along straight edges let a long window follow the
    # compound curvature of the fuselage all the way to the roof.
    corners = np.array([[1,1],[-1,1],[-1,-1],[1,-1]])
    angle = np.linspace(0,np.pi/2,5)+np.arange(4)[:,None]*np.pi/2
    radial = np.stack((np.cos(angle),np.sin(angle)),axis=-1)
    mids = [x,y]+corners*np.array([width/2-radius,height/2-radius])
    curves = mids[:,None,:]+radius*radial
    outline, directions = [], []
    for i, curve in enumerate(curves):
        outline.extend(curve)
        directions.extend(radial[i])
        for t in np.arange(1,divisions)/divisions:
            outline.append(curve[-1]*(1-t)+curves[(i+1)%4,0]*t)
            directions.append(radial[i,-1])
    return np.asarray(outline), np.asarray(directions)


def _reveal(kit, contour, direction, out, rows, color, metal):
    # Each section describes a rounded return, not a flat stripe printed on glass.
    rails = [contour+a*direction+b*out for a,b,_,_ in rows]
    normals = [unit(c*direction+d*out) for _,_,c,d in rows]
    kit.patch(rails,normals,_strip(len(rows),len(contour)),color,metal)


def _door_frame(kit, exterior, sign):
    out = np.array([0.,0.,sign])
    def return_axis(points):
        # The leaf sweeps past the boarding path at 96 degrees. Taper the
        # head rail into its upper hinge so it stays inside the clearance.
        hinge = np.clip((points[:,0]-.48)/.15,0.,1.)
        top = np.clip((points[:,1]-1.29)/.13,0.,1.)
        return out*(1.-.38*hinge*top)[:,None]
    # The actual opening spans x=.10 to .72. Leave just the blade radius
    # at each side so a clear sliver cannot appear between seal and jamb.
    xy, d = _round_path(.410,1.101,.615,.706,.045,7)
    rim = exterior.sample(xy)[0]
    radial = np.c_[d,np.zeros(len(d))]
    # The outer blade seal sits in the original cut, the inner return
    # closes the exposed thickness of the leaf when seen from the step.
    _reveal(kit,rim,radial,out,[
        (.002, .0006,1,0),(.001,.0035,.3,1),(-.002,.0039,-.4,1),
        (-.004,-.002,-1,0)],'25333d',.04)
    _reveal(kit,rim,radial,return_axis(rim),[
        (.0015,-.001,1,.4),(.0015,-.021,1,0),(-.003,-.027,.3,-1),
        (-.012,-.027,0,-1),(-.015,-.019,-1,0)],'9ca9ac',.26)

    xy, d = _round_path(.410,1.245,.591,.401,.058,6)
    xy[:,1] += .049*np.clip((.256-xy[:,0])/.14,0,1)*np.clip((1.18-xy[:,1])/.080,0,1)
    rim = exterior.sample(xy)[0]
    radial = np.c_[d,np.zeros(len(d))]
    # Continuous dark frit, satin keeper and the softly bevelled inner
    # glazing bead follow the uninterrupted moving pane.
    _reveal(kit,rim,radial,return_axis(rim),[
        (.013,-.005,1,.1),(.011,.004,.25,1),(-.004,.005,0,1),
        (-.007,.001,-1,.4),(-.006,-.022,-1,0),(.010,-.022,0,-1)],'182931',.12)
    _reveal(kit,rim,radial,out,[
        (.010,.0044,1,1),(.008,.006,0,1),(.006,.004,-1,.6)],'8da2a9',.68)
    _reveal(kit,rim,radial,return_axis(rim),[
        (.010,-.018,1,0),(.010,-.029,.3,-1),(-.007,-.030,0,-1),
        (-.013,-.025,-1,-.35),(-.009,-.002,-1,0)],'bec5bf',.08)
    # A trim strip covers the glass-to-lining junction below the pane.
    x = np.linspace(.126,.693,18)
    rail = exterior.sample(np.c_[x,1.029+.051*np.maximum(0,(.258-x)/.14)])[0]
    kit.tube(rail-.031*out,.008,'535f68',.10,n=7)
    kit.tube(rail-.037*out+[0,.002,0],.0022,'c5ab7c',.43,n=6)


def _door_hardware(kit, exterior, lining, sign):
    def pad(project, x, y):
        points, n = project.sample([[x,y]])
        normal = n[0]
        out = unit(np.cross([0,1,0],normal))
        up = unit(np.cross(normal,out))

        def plate(w,h,d,r,colour,metal,offset=0,dy=0,dx=0):
            at = points[0]+offset*normal+dy*up+dx*out
            kit.plate(at,out,up,w,h,d,r,colour,metal,steps=2)
        return plate, points[0], normal, out, up

    # Flush external paddle. Stay below the retained EXIT legend and leave
    # the mechanical cylinder at x=.306 and the hinge axis at x=.72 clear.
    plate, origin, normal, along, up = pad(exterior,.228,.891)
    plate(.124,.037,.010,.014,'596971',.7,.002)
    plate(.118,.031,.006,.013,'152129',.06,.006)
    plate(.095,.015,.006,.006,'ced6d8',.59,.009,.004)
    plate(.016,.015,.006,.004,'71828a',.54,.009,.004,.047*sign)

    # Lined recess, returned end mounts and a rounded passenger pull.
    plate, origin, normal, along, up = pad(lining,.408,.872)
    plate(.250,.062,.013,.024,'263340',.08,.002)
    plate(.211,.047,.008,.018,'0f1d28',.09,.008)
    profile = np.array([[-.100,.008],[-.100,.021],[-.094,.031],[-.083,.035],
                        [-.062,.037],[.062,.037],[.083,.035],[.094,.031],[.100,.021],[.100,.008]])
    pull = origin+profile[:,0:1]*along+profile[:,1:]*normal
    kit.tube(pull,.0105,'acb7bb',.70,n=10)
    kit.tube(pull[3:7],.0116,'334556',.09,n=10)
    for i in (-1,1):
        plate(.037,.037,.008,.011,'70808a',.5,.012,dx=.099*i)
    # Recessed release with a red safety tab, separate from the grab handle.
    plate, _, _, _, _ = pad(lining,.216,.958)
    plate(.096,.044,.010,.009,'33404a',.23,.002)
    plate(.076,.026,.005,.006,'152128',.04,.008)
    plate(.055,.013,.007,.004,'d8dfe1',.62,.011,.002)
    plate(.012,.013,.007,.003,'cf5637',.20,.011,.002,.029*sign)
    # Ribbed lower kick panel, with a seam around the upholstered inset.
    xy, _ = _round_path(.41,.846,.495,.134,.025,6)
    out = np.array([0.,0.,sign])
    kit.tube(lining.sample(xy)[0]-.002*out,.0028,'344455',.12,n=5,loop=True)
    x = np.linspace(.242,.581,11)
    for y in (.788,.800,.812):
        base = lining.sample(np.c_[x,np.full(len(x),y)])[0]
        kit.tube(base-.001*out,.0026,'56646a',.21,n=5)


def fit_door_leaves(scene):
    from kp2_outer_skin import Projection

    for sign in (1,-1):
        # Locate by pivot side. Some source node names predate the corrected
        # left/right convention. Never attach a door part to a fixed bulkhead.
        target, = [p for p in scene.select('KP2A_pearl_paint')
                   if p.name.startswith('AeroDTStaticBatch_') and p.frame[2,3]*sign>.5]
        surfaces = [p for p in scene.surfaces if p.name.startswith(('KP2A_door_panel_', 'AeroDTStaticBatch_',
                    'KP2A_cabin_liner_door_')) and p.frame[2,3]*sign>.5]
        def projected(materials,side):
            triangles = [p.world[p.faces] for p in surfaces if p.finish in materials]
            return Projection(np.concatenate(triangles),2,side)
        outside = projected({'MI_CarPaint_White','MI_Glass_Windshield_Tinted',
                             'KP2A_SKID_lower_slate','KP2A_SKID_cheat_line_teal'}, sign)
        inside = projected({'KP2A_cabin_lower','KP2A_cabin_liner','KP2A_cabin_aluminium'}, -sign)
        detail = Trim(surface=28)
        _door_frame(detail,outside,sign)
        _door_hardware(detail,outside,inside,sign)
        target.cols.pop('TANGENT',None)
        detail.fit(target)


def _bulkhead(kit):
    # The rear bulkhead is x=-.6. Use its flat centre above the luggage.
    right, up = np.array([0.,0.,-1.]), np.array([0.,1.,0.])
    def panel(x,y,z,w,h,d,r,colour,metal=.05):
        kit.plate([x,y,z],right,up,w,h,d,r,colour,metal,steps=3)
    panel(-.595,1.222,0,.644,.471,.013,.068,'46505c')
    panel(-.588,1.224,0,.626,.458,.009,.063,'a39986',.38)
    panel(-.584,1.225,0,.619,.450,.010,.062,'394451')
    for side in (-1,1):
        z = side*.151
        panel(-.579,1.222,z,.296,.426,.009,.046,'596370')
        panel(-.574,1.221,z,.282,.407,.008,.040,'485663')
        # Recessed finger pulls with inset latch tabs.
        panel(-.570,1.155,side*.051,.048,.073,.006,.012,'1a2835')
        panel(-.567,1.165,side*.051,.037,.037,.007,.008,'aaa797',.60)
        panel(-.563,1.160,side*.051,.026,.003,.002,.001,'374453')
        for x in (.122,.195,.254):
            kit.tube([[-.5695,1.055,side*x],[-.5695,1.391,side*x]],
                     .0012,'6c757d',.06,n=5)
    # A recessed return grille and a warm cabin lamp under a brushed visor.
    panel(-.566,1.341,0,.265,.102,.011,.023,'899295',.45)
    panel(-.559,1.341,0,.252,.089,.006,.017,'192734')
    for i in range(5):
        y=1.312+i*.0144
        kit.tube([[-.555,y,-.111],[-.555,y,.111]],.0039,'6b7981',.32,n=6)
    panel(-.566,1.464,0,.334,.025,.072,.011,'3b4751',.20)
    panel(-.535,1.454,0,.292,.012,.009,.005,'ffe2b2',.09)
    for sign in (-1,1):
        jamb = np.array([[-.602,1.001,.281],[-.598,.997,.310],[-.598,1.015,.340],
                         [-.598,1.325,.341],[-.598,1.390,.330],[-.598,1.450,.300],
                         [-.598,1.498,.231],[-.598,1.501,.184],[-.598,1.466,.159]])
        jamb[:,2] *= sign
        kit.tube(jamb,.009,'77818a',.18,n=8)


def _thresholds(kit):
    for sign in (-1,1):
        # Leave the original tread surface and opening sweep intact.
        # The shoe plate and its traction strips stay below the leaf.
        def tread(x,z,w,h,y,d,colour,metal):
            kit.plate([x,y,z*sign],[1.,0.,0.],[0.,0.,-1.],w,h,d,
                      .007,colour,metal,steps=2)
        tread(.476,.469,.389,.115,.7397,.0021,'858f94',.72)
        for z in (.430,.449,.468,.487,.506):
            tread(.476,z,.359,.006,.74086,.0006,'29353f',.12)
        for x in (.294,.658):
            for z in (.423,.515):
                kit.head(np.array([x,.74076,z*sign]),np.array([0.,1.,0.]),
                         .0027,color='52616a',socket=False)
        # A drop edge returns inside the riser. The passenger path is centred
        # on the existing steps, so no rail reaches out into the aisle.
        kit.tube([[.29,.737,.414*sign],[.659,.737,.414*sign]],.0032,'c6b590',.33,n=7)
        # Wrap the outer sill all the way to its end stops. Its aft end
        # follows the narrowing fuselage beside the rear seat.
        x = np.linspace(.107,.712,20)
        edge = np.interp(x,[.107,.18,.24,.36,.49,.62,.712],
                        [.522,.529,.536,.549,.555,.556,.556])
        if sign<0:
            edge -= .0028
        def sill(z,y):
            return np.column_stack((x,np.full_like(x,y),sign*np.broadcast_to(z,x.shape)))
        shape = [sill(.475,.729),sill(.475,.740),sill(.479,.741),
                 sill(edge-.003,.741),sill(edge,.739),sill(edge,.734)]
        normals = np.array([[0.,0.,-sign],[0.,.8,-.6*sign],[0.,1.,0.],
                            [0.,1.,0.],[0.,.6,.8*sign],[0.,0.,sign]])
        kit.patch(shape,normals[:,None,:],_strip(len(shape),len(x),False),'a2a9a9',.70)
        kit.tube(sill(edge-.008,.7407),.0011,'313d45',.12,n=6)
        for start,end in ((.137,.262),(.291,.493),(.53,.68)):
            tread((start+end)/2,.516,end-start,.007,.74105,.00045,'374854',.12)


def _reading_stations(kit):
    # A shallow pair of passenger-service units on each side of the ceiling.
    # The continuous factory lighting strips pass inboard at z=+/-.24.
    for sign in (-1,1):
        for x,y,slope in ((.302,1.475,.035),(1.10,1.510,.014)):
            u = unit([1.,slope,0.])
            v = unit([slope*.12*sign,-.12*sign,1.])
            down = unit(np.cross(u,v))
            center = np.array([x,y,.319*sign])
            kit.plate(center,u,v,.204,.081,.030,.024,'919a9e',.14,steps=3)
            kit.plate(center+.014*down,u,v,.195,.073,.006,.020,'3e4c57',.14,steps=2)
            for i in (-1,1):
                p = center+i*.052*u
                kit.tube([p+.015*down,p+.020*down],.026,'adbac1',.50,n=14)
                kit.tube([p+.020*down,p+.022*down],.021,'142434',.07,n=14)
                if i>0:
                    kit.tube([p+.022*down,p+.025*down],.017,'ffe8c1',.05,n=14)
                else:
                    for k in (-1,0,1):
                        q = p+.023*down+k*.009*v
                        kit.tube([q-.014*u,q+.014*u],.0022,'81929b',.25,n=5)


def _cabin_sides(kit):
    for sign in (-1,1):
        # Cover the intersecting lower liner and old seat-rail skins with
        # a single moulded kick panel and recessed return slots.
        along = np.array([-sign,0.,0.])
        up = np.array([0.,1.,0.])
        out = np.array([0.,0.,sign])
        def side(x,y,z,w,h,d,r,colour,metal=.09):
            kit.plate([x,y,sign*z],along,up,w,h,d,r,colour,metal,steps=2)
        side(1.023,.705,.429,.593,.138,.023,.011,'344350')
        side(1.020,.692,.416,.510,.076,.006,.011,'202d38')
        for y in (.668,.683,.698,.713):
            side(1.020,y,.412,.476,.006,.005,.002,'627078',.32)
        side(1.023,.774,.437,.594,.011,.044,.005,'879397',.4)
        # A continuous reveal below the passenger glazing and the upholstered
        # B-pillar. Stop aft of the pilot's sight line and forward of the hinge.
        rail = np.array([[.737,1.012,.532],[.78,1.012,.534],[1.005,1.012,.534],
                         [1.169,1.012,.532],[1.26,1.012,.532],[1.304,1.012,.535]])
        rail[:,2] *= sign
        kit.tube(rail,.009,'415361',.12,n=8)
        kit.tube(rail-.008*out+[0.,.002,0.],.0017,'cbb48a',.35,n=6)
        # Bond the fixed jamb to the edge of the glass. Its outer face follows
        # the window stations between the sill and header on the fixed side
        # of the x=.72 hinge, with no second bar standing out on the pane.
        y = np.array([1.015,1.027,1.107,1.318,1.395,1.463])
        skin = .0013+sign*np.array([.581,.581,.5806,.573,.5664,.5542])
        centre = np.c_[np.full_like(y,.731),y,skin]
        section = np.array([[-.0107,-.004],[-.0107,-.018],[-.007,-.023],[.006,-.023],
                            [.011,-.019],[.011,-.002],[.008,.0007],[-.008,.0007]])
        profile = centre[:,None,:]+section[:,0:1]*[1.,0.,0.]+section[:,1:]*out
        tangent = np.roll(profile,-1,axis=1)-np.roll(profile,1,axis=1)
        n = sign*unit(np.cross(np.gradient(profile,axis=0),tangent))
        kit.patch(profile,n,_strip(len(y),len(section)),'31414a',.12)
        kit.cap(profile[0],-up,'31414a')
        kit.cap(profile[-1],up,'31414a')
        # Fold the window cap into the padded pillar, including its inboard end.
        side(.748,1.012,.538,.039,.033,.028,.008,'465760',.19)
        # Two captive pivot caps on each of the existing fixed hinge leaves.
        for y in (.828,.977):
            c = np.array([.733,y,.591 if sign>0 else -.588])
            kit.tube([c-.019*up,c+.019*up],.005,'657785',.55,n=8)
            for end in (-1,1):
                kit.tube([c+end*.018*up,c+end*.022*up],.006,'b3bbba',.62,n=8)


def finish_cabin(kit):
    _cabin_sides(kit)
    _bulkhead(kit)
    _thresholds(kit)
    _reading_stations(kit)


def pack_opaque_paint(scene):
    # The fourth component of these opaque paint colours is exactly 1.
    # VEC3 stores the very same RGB without duplicating alpha at each vertex.
    for part in scene.surfaces:
        if part.finish not in {'MI_CarPaint_White','MI_CarPaint_Blue','MI_CarPaint_Silver','KP2A_pearl_paint'}:
            continue
        color = part.cols.get('COLOR_0')
        if color is not None and color.dtype==np.float32 and color.shape[1]==4 and np.all(color[:,3]==1):
            part.cols['COLOR_0'] = color[:,:3]
    # The wiper carries two canopy depths in UV0. Preserve them as normalized
    # offsets from station 2 without growing the entire trim draw to float UVs.
    trim = scene.one('KP2A_cabin_precision_trim')
    tag = trim.cols['TEXCOORD_1']
    blade = (tag[:, 0] == -28) & (tag[:, 1] > 2.)
    uv = np.zeros((len(tag), 2), np.uint16)
    depths = trim.cols['TEXCOORD_0'][blade] - 2.
    if np.any((depths < 0) | (depths > 1)):
        raise ValueError("Wiper depth outside the packed canopy range")
    uv[blade] = np.rint(depths*65535).astype(np.uint16)
    trim.cols['TEXCOORD_0'] = uv
    trim.normalized.add('TEXCOORD_0')
