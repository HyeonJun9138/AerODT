"""Close-range hardware for both KP-2 variants. No changes to their rig or aerodynamic shape."""
from __future__ import annotations

import numpy as np

from kp2_finish_mesh import unit
from kp2_trim import Trim, _strip, _circle


class Projection:
    """Sample the first visible triangle facing an axis, including discontinuous parts of the skin."""
    def __init__(self, triangles, axis, sign=1):
        self.axis, self.sign = axis, sign
        self.i, self.j = (axis+1)%3, (axis+2)%3
        a,b,c = np.asarray(triangles,float).swapaxes(0,1)
        e, f = b-a, c-a
        normal = np.cross(e,f)
        keep = np.abs(normal[:,axis])>1.e-12
        div = normal[keep,axis,None]
        self.base, self.b, self.c = a[keep], e[keep], f[keep]
        self.normal = unit(normal[keep])*np.sign(div)*sign
        self.u = np.c_[self.c[:,self.j],-self.c[:,self.i]] / div
        self.v = np.c_[-self.b[:,self.j],self.b[:,self.i]] / div
        pts = triangles[keep][:,:,[self.i,self.j]]
        self.low, self.high = pts.min(axis=1)-1.e-8, pts.max(axis=1)+1.e-8

    def sample(self, points, lift=0.):
        points = np.atleast_2d(points)
        low, high = points.min(axis=0), points.max(axis=0)
        group = np.where(((self.high>=low)&(self.low<=high)).all(axis=1))[0]
        hits, norms = [], []
        for p in points:
            s = group[((self.low[group]<=p)&(self.high[group]>=p)).all(axis=1)]
            d = p-self.base[s][:,[self.i,self.j]]
            u, v = (self.u[s]*d).sum(axis=1), (self.v[s]*d).sum(axis=1)
            inside = (u>=-1.e-7)&(v>=-1.e-7)&(u+v<=1.0000001)
            if not inside.any():
                raise ValueError(f"No skin below {p.tolist()} on axis {self.axis}")
            r = s[inside]
            hit = self.base[r]+self.b[r]*u[inside,None]+self.c[r]*v[inside,None]
            index = np.argmax(hit[:,self.axis]*self.sign)
            normal = self.normal[r[index]]
            hits.append(hit[index]+normal*lift)
            norms.append(normal)
        return np.array(hits), np.array(norms)

    def seam(self, kit, path, width, color="69747b", *, loop=False):
        points, _ = self.sample(path, width*.16)
        kit.tube(points, width*.5, color, .26, n=6, loop=loop)

    def rivets(self, kit, path, size, *, color="a6adb0", socket=False):
        points, normals = self.sample(path, size*.025)
        for p, n in zip(points,normals):
            kit.head(p,n,size,color=color,socket=socket)


def _spinner(p, forward):
    """Revolve the measured profile about the existing shaft rather than the mesh bounds."""
    centre = p.frame[:3,3]
    a,b,c = unit(p.frame[:3,:3].T)
    pearl = p.finish == "KP2A_SKID_pearl_trim"
    kit = Trim(surface=24 if pearl else 25)
    n = 64
    radial = _circle(n) @ np.stack([a,c])
    # Hard reveal behind the rotating cone and the machined attachment band.
    stations = [(0.,.1618),(.001,.1645),(.003,.1656),(.007,.1656),(.009,.164)]
    if forward:
        stations.extend([(.012,.164),(.014,.1661),(.041,.166),(.058,.1656),(.085,.1642),
                         (.113,.162),(.145,.159),(.176,.155),(.201,.151),(.229,.145),
                         (.25,.139),(.269,.133),(.289,.126),(.308,.119),(.333,.108),
                         (.358,.094),(.381,.079),(.402,.062),(.417,.046),(.428,.031),
                         (.435,.018),(.437,.008),(.4375,.002)])
    else:
        stations.extend([(.012,.164),(.014,.1666),(.044,.1666),(.084,.1652),
                         (.118,.1629),(.135,.1612),(.141,.159)])
    profile = np.asarray(stations)
    normals = unit(np.gradient(profile,axis=0))
    rings = centre + profile[:,0,None,None]*b + profile[:,1,None,None]*radial
    ns = normals[:,0,None,None]*radial - normals[:,1,None,None]*b
    for start,stop,color,metal in [(0,3,"6d7782",.65),(3,5,"15191d",.21),
                                   (5,len(profile)-1,"f4f5f4" if pearl else "303a44",.31)]:
        kit.patch(rings[start:stop+1],ns[start:stop+1],_strip(stop+1-start,n),color,metal)
    kit.cap(rings[0],-b,"12151a")
    kit.cap(rings[-1],b,"f2f4f5" if pearl else "303a44")
    for angle in np.arange(10)*np.pi*.2+.11:
        ray = a*np.cos(angle)+c*np.sin(angle)
        kit.head(centre+b*.025+ray*.1666,ray,.0038,color="838b93",socket=False)
    # The little annulus above the inlet stays on the rotating cone as it tilts.
    kit.tube(centre+b*.064+radial*.1651,.0015,"616c78",.59,n=6,loop=True)
    kit.fit(p,replace=True)
    if not pearl:
        p.material["pbrMetallicRoughness"] = dict(metallicFactor=.2,roughnessFactor=.34)


