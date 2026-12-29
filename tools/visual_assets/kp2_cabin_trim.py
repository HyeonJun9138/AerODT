"""Cabin work in the authored KP-2A coordinate system shared by both gear variants."""
from __future__ import annotations

import numpy as np

from kp2_finish_mesh import unit
from build_kp2a_cockpit import (CLOCK_A, CLOCK_B, F0 as PANEL_ORIGIN, OVERHEAD_BOTTOM,
                                 OVERHEAD_ROOF, OVERHEAD_SHIFT, PANEL_RAISE)


# Keep the physical mounts of the original panel, including its 12 degree tilt. The panel stands where the
# cockpit module puts it (raised 0.16 for the full-size pilot since 2026-12-14).
_TILT = np.deg2rad(12)
F0 = np.array(PANEL_ORIGIN, float)
RIGHT = np.array([0., 0., 1.])
UP = np.array([np.sin(_TILT), np.cos(_TILT), 0.])
OUT = np.cross(RIGHT, UP)
CENTRE = .001273
PILOT_SEAT = np.array([1.7, .55, 0.])       # Cabin_pilot, on the cockpit floor
# The overhead panel's trim is written in the panel's own frame (as laid out) and drawn OVERHEAD_SHIFT away.
_OH = OVERHEAD_SHIFT


def _onto_pilot(kit, first):
    """The harness, headset and microphone below were fitted to the pilot as he was drawn at the 13.2 m display;
    move them onto the full-size pilot (kp2a_cabin_people.from_layout). The inceptors stay on the consoles."""
    from kp2a_cabin_people import from_layout
    for k in range(first, len(kit.vertices)):
        kit.vertices[k] = from_layout(kit.vertices[k], PILOT_SEAT, kit.normal[k])


def _metric_grip(kit, first, centre):
    """Parts written in the layout's file units, kept at their metric size: GROWTH times as large about `centre`."""
    from kp2a_scale import GROWTH
    for k in range(first, len(kit.vertices)):
        kit.vertices[k] = centre + GROWTH * (np.asarray(kit.vertices[k], float) - centre)


def grip_centres(controls):
    """Neutral hands as drawn at nav height .144 by CockpitStick and CockpitThrottle."""
    return dict(stick=np.asarray(controls['stick']['anchor']) + [.004,.046,0.],
                throttle=np.asarray(controls['throttle']['anchor']) + [0.,.045,0.])


def face(a, b, d):
    return F0 + UP*a + RIGHT*b + OUT*d


def _correct_normals(p, tri, normals, surface):
    # A few corners picked up the normal of the opposite side of the glass.
    # Reconstruct only the bad corners. Never blend the two skins or their
    # connecting rim. The door and the frame stay in separate node spaces.
    n = p.cols['NORMAL'].astype(float)
    world = unit(n @ np.linalg.inv(p.frame[:3, :3]))
    expected = np.repeat(normals, 3, axis=0)
    bad = np.sum(expected * world, axis=1) < .65
    if np.any(bad):
        key = np.column_stack((np.round(tri.reshape(-1, 3), 6), np.repeat(surface, 3)))
        _, ids = np.unique(key, axis=0, return_inverse=True)
        sums = np.zeros((int(ids.max())+1, 3))
        np.add.at(sums, ids.ravel(), expected)
        smoothed = unit(sums[ids.ravel()])
        use = np.sum(smoothed*expected, axis=1) > .7
        fixed = np.where(use[:, None], smoothed, expected)
        p.cols['NORMAL'][bad] = unit(fixed[bad]@p.frame[:3, :3])


def face_windscreen_lips(scene):
    """Restore the winding of the folded header and sill of already batched sources.

    The lining has hard edges at the folds. Only its short radial returns
    close the gap to the glass. Their normals are tangent to the cylinder
    used by kp2a_cabin_liner, unlike the panels facing into the cabin.
    """
    from kp2a_cabin_liner import AXIS_Y
    count = 0
    for piece in scene.select('KP2A_cabin_liner')+scene.select('KP2A_cabin_lower'):
        if not np.allclose(piece.frame,np.eye(4)) or piece.world[:,0].max()<2.37:
            continue
        tri = piece.world[piece.faces]
        centre = tri.mean(axis=1)
        radial = unit(centre*[0.,1.,1.]-[0.,AXIS_Y,0.])
        normal = unit(np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0]))
        lip = ((centre[:,0]>1.65) & (centre[:,1]>.63)
               & (np.abs((normal*radial).sum(axis=1))<.066))
        forward = np.c_[2.57-centre[:,0],1.145-centre[:,1],np.zeros(len(centre))]
        flip = lip & ((normal*forward).sum(axis=1)<0.)
        if not np.any(flip):
            continue
        count += int(flip.sum())
        piece.faces[flip] = piece.faces[flip,::-1]
        normal[flip] *= -1
        # Recalculate only the folded side of the hard seam. Rebuild UV
        # tangents in the same pass as the rest of the flight model.
        piece.cols.pop('TANGENT',None)
        corners = piece.faces.ravel()
        piece.cols = {name:v[corners] for name,v in piece.cols.items()}
        piece.faces = np.arange(len(corners)).reshape(-1,3)
        indices = piece.faces[lip].ravel()
        positions = piece.cols['POSITION'][indices]
        _,ids = np.unique(positions,axis=0,return_inverse=True)
        ids = ids.ravel()
        raw = np.repeat(normal[lip],3,axis=0)
        avg = np.zeros((int(ids.max())+1,3))
        np.add.at(avg, ids, raw)
        smooth = unit(avg[ids])
        sharp = (smooth*raw).sum(axis=1)<.84
        smooth[sharp] = raw[sharp]
        piece.cols['NORMAL'][indices] = smooth
    return count


