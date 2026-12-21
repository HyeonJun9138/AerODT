"""Upright perspective windows from the same calibrated equidistant RGB exposure."""
from functools import lru_cache
from math import cos, radians
import numpy as np
from PIL import Image

WIDTH, HEIGHT = 320, 448
FOV = 54.
FOCAL = WIDTH / (2 * np.tan(np.deg2rad(FOV / 2)))
STRIP_HEIGHT = (640 - HEIGHT) // 2
STRIP_FOCAL = WIDTH / (2 * np.tan(np.deg2rad(36 / 2)))


def normalized(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def native_ray(uv, basis, hfov):
    disk = np.asarray(uv) * (2., -2.) + (-1., 1.)
    radius = np.linalg.norm(disk, axis=-1)
    angle = np.deg2rad(hfov / 2) * radius
    offset = disk * (np.sin(angle) / np.maximum(radius, 1e-9))[..., None]
    return np.cos(angle)[..., None] * basis[0] + offset[..., :1] * basis[1] + offset[..., 1:] * basis[2]


def unwarp_points(xy, forward, right, up, basis, hfov, height=HEIGHT, focal=FOCAL):
    xy = (np.asarray(xy) - (WIDTH / 2, height / 2)) / focal
    ray = normalized(forward + xy[..., :1] * right - xy[..., 1:] * up)
    dot = ray @ basis.T
    rho = np.arccos(np.clip(dot[..., 0], -1., 1.)) / np.deg2rad(hfov / 2)
    disk = normalized(dot[..., 1:]) * rho[..., None]
    return .5 + disk * (.5, -.5)


@lru_cache(maxsize=128)
def view_geometry(source_side, direction, image_up, hfov, cx, cy, pitch, roll):
    axis, up = np.array(direction), np.array(image_up)
    basis = np.array([axis, np.cross(axis, up), up])
    forward = native_ray((cx, cy), basis, hfov)
    p, r = np.deg2rad([pitch, roll])
    gravity = np.array([-np.sin(p), np.cos(p)*np.sin(r), np.cos(p)*np.cos(r)])
    right = np.cross(gravity, forward)
    if np.linalg.norm(right) < .08:
        right = basis[1] - forward * (basis[1] @ forward)
    right = normalized(right)
    vertical = normalized(np.cross(right, forward))
    transform = (forward, right, vertical, basis, hfov)
    return transform, perspective_mesh(source_side, HEIGHT, transform)


@lru_cache(maxsize=2)
def mesh_cells(height):
    return [(x,y,x+16,y+16) for y in range(0,height,16) for x in range(0,WIDTH,16)]


def perspective_mesh(source_side, height, transform):
    # Pillow applies each quadrilateral in native code. Adjacent tiles share their boundary rays.
    x, y = np.meshgrid(np.arange(0, WIDTH+1, 16), np.arange(0, height+1, 16))
    uv = unwarp_points(np.stack((x,y),axis=-1), *transform) * source_side
    corners=np.concatenate((uv[:-1,:-1],uv[1:,:-1],uv[1:,1:],uv[:-1,1:]),axis=2)
    return list(zip(mesh_cells(height),corners.reshape(-1,8).tolist()))


def level_basis(pitch, roll):
    p,r=np.deg2rad([pitch,roll])
    down=np.array([-np.sin(p),np.cos(p)*np.sin(r),np.cos(p)*np.cos(r)])
    forward=normalized(np.array([1.,0.,0.])-down[0]*down)
    return forward,np.cross(down,forward),down


@lru_cache(maxsize=128)
def strip_geometry(side, direction, image_up, hfov, pitch, roll, azimuth, depression):
    axis,up=np.array(direction),np.array(image_up)
    basis=np.array([axis,np.cross(axis,up),up])
    front,right,down=level_basis(pitch,roll)
    a,d=np.deg2rad([azimuth,depression])
    flat=np.cos(a)*front+np.sin(a)*right
    sight=np.cos(d)*flat+np.sin(d)*down
    across=np.cross(down,flat)
    transform=(sight,across,np.cross(across,sight),basis,hfov,STRIP_HEIGHT,STRIP_FOCAL)
    return transform,perspective_mesh(side,STRIP_HEIGHT,transform)


def road_strips(mask, rig, attitude, survey=None):
    if mask is None or not 1 < attitude[0] < 22 or abs(attitude[1])>85:
        return []
    pitch,roll=[round(v/2)*2 for v in attitude[1:]]
    front,right,down=level_basis(pitch,roll)
    depression=round(np.rad2deg(np.arctan2(attitude[0]-.85,33))/2)*2
    # Find small angular clusters close to the road horizon. When segmentation
    # misses a person entirely the uncovered travel directions still get a view.
    bearings=np.arange(0,360,15)
    scores=np.zeros(len(bearings))
    side=mask.shape[0]//2
    axes=[]
    for cam,mount in enumerate(rig['mounts']):
        axis,up=np.array(mount['direction_frd']),np.array(mount['image_up_frd'])
        axes.append(axis)
        row,col=divmod(cam,2)
        tile=mask[row*side:(row+1)*side:3,col*side:(col+1)*side:3]
        y,x=np.nonzero(np.isin(tile[:,:,0],[1,2,9,11,12])&(tile[:,:,2]>=95))
        if not len(x):continue
        rays=native_ray((np.column_stack((x,y))*3+.5)/side,np.array([axis,np.cross(axis,up),up]),rig['hfov_deg'])
        d=rays@down
        keep=(d>np.sin(np.deg2rad(depression-4.5)))&(d<np.sin(np.deg2rad(depression+4.5)))
        if not keep.any():continue
        az=np.rad2deg(np.arctan2(rays[keep]@right,rays[keep]@front))
        bins=np.bincount(np.rint(az/15).astype(int)%24,minlength=24)
        scores+=np.minimum(bins,12)
    scores+=.45*(np.roll(scores,1)+np.roll(scores,-1))
    scores+=np.where(bearings%180==0,1.5,np.where(bearings%90==0,.8,0))
    ranked=list(np.argsort(-scores,kind='stable'))
    if survey is not None:
        # Keep the two strongest directions and use two slots to sweep the
        # empty or poorly segmented horizon, without a second detector pass.
        leader=ranked[0]
        runner=next(i for i in ranked if min((i-leader)%24,(leader-i)%24)>=2)
        sweep=(survey*2)%24
        ranked=[leader,runner,sweep,(sweep+12)%24,(sweep+2)%24,(sweep+14)%24,*ranked]
    chosen=[]
    for idx in ranked:
        a=int(bearings[idx])
        if any(abs((a-old[1]+180)%360-180)<30 for old in chosen):continue
        angle,tilt=np.deg2rad([a,depression])
        sight=np.cos(tilt)*(np.cos(angle)*front+np.sin(angle)*right)+np.sin(tilt)*down
        cam=int(np.argmax(np.array(axes)@sight))
        chosen.append((cam,a,depression,pitch,roll))
        if len(chosen)==4:break
    return chosen


def choose_views(mask, legacy, rig, survey=None):
    side = mask.shape[0]//2
    candidates = []
    for cam, mount in enumerate(rig['mounts']):
        row,col=divmod(cam,2)
        tile=mask[row*side:(row+1)*side:4,col*side:(col+1)*side:4]
        y,x=np.nonzero(np.isin(tile[:,:,0],[1,2,11,12]) & (tile[:,:,2]>=95))
        # Count independent detector centres as well as segmented support. One source can miss a small person.
        centres=[((b[3]+b[5])/1280,(b[4]+b[6])/1280) for b in legacy if b[0]==cam and b[1] in (1,2,9,12,14)]
        points=np.column_stack((x*4/side,y*4/side))
        if len(points)==0 and not centres:
            continue
        axis,up=np.array(mount['direction_frd']),np.array(mount['image_up_frd'])
        basis=np.array([axis,np.cross(axis,up),up])
        for cy in (.14,.32,.50,.68,.86):
            for cx in (.14,.32,.50,.68,.86):
                radius=np.hypot(cx-.5,cy-.5)
                if radius>.49:
                    continue
                hits=np.sum(np.square(points-(cx,cy)),axis=1)<.135**2
                boxes=sum((x-cx)**2+(y-cy)**2<.145**2 for x,y in centres)
                support=int(hits.sum())
                if support<3 and not boxes:
                    continue
                score=(min(support,30)+6*boxes)*(1.1-.5*radius)
                candidates.append((score,cam,cx,cy,native_ray((cx,cy),basis,rig['hfov_deg'])))
    chosen=[]
    for _,cam,cx,cy,ray in sorted(candidates,key=lambda x:-x[0]):
        if all(ray@old[3]<cos(radians(29)) for old in chosen):
            chosen.append((cam,cx,cy,ray))
        if len(chosen)==2:
            break
    if survey is not None:
        # Give a vehicle (or dog) its own levelled view even if a nearby crowd
        # occupies both highest-scoring windows. Alternate that slot with
        # upright views of the pavement below each of the four bearings.
        candidates=[b for b in legacy if b[1] in (2,9,12,14) and b[5]>b[3] and b[6]>b[4]]
        if candidates and survey%2==0:
            b=sorted(candidates,key=lambda b:(b[1]!=14,b[1]!=12,-b[2]))[(survey//2)%min(2,len(candidates))]
            cam=b[0];cx,cy=(b[3]+b[5])/1280,(b[4]+b[6])/1280
            m=rig['mounts'][cam]; axis,up=np.array(m['direction_frd']),np.array(m['image_up_frd'])
            ray=native_ray((cx,cy),np.array([axis,np.cross(axis,up),up]),rig['hfov_deg'])
        else:
            a=np.deg2rad((survey//2*90)%360)
            ray=np.array([.8*np.cos(a),.8*np.sin(a),.6])
            cam=int(np.argmax([np.dot(m['direction_frd'],ray) for m in rig['mounts']]))
            m=rig['mounts'][cam];axis,up=np.array(m['direction_frd']),np.array(m['image_up_frd'])
            lateral=np.array([ray@np.cross(axis,up), -(ray@up)])
            radius=np.arccos(np.clip(ray@axis,-1.,1.))/np.deg2rad(rig['hfov_deg']/2)
            cx,cy=.5+.5*radius*normalized(lateral)
        if all(ray@entry[3]<cos(radians(18)) for entry in chosen):
            chosen=chosen[:1]+[(cam,round(float(cx)*32)/32,round(float(cy)*32)/32,ray)]
    return chosen


def perspective_people(detector, atlas, mask, native_boxes, rig, attitude, survey=None):
    """Pack upright crowd views and four road horizon strips into one detector pass."""
    chosen=choose_views(mask,native_boxes,rig,survey)
    strips=road_strips(mask,rig,attitude,survey)
    if not chosen and not strips:
        return {'views':[],'people':[]}
    side=atlas.width//2
    montage=Image.new('RGB',(640,640),(114,114,114))
    offsets=(640-HEIGHT)//2
    transforms=[]
    views=[]
    sources={}
    def paste(cam,mesh,height,x,y):
        if cam not in sources:
            row,col=divmod(cam,2)
            sources[cam]=atlas.crop((col*side,row*side,(col+1)*side,(row+1)*side))
        view=sources[cam].transform((WIDTH,height),Image.Transform.MESH,mesh,Image.Resampling.BILINEAR)
        montage.paste(view,(x,y))
    for index,(cam,cx,cy,_) in enumerate(chosen):
        mount=rig['mounts'][cam]
        geometry,mesh=view_geometry(side,tuple(mount['direction_frd']),tuple(mount['image_up_frd']),rig['hfov_deg'],
                                    cx,cy,round(attitude[1]/3)*3,round(attitude[2]/3)*3)
        paste(cam,mesh,HEIGHT,index*WIDTH,offsets)
        transforms.append(geometry)
        views.append([cam,cx,cy,FOV])
    people=[]
    outlines=[]
    distant=[]
    nearby=[]
    strip_transforms=[]
    for idx,(cam,az,dep,pitch,roll) in enumerate(strips):
        mount=rig['mounts'][cam]
        geom,mesh=strip_geometry(side,tuple(mount['direction_frd']),tuple(mount['image_up_frd']),
                                 rig['hfov_deg'],pitch,roll,az,dep)
        paste(cam,mesh,STRIP_HEIGHT,(idx%2)*WIDTH,0 if idx<2 else 640-STRIP_HEIGHT)
        strip_transforms.append(geom)
    for _,label,q,l,t,r,b in detector.boxes(montage,0,32):
        index=(l+r)//(2*WIDTH)
        far=b<=offsets or t>=offsets+HEIGHT
        if far:
            bottom=t>=offsets+HEIGHT
            which=index+(2 if bottom else 0)
            if which>=len(strips) or label not in (1,2,9,12,14):continue
            camera,transform,height=strips[which][0],strip_transforms[which],STRIP_HEIGHT
            y=640-STRIP_HEIGHT if bottom else 0
        else:
            if label not in (1,2,9,12,14) or index>=len(chosen):continue
            camera,transform,height=chosen[index][0],transforms[index],HEIGHT
            y=offsets
        l,r=l-index*WIDTH,r-index*WIDTH
        t,b=t-y,b-y
        if min(l,t)<2 or r>WIDTH-2 or b>height-2 or b-t<10 or r-l<4:
            continue
        mid=(l+r)/2
        corners=np.array([[l,t],[mid,t],[r,t],[l,(t+b)/2],[r,(t+b)/2],[l,b],[mid,b],[r,b]])
        uv=unwarp_points(corners,*transform)
        if np.any(np.sum((2*uv-1)**2,axis=1)>.992):
            continue
        pts=np.round(640*uv,2)
        box=np.r_[pts.min(axis=0),pts.max(axis=0)].tolist()
        if far or label!=1:
            edges=native_ray(uv[[3,4]],transform[3],transform[4])
            angle=np.arctan2(np.linalg.norm(np.cross(*edges)),np.dot(*edges))
            if not far:nearby.append(len(distant))
            distant.append([camera,label,q,*box,*pts[1].tolist(),*pts[6].tolist(),round(float(2*np.tan(angle/2)),5)])
            continue
        people.append([camera,q,*box,*pts[1].tolist(),*pts[6].tolist()])
        outlines.append([index,l,t,r,b])
    return {'views':views,'people':people,'outlines':outlines,'distant':distant,**({'nearby':nearby} if nearby else {}),
            'attitude':[round(attitude[1]/3)*3,round(attitude[2]/3)*3]}