def _cooling_bank(kit, skin, centre, ray):
    """Three vent reveals on the actual curved barrel, including its narrowing shoulder."""
    axial = np.array([1., 0., 0.])
    lateral = np.cross(axial, ray)
    frame = np.stack((axial, lateral, ray))
    surface = Projection((skin - centre) @ frame.T, 2)
    # Follow the taper along each slot. Roll the perimeter into the parent mesh
    # and lift the thin rim above the dark centre, all in the moving cowl frame.
    u = np.r_[-.022, -.0208, np.linspace(-.0175, .0175, 8), .0208, .022]
    span = np.r_[.36, .80, np.ones(8), .80, .36]
    widths = .0054 * span[:, None] * np.array([-1., -.79, -.61, .61, .79, 1.])
    heights = np.tile([-.00042, .00064, .00027, .00027, .00064, -.00042], (len(u), 1))
    heights[[0, -1]] = -.00042
    for offset in (-.0165, 0., .0165):
        q = np.stack((np.broadcast_to(.151 + u[:, None], widths.shape), widths + offset), axis=-1)
        points, _ = surface.sample(q.reshape(-1, 2))
        points[:, 2] += heights.ravel()
        xyz = (centre + points @ frame).reshape(len(u), -1, 3)
        along, across = np.gradient(xyz, axis=(0, 1))
        normals = unit(np.cross(across, along))
        for left, right, color in [(0, 3, '717d86'), (2, 4, '19222b'), (3, 6, '717d86')]:
            kit.patch(xyz[:, left:right], normals[:, left:right],
                      _strip(len(u), right-left, False), color, .34)


def _cowl(p):
    # Fit against the shell only. Earlier trim carries its own label and is
    # replaced by Trim.fit, so repeated exports never project onto old vents.
    base = p.cols['TEXCOORD_1'][:, 0] != -28
    skin = p.world[p.faces[base[p.faces].all(axis=1)]]
    p.cols.pop("TANGENT", None)
    pivot = p.frame[:3, 3]
    centre = pivot + [0., -.057125, 0.]
    kit = Trim(surface=28)
    radial = _circle(64)[:, [0, 0, 1]] * [0, 1, 1]
    for x, r, color in [(.199, .0027, "5f6871"), (.205, .0021, "dcdedd")]:
        kit.tube(centre + [x, 0, 0] + radial*.1662, r, color, .58, n=7, loop=True)
    for t in np.arange(12)*2*np.pi/12:
        ray = np.array([0., np.cos(t), np.sin(t)])
        kit.head(centre + [.189, 0, 0] + .1661*ray, ray, .0035, color="8d949a")
        if abs(ray[1]) >= .48:
            _cooling_bank(kit, skin, centre, ray)

    # Concentric hub shoulders turn with the drum. Both ends stop inside
    # the fork's .132 inner faces, without extending the spindle or the horn.
    for sign in (-1, 1):
        kit.tube([pivot+[0., 0., sign*w] for w in (.099, .119, .125, .1285)],
                 [.050, .048, .044, .040], "87929c", .6, n=36, caps=True)
    kit.fit(p)
    # The flight shader uses a separate trim tone; the gallery reads COLOR_0.
    hardware = p.cols['TEXCOORD_1'][:, 0] == -28
    albedo = p.cols['COLOR_0'][hardware, :3].mean(axis=1)
    p.cols['TEXCOORD_1'][hardware, 1] = -albedo
    p.cols['COLOR_0'][hardware, :3] = np.where(albedo < .025, .06, .40+.60*albedo)[:, None]


def _wheel(p):
    nose = 'nose' in p.name
    c = p.frame[:3,3]
    kit = Trim(surface=28)
    xy = _circle(36) @ np.eye(3)[:2]
    for sign in ((-1,1) if nose else (np.sign(c[2]),)):
        up = np.array([0.,0.,sign])
        axle = c+up*(.116 if nose else .0254)
        kit.tube(axle+.0764*xy,.0024,"dfe6e9",.77,loop=True,n=6)
        kit.tube(axle+.0571*xy,.0019,"838f97",.79,loop=True,n=6)
        # Recessed cooling holes and the hexagonal lug heads are on the wheel,
        # so even low-speed taxiing turns them with that particular axle.
        for t in np.arange(8)*np.pi*.25:
            r = np.array([np.sin(t),np.cos(t),0.])
            o = np.cross(up,r)
            hole = axle+r*.047
            kit.plate(hole,o,r,.014,.016,.0026,.006,"242a33",.2,steps=2)
            lug = axle+r*.031
            kit.tube([lug,lug+up*.0038],.0042,"d2d7da",.81,n=6)
            kit.head(lug+up*.0038,up,.00267,color="95999c",socket=False)
    kit.fit(p)


def fit_moving(scene):
    for p in scene.surfaces:
        if p.finish in ("MI_Plastic_Satin", "KP2A_SKID_pearl_trim"):
            if "_PublicParts_Propeller" in p.name:
                _spinner(p, "_PropellerA_" in p.name)
            elif p.name.endswith("_black_cap"):
                if 'TEXCOORD_1' not in p.cols:
                    if p.finish == "MI_Plastic_Satin":
                        p.cols["COLOR_0"] = np.tile(np.float32([.029,.041,.058,1]),
                                                    (len(p.cols['POSITION']),1))
                        p.tag(25,.28)
                    else:
                        p.tag(24,.22)
        elif p.name.endswith("_tilt_cowl"):
            if 'TEXCOORD_1' not in p.cols:
                p.tag(24,.22)
            _cowl(p)
        elif p.finish == "KP2A_wheel_alloy":
            if 'TEXCOORD_1' not in p.cols:
                p.tag(29,.62)
            _wheel(p)

def _strip_points(a,b,steps):
    return np.linspace(a,b,steps)


def _access(kit, skin, center, half, radius, gauge, size):
    path = []
    for corner,sign in enumerate(((1,1),(-1,1),(-1,-1),(1,-1))):
        a = np.linspace(corner,corner+1,4)*np.pi/2
        points = center+sign*(np.array(half)-radius)+radius*np.stack([np.cos(a),np.sin(a)],axis=1)
        if corner:
            path.extend(_strip_points(path[-1],points[0],5)[1:-1])
        path.extend(points)
    path.extend(_strip_points(path[-1],path[0],5)[1:-1])
    skin.seam(kit,path,gauge,"596268",loop=True)
    skin.rivets(kit,np.asarray(center)+np.array([[1,1],[-1,1],[-1,-1],[1,-1]])*
                (np.asarray(half)-radius*.91),size,color="747c83",socket=True)