def fit_windows(scene):
    """Separate the outside, inside and bond of each laminated pane in the same draw."""
    face_windscreen_lips(scene)
    pieces = scene.select("MI_Glass_Windshield_Tinted")
    if len(pieces) != 4:
        raise ValueError("Expected split canopy and two articulated KP-2A door panes")
    discarded = 0
    for p in pieces:
        if 'TEXCOORD_1' in p.cols:
            if not set(p.cols['TEXCOORD_1'][:, 0]) <= {-21., -22., -23.}:
                raise ValueError("Unexpected motion data on glazing")
            del p.cols['TEXCOORD_1']
        a, b, c = p.world[p.faces].swapaxes(0, 1)
        area = np.cross(b-a, c-a)
        keep = np.linalg.norm(area, axis=1)>2.e-9
        discarded += int((~keep).sum())
        normal = unit(area[keep])
        mid = ((a+b+c)/3)[keep]
        axis = np.column_stack((np.minimum(mid[:,0], 1.86), np.full(len(mid), 1.07),
                                np.full(len(mid), CENTRE)))
        orientation = ((mid-axis) * normal).sum(axis=1)
        surface = np.where(orientation>.21, 21, np.where(orientation<-.21, 22, 23))
        # Corners of a skin and rim can share a position but never a shader label.
        index = p.faces[keep].ravel()
        p.cols = {name: col[index] for name, col in p.cols.items()}
        p.faces = np.arange(len(index)).reshape(-1, 3)
        world = p.world
        _correct_normals(p, world[p.faces], normal, surface)
        x, y, z = world.T
        # Develop from the nose outwards. Droplets must stick to the canopy
        # as the viewer looks around, and to each door when it slides away.
        lateral = z-CENTRE
        across = lateral + (2.673-x)*np.clip(lateral/.47,-1.,1.)
        p.tag(np.repeat(surface,3), np.clip((y-1.292)/.174, 0, 1), np.c_[across,y])
        p.material['pbrMetallicRoughness'].update(
            baseColorFactor=[.083,.151,.192,.157], metallicFactor=0., roughnessFactor=.066)
        p.material['doubleSided'] = True
    return discarded


def _bow(points, height=None):
    side = np.asarray(points)
    if height is not None:
        side = np.insert(side, 1, height, axis=1)
    side[:,2] -= CENTRE
    mirrored = side[-2::-1] * [1,1,-1]
    return np.vstack([side, mirrored]) + [0,0,CENTRE]