def _bracket(kit, centre, x, y, width, height):
    z = unit(np.cross(x,y))
    kit.plate(centre,x,y,width,height,.0035,.0034,"454d55",.33)
    kit.plate(centre+z*.0012,x,y,width*.81,height*.83,.0021,.0027,"23282f",.06)
    for offset in np.linspace(-.32,.32,5):
        pos = centre+z*.003+y*height*offset
        kit.plate(pos,x,unit(y+z*.63),width*.77,height*.092,.0015,.0006,"81898d",.46,steps=1)


def _skid_lamp(kit):
    """Fixed pod on the belly of the skid airframe, independent of suspension travel."""
    axis = unit(np.array([1., -.14, 0.]))
    origin = np.array([2.18758, .510, 0.])
    # A tapered fairing joins the upper housing to the underside of the fuselage.
    kit.tube([[2.134, .577, 0.], [2.144, .549, 0.], [2.148, .520, 0.]],
             [.041, .034, .026], '414e59', .36, n=24)
    kit.tube([origin + axis*x for x in (-.083, -.067, -.023, -.007, -.001)],
             [.019, .031, .032, .030, .027], '29363e', .43, n=32)
    rim = _circle(32) @ np.stack(([0., 0., 1.], np.cross([0., 0., 1.], axis)))
    kit.tube(origin + .026*rim, .0022, '8796a2', .62, n=6, loop=True)
    # A negative tone distinguishes the luminous face from the fixed housing.
    kit.cap(origin + .024*rim, axis, '8d9da4', -2.)


def _taxi_lamp(scene, kit):
    """Register the taxi beam on the fixed cylinder, clear of the sprung fork."""
    lens = scene.one('KP2A_taxi_light_lens_on')
    origin = lens.frame[:3, 3]
    xyz = lens.cols['POSITION']
    axis = unit(xyz.max(axis=0)+xyz.min(axis=0))
    # Match the fall per metre used by the light pass. The source cylinder
    # points above horizontal because the forward axis follows the raked strut.
    forward = unit(np.array([1., -.14, 0.]))
    side = np.array([0., 0., 1.])
    vertical = np.cross(side, forward)
    if np.linalg.norm(axis-forward)>1.e-5:
        turn = np.outer(forward, axis)+np.outer(vertical, np.cross(side, axis))+np.outer(side, side)
        for p in [lens, *scene.select('KP2A_gear_leg_paint')]:
            relative = p.world - origin
            # Includes the housing, dark face and rear tab, in one of the
            # static batches. The live lens is a separate collapsed child.
            part = np.linalg.norm(relative, axis=1)<.035
            if not part.any():
                continue
            if not np.all(part[p.faces].all(axis=1)==part[p.faces].any(axis=1)):
                raise ValueError("Taxi lamp touches a shared triangle")
            xyz = p.cols['POSITION']
            pivot = np.linalg.solve(p.frame[:3,:3], origin-p.frame[:3,3])
            xyz[part] = (xyz[part]-pivot) @ turn.T+pivot
            p.cols['NORMAL'][part] = p.cols['NORMAL'][part] @ turn.T
    rim = _circle(36) @ np.stack([side,vertical])
    for along, radius, size, color, gloss in (
            (.0074, .0169, .00135, "bdc9d1", .84), (.0055, .0174, .00075, "202934", .35),
            (.0028, .0176, .00116, "596475", .58), (-.001, .0176, .00091, "5e6b7c", .66)):
        kit.tube(origin+along*forward+radius*rim, size, color, gloss, loop=True, n=6)
    # Segmented reflector visible under the unlit cover. The illuminated
    # face rises beyond all six sections at the original uncollapsed scale.
    for radial in rim[::6]:
        at = origin+forward*.00776+radial*.0097
        kit.tube(at+.004*rim[::2], .00047, "96a4b3", .82, loop=True, n=5)
        kit.head(at, forward, .0026, color="555e6b", socket=False)


def _cheek_normals(p, vertices, pivots):
    """Match the curved fork plate, including the transition to the flat bearing boss."""
    from kp2a_tilt_joint import LUG_EDGE, lug_inner_w, lug_outline

    # Only a cheek has a fan centred on the lug outline. Its round edge
    # keeps the welded normals, the broad faces follow the machined surface.
    points = p.world[vertices]
    centre = lug_outline().mean(axis=0)
    for pivot in pivots:
        u, v, w = (points - pivot).T
        if np.min(np.hypot(u-centre[0], v-centre[1])) > 1.e-6 or np.min(abs(w)) > .15:
            continue
        offset = abs(w) - lug_inner_w(u, v) - LUG_EDGE
        face = abs(abs(offset) - LUG_EDGE) < 1.e-6
        u, v = u[face], v[face]
        h = 1.e-5
        du = (lug_inner_w(u-h, v) - lug_inner_w(u+h, v)) / (2*h)
        dv = (lug_inner_w(u, v-h) - lug_inner_w(u, v+h)) / (2*h)
        normal = np.column_stack((du, dv, np.sign(w[face]))) * np.sign(offset[face, None])
        p.cols['NORMAL'][np.flatnonzero(vertices)[face]] = unit(normal @ p.frame[:3, :3])
        break