def fit_seals(kit):
    # Cross-sections sampled from the flight canopy, in file units. The aft
    # ends are forward of the door opening, including its full travel.
    roof = _bow([(1.10,.556), (1.35,.5534), (1.50,.5492), (1.72,.5362),
                 (1.85,.5226), (2.0304,.49), (2.1331,.45), (2.2119,.41),
                 (2.269,.36), (2.3281,.28), (2.3562,.20), (2.3696,.12),
                 (2.3761,.06), (2.3795,CENTRE)], 1.4673)
    sill = _bow([(1.26,1.025,.5814), (1.50,1.023,.5787), (1.72,1.009,.5719),
                 (1.81,.989,.5678), (1.85,.9785,.5639), (2.03,.9072,.5416),
                 (2.117,.8577,.52), (2.199,.8012,.49), (2.2656,.7469,.45),
                 (2.308,.7096,.41), (2.3398,.6814,.36), (2.3678,.6594,.28),
                 (2.382,.6501,.2), (2.3899,.6443,.12), (2.3932,.6428,.06),
                 (2.3946,.642,CENTRE)])
    for rail, sign in [(roof,-1),(sill,1)]:
        along = unit(np.gradient(rail,axis=0))
        radial = unit(np.cross(along,[0,1,0]))
        vertical = sign*np.array([0.,1.,0.])
        kit.tube(rail, .008, "242c33", .08, n=12)
        kit.tube(rail+.006*vertical-.002*radial, .0038, "13181b", .05)
        kit.tube(rail+.0068*radial+.002*vertical, .0019, "636d73", .56, n=7)
        kit.tube(rail-.013*radial-.004*vertical, .013, "373e46", .08, n=12)
        kit.tube(rail-.022*radial+.004*vertical, .0022, "676e74", .21, n=7)
        for j in range(2,len(rail)-2,3):
            kit.head(rail[j]-.0252*radial[j]-.004*vertical, -radial[j],
                     .00235, color="929ba0", socket=False)
    for sign in (1,-1):
        # Moulded inner pillar, a rubber glazing channel and its thin bright lip.
        out = RIGHT*sign
        post = np.array([[1.811,y,CENTRE+sign*(z-CENTRE)]
                         for y,z in [(.976,.569),(.984,.568),(1.09,.568),(1.207,.565),
                                     (1.295,.56),(1.367,.552),(1.434,.54),(1.467,.527)]])
        kit.tube(post, .0087, "1a252b", .1)
        kit.tube(post-.011*out, [.019,.019,.016,.014,.014,.014,.016,.017], "46515a", .13, n=12)
        kit.tube(post+.007*out, .0022, "697780", .52, n=8)
        lip = .011 + np.array([.019,.019,.016,.014,.014,.014,.016,.017])
        bead = post - lip[:,None]*out
        kit.tube(bead, [.001,.002,.002,.002,.002,.002,.002,.001], "84878a", .36, n=8)
        for i in (2,4,6):
            kit.head(bead[i]+[.006,0,0], -out, .0027, color="626a71")
        # The upholstery is asymmetric. Two surveyed inner profiles avoid a
        # trim strip which crosses in and out of the cushion seen at eye level.
        profile = [(1.285,.992,.54,.54),(1.31,.992,.532,.532),(1.425,.991,.531,.53),
                   (1.54,.99,.529,.528),(1.63,.982,.526,.526),(1.72,.975,.521,.525),
                   (1.78,.963,.517,.523),(1.84,.951,.513,.519),(1.925,.916,.502,.506),
                   (2.01,.881,.488,.489),(2.065,.853,.474,.474),(2.12,.824,.458,.455),
                   (2.16,.795,.438,.433),(2.19,.773,.421,.414),(2.202,.77,.422,.416)]
        rail = np.array([[x,y,CENTRE+sign*(r if sign>0 else l)] for x,y,r,l in profile])
        gauge = np.full(len(rail),.0118)
        gauge[[0,-1]] = .004
        kit.tube(rail,gauge,"39414b",.08,n=16)
        line = rail-out*.0101+[0,.0059,0]
        kit.tube(line,.00135,"bfac93",.25,n=9)
        kit.tube(rail-out*.0115-[0,.0036,0],.00105,"20252c",.18,n=8)
        for i in (2,5,8,10):
            kit.head(rail[i]-.0118*out, -out, .0023, color="656b71", socket=False)


def _rim(kit, a, b, width, height, r, d, gauge, color, metal):
    ring = []
    for k, (x,y) in enumerate(((1,1),(-1,1),(-1,-1),(1,-1))):
        for angle in np.linspace(k,k+1,5)*np.pi*.5:
            ring.append(face(a+y*(height/2-r)+r*np.sin(angle),
                             b+x*(width/2-r)+r*np.cos(angle),d))
    kit.tube(ring,gauge,color,metal,n=7,loop=True)


def _mount_plates(kit):
    """A recessed adapter occupies the old wider footprint below each new pivot."""
    along, y = np.array([1.,0.,0.]),np.array([0.,1.,0.])
    for side in (1,-1):
        kit.plate([1.905,.801,side*.327],RIGHT,along,.138,.090,.0025,.007,"303943",.21)
        for x in (1.869,1.941):
            for b in (.264,.389):
                kit.head([x,.8023,b*side],y,.0019,color="939799")
        for b in (.337,.38):
            kit.tube([[1.876,.8022,side*b],[1.934,.8022,side*b]],.00068,"11181f",n=6)
        # Exposed rail on the outboard side of the slot.
        for x in (1.886,1.924):
            kit.tube([[x,.802,side*b] for b in (.34,.371)],.0029,"657078",.51,n=8)