def fit_wiper(scene):
    """Single sill-mounted KP-2A wiper. Bake four depths on the outer laminate per vertex."""
    panes = scene.select('MI_Glass_Windshield_Tinted')
    glass = Projection(np.concatenate([p.world[p.faces[p.cols['TEXCOORD_1'][p.faces[:, 0], 0] == -21]]
                                       for p in panes]), 0)
    kit = Trim(surface=28)
    # Sweep up from the sill. The design eye looks through the wide end of
    # the sector, and the parked blade follows the outer edge of the view.
    pivot = np.array([0., .650, .001273])
    park = np.radians(34.)
    cosine, sine = np.cos(park), np.sin(park)
    for start, end, radius, colour in [(2.373, 2.455, .024, '19232c'), (2.445, 2.487, .014, '56616a'),
                                      (2.480, 2.496, .017, '232d34'), (2.495, 2.500, .007, '82909a')]:
        kit.tube([pivot+[x, 0, 0] for x in (start, end)], radius, colour, .34, n=20)
    # Rounded beam profiles in radial, tangential and standoff coordinates.
    def rail(r, width, base, height, colour):
        r = np.asarray(r)[:, None]
        contour = np.array([[-1, .18], [-.76, 0], [.76, 0], [1, .18],
                            [1, .82], [.76, 1], [-.76, 1], [-1, .82]])
        z = np.asarray(width).reshape(-1, 1)*contour[:, 0]
        d = np.asarray(base).reshape(-1, 1) + np.asarray(height).reshape(-1, 1)*contour[:, 1]
        y, z = r*cosine - z*sine, r*sine + z*cosine
        offset = np.stack(np.broadcast_arrays(d, y, z), axis=-1)
        # Park at the end of the stroke. Depth samples are filled after
        # attaching it to the existing opaque draw, in aircraft coordinates.
        points = offset + pivot
        points[:, :, 0] += glass.sample(points[:, :, 1:].reshape(-1, 2))[0][:, 0].reshape(y.shape)
        across = np.roll(points, -1, axis=1) - np.roll(points, 1, axis=1)
        tangent = np.gradient(points, axis=0)
        kit.patch(points, unit(np.cross(across, tangent)), _strip(len(r), len(contour)), colour, 2.)
        kit.cap(points[0], -tangent[0].mean(axis=0), colour, 2.)
        kit.cap(points[-1], tangent[-1].mean(axis=0), colour, 2.)

    radii = np.linspace(.212, .790, 53)
    rail(radii, .0021, -.0055, .0147, '10161b')  # rubber lip extends into the pane
    rail(radii, .0068, .007, .008, '242c33')
    rail(radii[1:-1], .0044, .014, .003, '515c64')
    rail([.455, .462, .516, .523], [.006, .011, .011, .006], .013, .019, '1b252c')
    arm = np.linspace(.010, .498, 41)
    rail(arm, np.linspace(.004, .008, len(arm)), np.linspace(.039, .020, len(arm)), .011, '313d46')
    part = scene.one('KP2A_cabin_precision_trim')
    kit.fit(part)
    tag = part.cols['TEXCOORD_1']
    moving = (tag[:, 0] == -28) & (tag[:, 1] == 2.)
    pos = part.world[moving]
    y, z = (pos - pivot)[:, 1:].T
    radius = np.hypot(y, z)
    base = glass.sample(pos[:, 1:])[0][:, 0]
    depths = []
    for t in (0., 1/3, 2/3):
        vertical = radius + (y-radius)*t
        lateral = np.sqrt(np.maximum(0., radius**2-vertical**2))
        yz = np.column_stack((vertical, lateral)) + pivot[1:]
        depths.append(pos[:, 0] + glass.sample(yz)[0][:, 0] - base)
    # The fourth sample is the parked POSITION.x. No extra primitive or texture.
    tag[moving, 1] = depths[0]
    part.cols['TEXCOORD_0'][moving] = np.column_stack(depths[1:])


def _finish_fork(p, pivots):
    """Weld the collapsed centre fans of the fixed fork cheeks and their curved pads."""
    # A normal-angle sweep repeats points along a flat edge. Work only on
    # the closed pieces with collapsed faces, leaving bolts and rods alone.
    xyz, index = np.unique(p.cols['POSITION'].astype(float), axis=0, return_inverse=True)
    index = index.ravel()
    faces = index[p.faces]
    a, b, c = xyz[faces].swapaxes(0, 1)
    cross = np.cross(b-a, c-a)
    flat = (cross == 0).all(axis=1)
    pending = flat.copy()
    while pending.any():
        connected = np.zeros(len(xyz), bool)
        connected[faces[pending.argmax()]] = True
        while True:
            touched = connected[faces].any(axis=1)
            count = connected.sum()
            connected[faces[touched]] = True
            if connected.sum() == count:
                break
        pending[touched] = False
        # A reflected cheek has the opposite winding. Orient each shell by
        # its signed volume before averaging normals across the original fan.
        live = touched & ~flat
        if (cross[live]*a[live]).sum() < 0:
            p.faces[live] = p.faces[live, ::-1]
            cross[live] *= -1
        normals = np.zeros_like(xyz)
        np.add.at(normals, faces[live], cross[live, None, :])
        vertices = connected[index]
        p.cols['NORMAL'][vertices] = unit(normals[index[vertices]])
        _cheek_normals(p, vertices, pivots)
    p.faces = p.faces[~flat]