def _webbing(kit, rail, width):
    """Swept belt with a dark selvage and a rounded reflection on the edge."""
    rail = np.array(rail)
    tangent = unit(np.gradient(rail,axis=0))
    across = unit(width - (tangent@width)[:,None]*tangent)
    front = np.cross(across,tangent)
    tex = [(1.,0.),(.98,.63),(.92,.96),(.64,1.),(-.64,1.),(-.92,.96),(-.98,.63),(-1.,0.),(-.98,-.66),(-.9,-1.),(.9,-1.),(.98,-.66)]
    perimeter = np.array([rail+.0125*x*across+.00165*y*front for x,y in tex]).transpose(1,0,2)
    normals = np.array([unit(x**11*across+y*front) for x,y in tex]).transpose(1,0,2)
    n = len(tex)
    a = np.arange(n*(len(rail)-1)).reshape(-1,n)
    b = np.roll(a,-1,axis=1)
    kit.patch(perimeter,normals,np.stack([a,b,b+n,a,b+n,a+n],axis=-1),'293441')
    for sign in (-1,1):
        kit.tube(rail+.0108*sign*across+.0014*front,.00051,"58616b",n=5,caps=False)


def fit_pilot_equipment(kit, controls):
    """Keep the levers and the three rigid parts attached to the pilot's head separate."""
    moving = {}
    y,x = np.array([0.,1.,0.]),np.array([1.,0.,0.])
    grips = grip_centres(controls)
    for key,centre in grips.items():
        pivot = np.array(controls[key]['anchor'])
        kit.plate([pivot[0],.807,pivot[2]],RIGHT,x,.059,.054,.010,.005,'343e46')
        kit.tube([pivot-.003*y,pivot+.003*y],.018,'76848c',n=14)
        begin = kit.count
        kit.tube([pivot,centre],.0048,'87949a',n=10)
        if key=='stick':
            path = [pivot+h*y for h in (0.,.003,.005,.007,.009,.011,.013,.015,.017)]
            kit.tube(path,[.021,.023,.016,.020,.014,.017,.010,.013,.0065],'1a2024',n=14)
            grip = len(kit.vertices)
            shaft = [centre+y*h+x*h*.09 for h in (-.018,-.012,-.004,.011,.016,.020)]
            kit.tube(shaft,[.011,.013,.012,.014,.014,.008],'26333d',n=14)
            kit.tube([centre+y*h for h in (-.018,-.015)],.017,'43515c',n=14)
        else:
            kit.plate(pivot+y*.022,RIGHT,y,.008,.037,.006,.002,'abb5bd')
            grip = len(kit.vertices)
            kit.tube([centre+RIGHT*b for b in (-.019,-.014,.014,.019)],
                     [.008,.011,.011,.008],'202a30',n=14)
            for side in (-1,1):
                kit.tube([centre+RIGHT*side*b for b in (.018,.020)],.005,'8491a0',n=10)
        # The full-size hand closes round a grip of the size it had at the 13.2 m display (4.5 cm across the
        # stick): the grips keep their metric size about their centre (true size, 2026-12-14).
        _metric_grip(kit, grip, centre)

        moving[key] = slice(begin, kit.count)

    # Four-point harness. Both shoulder straps pass over the pilot's shoulders into
    # the headrest and meet the waist belt at the quick release buckle.
    harness = len(kit.vertices)
    moving["headset"] = []
    for side in (-1,1):
        line = [(1.775,.862,.011),(1.766,.882,.018),(1.771,.926,.031),
                (1.787,.971,.043),(1.797,1.014,.052),(1.797,1.045,.057),
                (1.794,1.07,.062),(1.790,1.084,.065),(1.781,1.097,.067),
                (1.764,1.106,.067),(1.737,1.106,.067),(1.687,1.088,.065),
                (1.566,1.018,.057)]
        _webbing(kit, np.array(line)*[1,1,side], RIGHT*side)
        waist = [(1.775,.863,0),(1.769,.866,.042),(1.754,.859,.08),
                 (1.730,.845,.095),(1.681,.81,.104),(1.663,.753,.118)]
        _webbing(kit, np.array(waist)*[1,1,side],y)
        axis = unit([.28,.92,side*.24])
        lateral = unit(np.cross(axis,x))
        kit.plate([1.783,.95,side*.038],lateral,axis,.031,.016,.005,.002,'63717a')
        kit.plate([1.786,.95,side*.038],lateral,axis,.025,.009,.003,.001,'263038')
        # Ear cups are present in the cast. Cap their open backs and add their yokes.
        begin = kit.count
        hub = np.array([1.781,1.187,side*.065])
        kit.plate(hub,x,side*y,.032,.040,.005,.011,'303841')
        kit.tube([hub+RIGHT*side*d for d in (.002,.006)],.009,'73818c',n=14)
        kit.tube([hub+RIGHT*side*.006,hub+RIGHT*side*.008],.007,'1d2831',n=12)
        kit.tube([hub+y*.014,hub+y*.03,hub+y*.043-RIGHT*side*.006,
                  hub+y*.062-RIGHT*side*.022],.002,'818991',n=7)
        moving["headset"].append(slice(begin, kit.count))
    kit.tube([[1.773,.864,0],[1.782,.864,0]],.018,'151f29',n=16)
    kit.tube([[1.782,.864,0],[1.784,.864,0]],.012,'b85039',n=16)
    # Flexible microphone arm and foam windscreen forward of the mouth.
    begin = kit.count
    kit.tube([[1.782,1.182,.072],[1.795,1.171,.07],[1.825,1.156,.065],
              [1.850,1.149,.043],[1.856,1.15,.017]],.0021,"303b43",n=9)
    kit.tube([[1.856,1.15,b] for b in (.027,.023,.009,.005)],
             [.003,.007,.007,.003],"172029",n=10)
    moving["headset"].append(slice(begin, kit.count))
    _onto_pilot(kit, harness)
    return moving


def fit_cockpit(kit):
    """Machine the perimeter of the displays. All apertures use the pilot's existing projection."""
    _mount_plates(kit)
    for b in [-.207,0.,.207]:
        _rim(kit,-.006,b,.202,.165,.007,.0063,.00082,"535f67",.51)
        _rim(kit,0,b,.188,.148,.004,.00625,.00065,"37424b",.29)
        for sign in (-1,1):
            for h in (-.078,.069):
                kit.head(face(h,b+sign*.0968,.00624),OUT,.00225,color="828a8d")
            kit.head(face(-.004,b+sign*.0968,.00624),OUT,.0019,color="555e64")
    _rim(kit,-.138,.1035,.375,.079,.005,.00095,.00084,"505b62",.44)
    _rim(kit,-.122,-.255,.074,.069,.0055,.0061,.00088,"606c73",.46)
    for b in (-.2875,-.2225):
        for h in (-.1525,-.092):
            kit.head(face(h,b,.0061),OUT,.00145,color="929c9d")
    for a in (.045,.004):
        _rim(kit,a,-.3375,.038,.028,.004,.0034,.0018,"151921",.18)
    _rim(kit,CLOCK_A,CLOCK_B,.031,.033,.004,.0012,.0018,"4c5961",.25)
    for b in (-.3375,.3375):
        for a in (-.161,-.084,.073):
            kit.head(face(a,b,.00045), OUT, .0028)
    # Louvered outlet between the standby and the lower displays.
    kit.plate(face(-.127,-.1495,.0019),RIGHT,UP,.096,.056,.004,.007,"343e45",.2)
    kit.plate(face(-.127,-.1495,.004),RIGHT,UP,.088,.048,.002,.006,"11161b")
    for a in np.linspace(-.145,-.109,7):
        kit.plate(face(a,-.1495,.0062),RIGHT,unit(UP-.52*OUT),
                  .085,.0036,.0024,.001,"434e55",.23,steps=2)
    kit.plate(face(-.127,-.159,.008),RIGHT,UP,.012,.017,.007,.002,"626a70",.47)
    for b in (-.202,-.097):
        for a in (-.15,-.103):
            kit.head(face(a,b,.00047),OUT,.0021)
    # Encoder skirts, witness marks and knurled edges.
    for h,b,r,l in ([(-.045,b,.0068,.009) for b in (-.3375,.3375)] +
                     [(.0875,b,.0072,.010) for b in (-.15,.072,.222,.262)]):
        c = face(h,b,0)
        kit.tube([c+.001*OUT,c+.002*OUT],1.28*r,"767f83",.68,n=24,caps=False)
        for t in np.arange(14)*2*np.pi/14:
            axis = np.cos(t)*UP+np.sin(t)*RIGHT
            edge = c+axis*r*.98
            kit.tube([edge+.002*OUT,edge+.58*l*OUT],.00044,"47535b",.31,n=5)
        kit.tube([c+.664*l*OUT+UP*r*.26,c+.664*l*OUT+UP*r*.87],.0005,"e4e4d9",.16,n=6)
    # Padded glare shield and stitched returns.
    kit.tube([face(.103,b,.024) for b in (-.341,-.329,0,.329,.341)],
             [.004,.0058,.0058,.0058,.004],"292f36",.05,n=14)
    kit.tube([face(.104,b,.0297) for b in (-.321,.321)],.00073,"7c817e",.08,n=7)
    for sign in (-1,1):
        rail = [[x,.797,sign*.254] for x in (1.73,1.78,1.85,2.03,2.127,2.149)]
        kit.tube(rail,[.002,.003,.004,.004,.004,.002],"5f696e",.48)