def _rear_saddle(kit, roof, centre, skid):
    """Fair the fixed boom into the underside of a rear spinner without turning the foot."""
    ring = _circle(56)
    def section(length, width, down):
        return centre + np.column_stack((length*ring[:, 0], np.full(len(ring), -down), width*ring[:, 1]))

    # The tube falls away on both sides of the flat rotor base. Trace the
    # actual skin at the foot, not the nominal radius of the original boom.
    foot = section(.183, .117, 0)
    contact, _ = roof.sample(foot[:, [2, 0]])
    foot[:, 1] = np.minimum(contact[:, 1]-.0018, centre[1]-.016)
    shoulder = section(.164, .164, .008)
    rows = [section(.157, .157, .0003), section(.164, .164, .002),
            section(.165, .165, .0055), shoulder]
    # A rolled lip sits under the rotating spinner. The lower skirt returns
    # into the boom with a shallow radius rather than ending at a sharp ledge.
    for f in (.13, .34, .56, .76, .91):
        row = section(.164 + .019*f, .164 - .047*f, 0)
        row[:, 1] = shoulder[:, 1] + (foot[:, 1]-shoulder[:, 1]) * (f*f*(3 - 2*f))
        rows.append(row)
    rows = np.array([*rows, foot])
    around = np.roll(rows, -1, axis=1) - np.roll(rows, 1, axis=1)
    normals = unit(np.cross(around, np.gradient(rows, axis=0)))
    for i, j, tone, gloss in [(0, 1, '242e36', .33), (1, 2, '949fa9', .62),
                              (2, 3, '46535e', .40), (3, 9, 'd3d9de' if skid else '98a5b0', .44)]:
        kit.patch(rows[i:j+1], normals[i:j+1], _strip(j-i+1, len(ring)), tone, gloss)
    kit.cap(rows[0], [0, 1, 0], '242e36', .33)
    kit.cap(foot, [0, -1, 0], '39454c', .17)
    # Seat both fasteners on each visible side of the skirt, below the bearing.
    for side in (len(ring)//4, 3*len(ring)//4):
        for j in (side-2, side+2):
            n = normals[6, j]
            kit.head(rows[6, j] - .00025*n, n, .0037, color='778692')


def fit_airframe(scene, kit, skid):
    """Project access panels, skin joints and flush fittings onto the manufactured shell."""
    static = [p for p in scene.surfaces if p.name.startswith('AeroDTStaticBatch_') and
              p.finish in ('MI_CarPaint_White','MI_CarPaint_Blue','KP2A_SKID_lower_slate',
                           'KP2A_SKID_cheat_line_teal')]
    triangles = np.concatenate([p.world[p.faces] for p in static])
    pivots = [p.frame[:3, 3] for p in scene.surfaces if p.name.endswith("_tilt_cowl")]
    for part in scene.select("KP2A_brushed_steel"):
        if part.name.startswith("AeroDTStaticBatch_"):
            _finish_fork(part, pivots)
    if skid:
        _skid_lamp(kit)
    else:
        _taxi_lamp(scene, kit)
    roof = Projection(triangles,1)
    for rotor in scene.surfaces:
        if '_PublicParts_PropellerB_' in rotor.name:
            _rear_saddle(kit, roof, rotor.frame[:3, 3], skid)
    for sign in (1,-1):
        skin = Projection(triangles,2,sign)
        # Wing skins meet at the root, inspection port and outboard leading edge.
        for z,front,rear in [(.626,1.254,.41),(1.362,1.19,.41),
                             (2.115,.764,.436),(2.87,.625,.418)]:
            roof.seam(kit,_strip_points([z*sign,front],[z*sign,rear],22),.0028,"717d85")
            roof.rivets(kit,_strip_points([(z+.015)*sign,front-.028],[(z+.015)*sign,rear+.028],6),
                        .0028,color="89929b")
        _access(kit,roof,[.996*sign,.917],[.115,.070],.018,.003,.0033)
        _access(kit,roof,[2.377*sign,.568],[.112,.060],.013,.0027,.0031)
        # Do not cross the moving ailerons. Follow the sweep of each wing instead.
        roof.seam(kit,_strip_points([1.936*sign,.857],[3.225*sign,.498],55),.0034)
        roof.seam(kit,_strip_points([.601*sign,1.29],[1.36*sign,1.126],29),.0032)
        # Fixed rear boom. A real recess at each end and two saddles on the fairing.
        z = .0013+sign*1.6253
        _access(kit,roof,[z,-.444],[.054,.115],.017,.003,.0032)
        for x in (-.933,-.133,1.481,1.814):
            roof.seam(kit,_strip_points([z-.09,x],[z+.09,x],19),.0032)
            roof.rivets(kit,_strip_points([z-.061,x+.012],[z+.061,x+.012],3),.0032)
        # Keep the hinged door's jamb as the only panel boundary below the side glass.
        _access(kit,skin,[1.199,.900],[.142,.054],.017,.003,.0032)
        skin.seam(kit,_strip_points([1.706,.600],[1.706,1.001],26),.0027)
        if not skid:
            skin.seam(kit,_strip_points([-.27,.717],[2.176,.717],91),.0028)
            for a,b in [(-.27,.09),(.745,2.088)]:
                skin.rivets(kit,_strip_points([a,.705],[b,.705],int((b-a)/.06)+1),.00235)
            _access(kit,skin,[1.291,.64],[.178,.026],.011,.0027,.0027)
        # Flush vent, tangent to the outer fuselage.
        hit,n = skin.sample([[1.497,.904]],.0008)
        y = unit(np.cross(n[0],[sign,0,0]))
        _bracket(kit,hit[0],unit(np.cross(y,n[0])),y,.109,.066)
        for x in (.94,1.685):
            skin.rivets(kit,_strip_points([x,.858],[x,.983],4),.00275,color="8e969b")
        # The strip follows the headliner behind the upper rim and terminates at the wing root.
        skin.seam(kit,_strip_points([.181,1.497],[1.977,1.497],49),.0025)
        skin.rivets(kit,_strip_points([.188,1.486],[1.875,1.486],22),.00225,color="858d97")
        for b in (1.568,1.683):
            _access(kit,roof,[b*sign,1.589],[.029,.067],.009,.0025,.00215)
    # Shallow access contour just ahead of the wing.
    _access(kit,roof,[0.,1.694],[.166,.095],.029,.0032,.0037)
    roof.rivets(kit,_strip_points([-.129,1.769],[.129,1.769],5),.0027)


def orient_mould(piece):
    """Turn over isolated caps for which all three edges oppose the shell."""
    cols = piece.cols
    _,index = np.unique(cols["POSITION"],axis=0,return_inverse=True)
    f = piece.faces.astype(np.int64)
    ids = index.reshape(-1)[f]
    e = np.c_[ids.ravel(),np.roll(ids,-1,axis=1).ravel()]
    _,lookup,number = np.unique(e,axis=0,return_inverse=True,return_counts=True)
    bad = (number[lookup.reshape(ids.shape)]==2).all(axis=1)
    if not bad.any():
        return
    # Don't change the shading of any neighbour sharing those vertices.
    fixed = f[bad,::-1].reshape(-1)
    start = len(cols['POSITION'])
    f[bad] = start+np.arange(len(fixed)).reshape(-1,3)
    piece.faces = f
    a,b,c = cols['POSITION'][fixed].astype(float).reshape(-1,3,3).transpose(1,0,2)
    normal = np.repeat(unit(np.cross(b-a,c-a)),3,axis=0)
    for name,data in cols.items():
        extra = normal.astype(data.dtype) if name=='NORMAL' else data[fixed]
        cols[name] = np.vstack([data,extra])


def round_shell(piece):
    """One Hermite midpoint per joined edge in the metre-scale moulding.

    Keep all authored vertices. At an opening or a sharp joint adjacent
    normal pairs differ, so the midpoint there stays exactly on the chord.
    The altitude bound also prevents skinny patches from folding over.
    """
    extras = piece.primitive.setdefault('extras',{})
    if extras.get('kp2Mould')==1:
        return False
    cols = piece.cols
    if set(cols)-{'POSITION','NORMAL','TEXCOORD_0','TEXCOORD_1'}:
        raise ValueError("Expected plain porcelain")
    if not np.allclose(piece.frame[:3,:3].T @ piece.frame[:3,:3],np.eye(3)):
        raise ValueError("Expected a rigid metre-scale shell")
    orient_mould(piece)
    f = piece.faces.astype(np.int64)
    xyz = cols["POSITION"].astype(float)
    n = unit(cols["NORMAL"].astype(float))
    # Disconnected source vertices may share exactly the same surface.
    _,key = np.unique(np.c_[xyz,n],axis=0,return_inverse=True)
    a, b, c = f.ravel(), np.roll(f,-1,axis=1).ravel(), np.roll(f,-2,axis=1).ravel()
    pair = np.sort(key.reshape(-1)[np.c_[a,b]],axis=1)
    edges,lookup,count = np.unique(pair,axis=0,return_counts=True,return_inverse=True)
    lookup = lookup.reshape(-1)
    delta = xyz[b]-xyz[a]
    normal_a, normal_b = n[a],n[b]
    span = np.maximum(1.e-12,np.linalg.norm(delta,axis=1))
    height = np.linalg.norm(np.cross(delta,xyz[c]-xyz[a]),axis=1)/span
    limit = np.full(len(edges),.0025)
    np.minimum.at(limit,lookup,.18*height)
    same = (normal_a*normal_b).sum(axis=1)
    # Cubic at t=1/2, tangents lie on their respective end planes.
    s = (delta*normal_a).sum(axis=1,keepdims=True)
    t = (delta*normal_b).sum(axis=1,keepdims=True)
    shift = (normal_b*t-normal_a*s)/8.
    smooth = (count[lookup]==2)&(same>.77)&(np.maximum(abs(s[:,0]),abs(t[:,0]))<span*.46)
    shift *= (smooth*np.minimum(1.,limit[lookup]/np.maximum(1.e-12,np.linalg.norm(shift,axis=1))))[:,None]
    mids = (xyz[a]+xyz[b])*.5+shift
    mids[:,0] = np.clip(mids[:,0],xyz[:,0].min(),xyz[:,0].max())
    ns = normal_a+normal_b
    bad = np.linalg.norm(ns,axis=1)<1.e-7
    ns[bad] = normal_a[bad]
    for name, values in cols.items():
        midpoint = mids if name=='POSITION' else unit(ns) if name=='NORMAL' else (values[a]+values[b])*.5
        cols[name] = np.vstack([values,midpoint.astype(values.dtype)])
    m = np.arange(len(a)).reshape(f.shape)+len(xyz)
    outer = np.stack([f,m,np.roll(m,1,axis=1)],axis=2)
    piece.faces = np.concatenate([outer,m[:,None]],axis=1).reshape(-1,3)
    # A handful of bevel corners inherited inward shading normals from
    # the insert. Split just those corners, keeping both seams watertight.
    x,y,z = cols['POSITION'][piece.faces].astype(float).transpose(1,0,2)
    face = unit(np.cross(y-x,z-x))
    inward = np.einsum('ik,ijk->ij',face,cols['NORMAL'][piece.faces])<0.
    if inward.any():
        old = piece.faces[inward]
        piece.faces[inward] = len(cols['POSITION'])+np.arange(len(old))
        for key,data in cols.items():
            extra = face[np.where(inward)[0]].astype(data.dtype) if key=='NORMAL' else data[old]
            cols[key] = np.vstack([data,extra])
    extras['kp2Mould'] = 1
    return True


def close_mould(hull):
    """Close the *body* below the already solid white window insert.

    Pick the mould's one remaining rim by incidence. Use the exact edge
    endpoints for the return, with separate interior normals. A bead alone
    cannot close an obliquely viewed gap between two different tessellations.
    """
    cols = hull.cols
    xyz, index = np.unique(cols['POSITION'],axis=0,return_inverse=True)
    t = index.reshape(-1)[hull.faces]
    edges = np.c_[t.ravel(),np.roll(t,-1,axis=1).ravel()]
    _, starts, count = np.unique(np.sort(edges,axis=1),axis=0,return_index=True,return_counts=True)
    if np.all(count==2):
        return False
    rim = edges[starts[count==1]]
    if len(rim)!=80 or set(rim[:,0])!=set(rim[:,1]) or count.max()!=2:
        raise ValueError("Unexpected opening in the KP-2C shell")
    # Internal return below the shoulder of the removable moulding.
    a,b = xyz[rim[:,1]],xyz[rim[:,0]]
    centre = np.broadcast_to([0.,.185,.215],a.shape)
    backing = np.stack([a,b,centre],axis=1).reshape(-1,3)
    n = np.repeat(unit(np.cross(b-a,centre-a)),3,axis=0)
    size = len(cols['POSITION'])
    for key,data in cols.items():
        if key=='POSITION':
            add = backing
        elif key=='NORMAL':
            add = n
        elif key in ('TEXCOORD_0','TEXCOORD_1') and np.all(data==data[0]):
            add = np.broadcast_to(data[0],(len(n),2))
        else:
            raise ValueError(f"Unexpected variable mould attribute {key}")
        cols[key] = np.vstack([data,add.astype(data.dtype)])
    hull.faces = np.vstack([hull.faces,size+np.arange(len(n)).reshape(-1,3)])
    return True


def sky_access(points,normals,triangles):
    """Approximate hemispherical visibility with one oriented disc per facet.

    Fixed geometry only. Built once in small blocks, no per-frame depth
    cameras. A disc behind the point or facing away contributes no shade.
    """
    a,b,c = np.asarray(triangles,float).transpose(1,0,2)
    cross = np.cross(b-a,c-a)
    area = .5*np.linalg.norm(cross,axis=1)
    keep = area>1.e-6
    pos = (a+b+c)[keep]/3.
    n = unit(cross[keep])
    radius2 = area[keep]/np.pi
    result = np.ones(len(points))
    for start in range(0,len(points),96):
        sl = slice(start,start+96)
        delta = pos[None]-points[sl,None]
        d2 = np.einsum('ijk,ijk->ij',delta,delta)+4.e-6
        recv = np.maximum(0.,np.einsum('ijk,ik->ij',delta,normals[sl]))
        emit = np.maximum(0.,-np.einsum('ijk,jk->ij',delta,n))
        solid = radius2/(radius2+d2)
        obscured = np.sum((recv*emit/d2)*solid/(1.+d2/.09),axis=1)
        result[sl] = .25+.75/(1.+1.85*obscured)
    return result


def _indirect(scene,hull,wing):
    # No contribution from blades or moving parts that could get stuck in
    # the paint after tilt. Preserve their phase and coverage attributes.
    fixed = [scene.one(name,'Airframe') for name in ('Carbon boom','Black anodised')]
    for panel in [hull, *scene.select('Porcelain'), scene.one('Access panel','Airframe')]:
        shade = [wing if panel is hull else hull,*fixed]
        occluders = np.concatenate([part.world[part.faces] for part in shade])
        normals = unit(panel.cols['NORMAL']@np.linalg.inv(panel.frame[:3,:3]))
        samples,back = np.unique(np.c_[panel.world,normals],axis=0,return_inverse=True)
        access = sky_access(samples[:,:3],samples[:,3:],occluders)[back.reshape(-1)]
        # Repacked constant attributes can share storage across control
        # surfaces. Never write per-vertex shade into that shared buffer.
        panel.cols.setdefault("TEXCOORD_0",np.zeros((len(access),2),np.float32))
        panel.cols["TEXCOORD_1"] = np.column_stack([np.full(len(access),-25.),
                                                   np.round(access,4)-3.]).astype(np.float32)
        panel.material['pbrMetallicRoughness']['roughnessFactor'] = .34


def _motor_seat(kit, bell, front):
    """Blend the rectangular tilt plate or rear controller box into the fixed end cap."""
    origin, axis = _end_face(bell, front)
    x = unit(bell.frame[:3, 0])
    y = np.cross(axis, x)
    circle = _circle(36)
    radial = circle @ np.stack([x, y])
    # Inscribed, rounded rectangle under the plate. The upper lip overlaps
    # the cap but remains behind the winding and the spinning motor bell.
    extent = [.0192, .0205 if front else .030]
    foot = (circle / (circle**4).sum(axis=1, keepdims=True)**.25 * extent) @ np.stack([x, y])
    depth = .0058 if front else .010
    rim = .0020 if front else .0049
    rows = np.array([foot - depth*axis,
                     .72*foot + .28*.0338*radial - (.62*depth + .38*rim)*axis,
                     .0338*radial - rim*axis,
                     .0346*radial - (rim-.0007)*axis,
                     .0346*radial - .0001*axis,
                     .0336*radial + .0011*axis,
                     .0310*radial + .0011*axis]) + origin
    along = np.roll(rows, -1, axis=1) - np.roll(rows, 1, axis=1)
    normals = unit(np.cross(along, np.gradient(rows, axis=0)))
    for i, j, tone in [(0, 3, '54606c'), (3, 4, '303943'), (4, 5, '929da7'), (5, 6, '49515a')]:
        kit.patch(rows[i:j+1], normals[i:j+1], _strip(j-i+1, len(circle)), tone, .58)
    kit.cap(rows[0], -axis, '343c45', .30)


def _end_face(bell, front):
    axis = unit(bell.frame[:3, 2 if front else 1])
    return bell.frame[:3, 3] - (.0114 if front else 0.) * axis, axis


def _bell(bell,front):
    """Six vent windows sit between the existing cap spokes. Same swept volume."""
    kit = Trim(surface=28)
    origin, axis = _end_face(bell, front)
    x = unit(np.cross(axis,bell.frame[:3,0]))
    y = np.cross(axis,x)
    n = 36
    rays = _circle(n) @ np.stack([x,y])
    def at(r,z,radial=rays):
        return origin+z*axis+r*radial
    def collar(profile,tone,gloss,normal=rays):
        kit.patch([at(r,z) for r,z in profile],normal,_strip(len(profile),n),tone,gloss)
    # Turned lower edge, band, satin bell and shoulder. Clearance to the
    # fixed cap and winding is identical to the photographed rig model.
    collar([(.0346,.005),(.0362,.0064)],"727e82",.72,unit(rays-.7*axis))
    collar([(.0362,.0064),(.0362,.0084)],"272d34",.54)
    collar([(.0362,.0084),(.0362,.0400)],"c8cdd3",.85)
    collar([(.0362,.0400),(.0336,.044)],"b0bac2",.74,unit(rays+.67*axis))
    kit.cap(at(.0346,.005),-axis,"282c34",.42)
    collar([(.0336,.044),(.0296,.044)],"a5b2bd",.57,axis)
    kit.cap(at(.0132,.044),axis,"697781",.66)
    for i in range(0,n,6):
        # Match the radial pattern of the six cap spokes. Two samples of
        # the rim span a spoke and four span the recessed ventilation slot.
        spoke = rays[(i+np.arange(-1,2))%n]
        vent = rays[(i+np.arange(1,6))%n]
        loc = lambda r,z:at(r,z,vent)
        kit.patch([at(.0132,.044,spoke),at(.0296,.044,spoke)],axis,_strip(2,3,False),"626c76",.61)
        slot = _strip(2,len(vent),False)
        kit.patch([loc(.0132,.0415),loc(.0296,.0415)],axis,slot,"11151b",.13)
        kit.patch([loc(.0189,.0418),loc(.0242,.0418)],axis,slot,"aa673c",.55)
        for radius,normal in [(.0132,vent),(.0296,-vent)]:
            kit.patch([loc(radius,.0415),loc(radius,.044)],normal,slot,"3c4248",.34)
        for d,side in [(vent[0],1.),(vent[-1],-1.)]:
            kit.patch([[at(r,z,d) for r in (.0132,.0296)] for z in (.0415,.044)],
                      side*np.cross(axis,d),_strip(2,2,False),"353b43",.42)
    kit.fit(bell,replace=True)
    bell.material["pbrMetallicRoughness"] = dict(metallicFactor=.53,roughnessFactor=.37)


def finish_motors(scene):
    for p in scene.surfaces:
        if 'TEXCOORD_1' in p.cols:
            continue
        if p.finish in ('Port light','Navigation light'):
            p.tag(39)
        elif p.finish in ('Gear leg','Servo case','Black anodised','Motor winding','Prop hub'):
            p.tag(31)
    for bell in scene.select("Motor bell"):
        front = bell.name.startswith("DRONE_ROTOR_F")
        _bell(bell,front)
        blades = scene.one("Propeller",bell.name)
        tip = scene.one("Blade tip",bell.name)
        # A continuous grain follows each piece of laminated wood, including
        # its rounded end. The shaft phase remains in its own attribute.
        axis = 2 if front else 1
        xy = [j for j in range(3) if j!=axis]
        # Give each projected point one vote. Texture and normal seams
        # may split a point or rejoin it on the next indexed GLB export.
        pts = np.unique(tip.cols['POSITION'][:,xy].astype(float),axis=0)
        u = np.linalg.eigh(pts.T@pts)[1][:,-1]
        if u[np.argmax(np.abs(u))]<0:
            u = -u
        v = np.array([-u[1],u[0]])
        for piece in (blades,tip):
            p = piece.cols["POSITION"]
            grain = p[:,xy]@v+.48*p[:,axis]
            piece.cols["TEXCOORD_0"] = np.c_[p[:,xy]@u,grain].astype(np.float32)


def retainers(kit,boom,sign):
    # The cap is well short of the tilted motor shaft. Mount both retainers
    # to the actual lower skin of the fixed boom, clear of the moving fork.
    points = boom.world
    beam = points[points[:,0]*sign>0]
    low,high = beam.min(axis=0),beam.max(axis=0)
    x = .5*(low[0]+high[0])
    for z in (low[2]+.058,high[2]-.033):
        kit.plate([x,low[1]-.0009,z],[1,0,0],[0,0,1],.027,.025,.003,.004,"3a4248",.21)


def fit_miniature(scene,kit):
    """Mechanical detailing of the 2.4 metre KP-2C. No full-size cabin or glazing on the prototype."""
    hull = scene.one("Opaque white fuselage")
    wing = scene.one("Porcelain","Airframe")
    round_shell(hull)
    close_mould(hull)
    round_shell(wing)
    _indirect(scene,hull,wing)
    finish_motors(scene)
    # Front plates tilt with the hinge. The two rear seats stay on the boom.
    for code in ('FL', 'FR', 'RL', 'RR'):
        bell = scene.one('Motor bell', 'DRONE_ROTOR_' + code)
        if code.startswith('F'):
            plate = scene.one('Fastener', 'DRONE_TILT_' + code)
            if 'TEXCOORD_1' not in plate.cols:
                plate.tag(29, .78)
            seat = Trim(surface=28)
            _motor_seat(seat, bell, True)
            seat.fit(plate)
        else:
            _motor_seat(kit, bell, False)
    top = Projection(np.concatenate([p.world[p.faces] for p in (hull,wing)]),1)
    for sign in (-1,1):
        skin = Projection(hull.world[hull.faces],0,sign)
        _access(kit,skin,[.184,.356],[.050,.088],.012,.00128,.00198)
        _access(kit,skin,[.184,-.222],[.035,.062],.009,.00115,.00162)
        for z in (-.077,.164):
            skin.seam(kit,_strip_points([.046,z],[.316,z],28),.001,"949ca2")
            skin.rivets(kit,_strip_points([.056,z+.006],[.299,z+.006],8),.00118)
        q,n = skin.sample([[.187,.026]],.00082)
        y = unit(np.cross(n[0],[0,0,-sign]))
        _bracket(kit,q[0],unit(np.cross(y,n[0])),y,.067,.044)
        _access(kit,top,[.154,sign*.332],[.036,.054],.009,.0012,.00163)
        # Tiny bridge straps and two-part cable keepers on the carbon tubes.
        x = sign*.53058
        for z in (-.488,-.326,.314,.419):
            centre = np.array([x,.341,z])
            for offset in (-.0168,.0168):
                kit.plate(centre+[offset,0,0],[0,0,1],[0,1,0],.009,.030,.0027,.0017,"4e565d",.32)
            for offset in (-.0168,.0168):
                kit.plate(centre+[0,offset,0],[1,0,0],[0,0,1],.035,.009,.0027,.002,"52595e",.29)
            for offset in (-.011,.011):
                kit.head(centre+[offset,.0182,0],[0,1,0],.0022,color="b7bfc2")
        # A service loop follows the boom into the motor mount.
        kit.tube([[x-.014*sign,.355,.382],[x-.023*sign,.361,.40],[x-.022*sign,.361,.439],
                  [x-.017*sign,.359,.467],[x-.013*sign,.354,.488]],.0021,"2c3033",.15,n=8)
        retainers(kit,scene.one("Carbon boom","Airframe"),sign)
    _access(kit,top,[.574,0.],[.025,.039],.009,.0011,.00152)