def _old_pedals(scene, kit):
    """Pedals and switch guards of the 2026-11-21 cockpit, set right on the finished nose."""
    pedal = scene.one("ck_tread")
    # On the original design the pedal tops leaned back towards the pilot
    # and projected edge-on at the fitted eye. Rotate the entire hinged group
    # to a forward rake, then locate both hinges on the new, symmetric deck.
    if np.cov(pedal.world[:,:2].T)[0,1] < 0:
        a = -np.radians(34.+30.)
        r = np.array([[np.cos(a),-np.sin(a),0.],[np.sin(a),np.cos(a),0.],[0.,0.,1.]])
        for side in (-1,1):
            foot = pedal.world[side*pedal.world[:,2]>0]
            old = (foot.min(axis=0)+foot.max(axis=0))*.5
            old += np.array([np.sin(np.radians(34.)),-np.cos(np.radians(34.)),0.])*.052
            for piece in (pedal,scene.one("ck_metal")):
                world = piece.world
                x,y,z = world.T
                select = (y<.78)&(np.abs(z)<.15)&(side*z>0)&(x>2.0)
                moving = select & (y > old[1]-.009)
                if not moving.any() or np.any(np.ptp(moving[piece.faces].astype(int),axis=1)):
                    raise ValueError('Expected two separate KP-2A pedal assemblies')
                m = piece.frame
                if not np.allclose(m,np.eye(4)):
                    raise ValueError("Unexpected cockpit frame")
                piece.cols['POSITION'][moving] = (world[moving]-old) @ r.T + [2.067,.675,side*.112]
                for name in ('NORMAL','TANGENT'):
                    if name in piece.cols:
                        vals = piece.cols[name]
                        vals[moving,:3] = vals[moving,:3] @ r.T

    # The leftmost switch guards used to disappear inside the bowed trim.
    # Set the two outer switches on a short mounting block, below the placard.
    guard = scene.one('ck_red').world
    if guard[(guard[:,1]<.76+PANEL_RAISE)&(guard[:,0]>2.18),1].min()<.71+PANEL_RAISE:
        for name in ('ck_metal','ck_chrome','ck_red'):
            piece = scene.one(name)
            x,y,z = piece.world.T
            mask = (x>2.22)&(y<.73+PANEL_RAISE)&(z<-.28)
            if not mask.any() or np.any(np.ptp(mask[piece.faces].astype(int),axis=1)):
                raise ValueError("Unexpected guard frame")
            piece.cols['POSITION'][mask] += [-.018,.007,.014]
    kit.plate(face(-.18,-.301,.009),RIGHT,UP,.083,.025,.018,.003,"242932",.16)


def fit_footwell(scene, kit, module=False):
    """Restore the pedal mounts over the finished inner nose, preserving the eye and panel."""
    if not module:
        _old_pedals(scene, kit)

    # A continuous raised heel board climbs over the seam between the two
    # pressure shell liners. Fore and aft returns keep the edges embedded.
    across, forward = RIGHT, unit(np.array([1.,.196,0.]))
    normal = unit(np.cross(across,forward))
    def deck(x,z,h=0.):
        return np.array([x,.641+.196*(x-2.),z])+h*normal
    kit.plate(deck(2.,0,-.011),across,forward,.553,.552,.022,.018,"2c3037",.04,steps=5)
    kit.plate(deck(2.016,0,.0002),across,forward,.454,.427,.0034,.016,"1b2025",.03)
    for z in (-.23,.23):
        kit.tube([deck(x,z) for x in (1.81,1.825,2.216,2.238)],
                 [.002,.004,.004,.002],"434b53",.32,n=8)
    for sign in (-1.,1.):
        z = sign*.112
        kit.plate(deck(1.955,z,.002),across,forward,.159,.208,.003,.009,"302f31")
        for x in np.linspace(1.875,2.036,14):
            kit.plate(deck(x,z,.0038),across,forward,.135,.005,.0025,.002,"454850",.12,steps=1)
        for axis in [z-.021,z+.021]:
            kit.plate(deck(2.11,axis,.0048),across,forward,.012,.133,.006,.003,"656c73",.56)
            kit.plate(deck(2.115,axis,.00785),across,forward,.003,.09,.0008,.0009,"232831")
            for x in (2.054,2.165):
                kit.head(deck(x,axis,.0079),normal,.0027)
            kit.tube([deck(2.068,axis,.006),[2.067,.675,axis]],.0058,"687179",.58)
        angle = np.radians(30.)
        toe = np.array([np.sin(angle),np.cos(angle),0.])
        toward = unit(np.cross(across,toe))
        for y in () if module else np.linspace(.688,.751,8):          # ribs of the old pads
            plate = [2.067+np.tan(angle)*(y-.675),y,z]
            kit.plate(plate+.0043*toward,across,toe,.041,.0036,.0018,.001,"505860",.27,steps=1)
    for z in (-.199,.199):
        for x in (1.839,2.195):
            kit.head(deck(x,z,.00196),normal,.0034,color="7b8086")


def fit_coaming(kit):
    """Instrument carrier in the original tilted frame. The aft display plane stays open."""
    # A removable forward shroud. Keep the original corner clearance where
    # the nose tapers toward the canopy, including on the skid airframe.
    kit.plate(face(.004,0,-.1905),-RIGHT,UP,.538,.164,.0018,.014,"141b21",.1,steps=4)
    kit.plate(face(.004,0,-.1918),-RIGHT,UP,.532,.158,.0021,.012,"3a4148",.12,steps=4)
    for side in (-1,1):
        for z in (.009,.249):
            for a in (-.061,.069):
                kit.head(face(a,side*z,-.19296),-OUT,.0037,color="92979c")
        # Tilted outlet lips over a dark plenum. The central stiffener and
        # two seams interrupt the reflections as one moves across the nose.
        centre=side*.195
        kit.plate(face(.011,centre,-.1931),-RIGHT,UP,.087,.087,.0017,.009,"222931",.12)
        kit.plate(face(.011,centre,-.1941),-RIGHT,UP,.079,.081,.001,.006,"0d1317")
        for a in np.linspace(-.021,.043,7):
            lip=face(a,centre,-.195)
            kit.plate(lip,-RIGHT,UP+.74*OUT,.073,.0054,.0027,.0016,"4c545d",.24,steps=1)
        for z in (.06,.118):
            path=[face(a,side*z,-.1923) for a in (-.049,.055)]
            kit.tube(path,.0025,"464f59",.29,n=7)
        # Demister slots flush with the top pad, either side of the compass.
        z=side*.163
        kit.plate(face(.1059,z,-.136),RIGHT,-OUT,.194,.051,.002,.011,"485059",.21)
        kit.plate(face(.107,z,-.136),RIGHT,-OUT,.185,.041,.0013,.008,"12181e")
        for d in (.124,.136,.148):
            kit.plate(face(.108,z,-d),RIGHT,-OUT+.42*UP,.175,.005,.0027,.002,"414b55",.15,steps=2)
        for b in (-.05,0.,.05):
            kit.plate(face(.109,z+b,-.136),RIGHT,-OUT,.003,.038,.003,.001,"353e48",.13,steps=1)
        kit.tube([face(.10538,z+b,-.051) for b in (-.111,.111)],.00118,"1b232a",.08,n=6)
    kit.plate(face(.004,0,-.1935),-RIGHT,UP,.0034,.151,.0023,.0015,"232d35",.24)


def _roof_box(kit):
    # Vents on the forward and side faces of the suspended overhead box.
    # The lower face and lamp apertures stay completely clear. The box is slim
    # since 2026-12-14 (OVERHEAD_ROOF): the vents are as tall as it allows.
    x,y=np.eye(3)[:2]
    mid=(OVERHEAD_BOTTOM+OVERHEAD_ROOF)/2
    tall=min(1.,(OVERHEAD_ROOF-OVERHEAD_BOTTOM-.012)/.048)
    for side in (-1,1):
        centre = np.array([1.991,mid,.105*side])+_OH
        kit.plate(centre,-RIGHT,y,.16,.048*tall,.0029,.007,"222a31",.14)
        for h in (-.013,0.,.013):
            kit.plate(centre+[.0019,h*tall,0.],-RIGHT,y,.137,.0053*tall,.0015,.0021*tall,"0e131a",steps=2)
        for s in (-1,1):
            kit.head(centre+[.0016,0.,.075*s],x,.0025)
        c=np.array([1.895,mid+.006*tall,.206*side])+_OH
        kit.plate(c,x*side,y,.133,.051*tall,.0024,.007,"3b454f",.18)
        for dz in (-.015,-.005,.005,.015):
            kit.plate(c+[0.,dz*tall,side*.0015],x*side,y,.106,.0043*tall,.0011,.002*tall,"161c24",steps=1)


def _roof_selectors(kit, circle, down):
    """Knurled caps, fixed detents and two inlaid pointers. Flight controls are untouched."""
    for code,z in ((6,.085),(7,.115)):
        c=np.array([1.842,1.33965,z])+_OH
        kit.tube([c-down*.0007,c+down*.0001,c+down*.00036],
                 [.00712,.00712,.00671],"48505a",.31,n=24)
        kit.tube([c+down*.00027,c+down*.00058],.00583,"242932",.1,n=24)
        kit.tube(c+down*.00029+.00615*circle,.00029,"959ba2",.62,n=5,loop=True)
        for v in circle:
            grip=c+.00713*v
            kit.tube([grip-.0072*down,grip-.0011*down],.00038,"4c545f",.28,n=5)
        ticks = 4 if code==6 else 12
        for i,a in enumerate(np.linspace(-2*np.pi/3,2*np.pi/3,ticks+1)):
            # Leave the pre-printed caption at twelve o'clock readable.
            if abs(a)<.78:
                continue
            v=np.array([-np.cos(a),0.,np.sin(a)])
            base=c-.00943*down
            colour="e1e5dc"
            if code==7 and i in (0,ticks):
                colour="649fd0" if i==0 else "d36a4d"
            kit.tube([base+.00965*v,base+.01186*v],.00042 if i%2 else .00057,colour,n=5)
        # Only the light inlay moves. The rim and knurl are radially symmetric.
        kit.surface=36
        kit.tube([c+[-.00594,-.00085,0.],c+[-.00152,-.00085,0.]],
                 .00058,"dbf7ed",code,n=7)
        kit.surface=27
    # Recessed warm white map lights. Close the digitised hole down the
    # centre of each lens, keeping both diffusers in the same opaque draw.
    for z in (-.16,.16):
        light=np.array([1.815,1.349,z])+_OH
        kit.tube(light+.00691*circle,.00083,"1d2730",.14,loop=True,n=6)
        kit.tube(light+down*.0005+.00612*circle,.00047,"a2a6aa",.63,loop=True,n=5)
        kit.tube([light+down*.001,light+down*.00202],.00122,"f5eddb",0.,n=12)
    # Recessed surrounds and transverse hinges on the fixed guards.
    for z in (-.175,-.145,.085,.115,.145,.175):
        hinge=np.array([1.9053,1.344,z])+_OH
        kit.tube([hinge-RIGHT*.008,hinge+RIGHT*.008],.00135,"616973",.69,n=8)
        for side in (-1,1):
            start=hinge+RIGHT*(side*.0068)
            kit.tube([start,start+side*.0014*RIGHT],.00179,"acb2b9",.78,n=8)
        # Stay below the printed row. The top edge projects forward at
        # the pilot eye, including at the two outer corners of the guards.
        kit.plate(np.array([1.9035,1.34905,z])+_OH,RIGHT,[-1.,0.,0.],.023,.016,
                  .0015,.003,"1b222a",.16,steps=2)


def fit_overhead(scene, kit):
    """Five unguarded toggles share the chrome draw. Keep their pivots on the panel."""
    shroud=scene.one('ck_red')
    if not np.allclose(shroud.frame,np.eye(4)):
        raise ValueError("Expected cockpit covers in file coordinates")
    # The bat protruded through every closed guard. Extend only the lower
    # half of each cap. Keep all six feet on the original overhead surface.
    x,y,z=(shroud.cols["POSITION"]-_OH).T
    ends=(abs(x-1.902)<.011)&(y<1.34)&(y>1.32)&(abs(z)>.07)
    if not ends.any() or not np.isclose(y[ends].min(),(1.3332,1.3302)).any():
        raise ValueError("Unexpected overhead guard height")
    if y[ends].min()>1.332:
        shroud.cols["POSITION"][ends,1]-=.003
    piece = scene.one('ck_chrome')
    if not np.allclose(piece.frame,np.eye(4)):
        raise ValueError("Expected cockpit switch axes in file coordinates")
    if 'TEXCOORD_1' not in piece.cols:
        piece.tag(36)
    x,y,z=(piece.world-_OH).T
    down = np.array([0.,-1.,0.])
    angle = np.arange(16)*np.pi/8
    circle = np.stack([np.cos(angle), np.zeros(16), np.sin(angle)],axis=1)
    _roof_box(kit)
    _roof_selectors(kit,circle,down)
    # NAV, STROBE, LDG, TAXI and DEFOG. Only the bat and its rounded
    # end move. Base, nut, mounting hardware and guarded switches stay put.
    for code,offset in enumerate((-.175,-.145,-.115,-.085,.145),start=1):
        moving = (abs(x-1.842)<.012)&(abs(y-1.34)<.010)&(abs(z-offset)<.01)
        if not moving.any() or np.any(np.ptp(moving[piece.faces].astype(int),axis=1)):
            raise ValueError("Unexpected overhead lever boundaries")
        piece.cols['TEXCOORD_1'][moving,1] = code
        collar = np.array([1.842,1.348,offset])+_OH
        kit.tube(collar+.0054*circle, .00068, "b0b5b8", .69, loop=True, n=5)
        kit.tube(collar+.0065*circle, .00079, "13181c", .15, loop=True, n=5)
    # Captive screws and flush channels along the two removable face plates.
    for side in (-1,1):
        for x0 in (1.814, 1.932, 1.976):
            for z0 in (.052,.191):
                kit.head(np.array([x0,1.349,side*z0])+_OH,down,.00255,color="777e86")
        for x0 in (1.809,1.868,1.928):
            kit.tube([np.array([x0,1.3494,side*z0])+_OH for z0 in (.061,.195)],.00068,"46525c",.51,n=5)
    for z0 in (-.054,.054):
        kit.tube([np.array([x0,1.3494,z0])+_OH for x0 in (1.811,1.978)],.00087,"353d43",.53,n=5)
