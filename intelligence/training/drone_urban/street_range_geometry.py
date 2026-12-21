"""Gravity-aligned optical measurements from a single equidistant lens and its observed outline."""
import math

import numpy as np

METRES=np.expm1(np.arange(256)*math.log(129)/255)


def lens_pixel(vector, mount, half_angle):
    axis = np.asarray(mount["direction_frd"])
    up = np.asarray(mount["image_up_frd"])
    ray = vector / np.linalg.norm(vector)
    dot = np.clip(ray @ axis, -1, 1)
    angle = np.arccos(dot)
    xy = np.array([ray @ np.cross(axis, up), -ray @ up])
    return .5 + xy / max(1e-8, np.linalg.norm(xy)) * (.5 * angle / half_angle)


def level_vectors(frd, pitch, roll):
    p, b = np.deg2rad([pitch, roll])
    f, r, d = np.moveaxis(frd, -1, 0)
    lateral = np.cos(b) * r - np.sin(b) * d
    down = np.sin(b) * r + np.cos(b) * d
    return np.stack((np.cos(p) * f + np.sin(p) * down, lateral, -np.sin(p) * f + np.cos(p) * down), axis=-1)


def body_rays(uv, mount, hfov):
    x=(uv[:,0]-.5)*2
    y=(.5-uv[:,1])*2
    r=np.hypot(x,y)
    theta=r*math.radians(hfov/2)
    axis,up=np.asarray(mount["direction_frd"]),np.asarray(mount["image_up_frd"])
    return np.cos(theta)[:,None]*axis+(np.sin(theta)/np.maximum(1e-8,r))[:,None]*(
        x[:,None]*np.cross(axis,up)+y[:,None]*up)


def features(obs, cam, rig, attitude, tile, optical=None, label=None):
    height,pitch,roll=attitude
    l,t,r,b=obs["box"]
    w,h=r-l,b-t
    mid=np.array([(l+r)/2,(t+b)/2])
    uv=obs["uv"]
    border=np.linspace(0,1,5)
    coords=[uv]
    for k in border:
        coords.extend([(l+k*w,t),(l+k*w,b),(l,t+k*h),(r,t+k*h)])
    coords=np.asarray(coords)
    inside=(np.linalg.norm(coords-.5,axis=1)<=.507)
    inside[0]=True
    mount=rig["mounts"][cam]
    rays=body_rays(coords[inside],mount,rig["hfov_deg"])
    p,bk=np.deg2rad([pitch,roll])
    down=np.array([-np.sin(p),np.cos(p)*np.sin(bk),np.cos(p)*np.cos(bk)])
    vertical=rays@down
    n=rays[0]-vertical[0]*down
    n/=max(1e-5,np.linalg.norm(n))
    lateral=np.cross(down,n)
    along=np.maximum(.08,rays@n)
    slope=vertical/along
    foot,head=np.max(slope),np.min(slope)
    reach=(rays@lateral)/along
    altitude=height-np.dot(mount["offset_frd_m"],down)
    base=float(np.clip(altitude/(max(.05,foot)*max(.12,np.linalg.norm(rays[0]-vertical[0]*down))),.6,60))
    side=tile.shape[0]
    roi=tile[max(0,int(t*side)):min(side,int(b*side)+1),max(0,int(l*side)):min(side,int(r*side)+1)]
    colours=roi[::max(1,len(roi)//12),::max(1,roi.shape[1]//12)].reshape(-1,3)/255
    mean=colours.mean(axis=0)
    values=[obs["score"],obs["support"],cam,*mid,*uv,math.log(w),math.log(h),math.log(w/h),
            math.log(max(.1,obs["range"])),math.log(obs["height"]),math.log(obs["breadth"]),
            altitude,pitch/30,roll/30,vertical[0],math.hypot(*(uv-.5)),foot,head,
            np.ptp(reach),math.log(base),math.log(max(.1,obs["range"])/base),len(rays)/len(coords),
            *mean,*colours.std(axis=0),float(np.mean(colours.max(axis=1)-colours.min(axis=1)))]
    if optical is None:
        return values
    s=optical.shape[0]
    fractions=np.arange(-2,14)/11
    xx=np.clip(np.rint((l+w*fractions)*s-.5).astype(int),0,s-1)
    yy=np.clip(np.rint((t+h*fractions)*s-.5).astype(int),0,s-1)
    pixels=optical[np.ix_(yy,xx)]
    inside=np.zeros((16,16),bool);inside[2:14,2:14]=True
    kinds,depth,conf=pixels[:,:,0],METRES[pixels[:,:,1]],pixels[:,:,2]/255
    foreground=inside&(kinds==label)&(conf>.35)
    ground=(~inside)&np.isin(kinds,[6,10])&(conf>.60)
    def quantiles(v):
        return list(np.log1p(np.percentile(v,[15,50,85]))) if v.size else [0.,0.,0.]
    iy,ix=np.nonzero(foreground)
    support=body_rays(np.stack(((xx[ix]+.5)/s,(yy[iy]+.5)/s),axis=1),mount,rig["hfov_deg"])
    slope=(support@down)/np.maximum(.08,support@n)
    bottom=float(np.percentile(slope,94)) if slope.size else 0.
    return [*values,float(foreground.sum()/144),float(ground.sum()/112),*quantiles(depth[foreground]),
            *quantiles(depth[inside&(conf>.35)]),*quantiles(depth[ground]),bottom,
            math.log(np.clip(altitude/max(.05,bottom),.5,60))]


def forest_value(trees, x):
    if isinstance(x,np.ndarray):
        x=x.tolist()
    leaves=[]
    for tree in trees:
        node=tree[0]
        while node[0]>=0:
            node=tree[node[2] if x[node[0]]<=node[1] else node[3]]
        leaves.append(node[1:])
    return np.mean(leaves,axis=0)


def corrected(obs, prediction):
    l,t,r,b=obs["box"]
    u,v=obs["uv"]
    dr,du,dv,height,width=np.clip(prediction,[-2,-.8,-.8,-4,-4],[2,.8,.8,3,3])
    return dict(obs,uv=np.array([u+(r-l)*du,v+(b-t)*dv]),
                range=float(obs["range"]*np.exp(dr)),height=float(np.exp(height)),breadth=float(np.exp(width)))


def apply_calibration(obs, cam, rig, attitude, tile, fit, optical=None, label=None):
    if attitude is None or not fit["altitude_m"][0]<=attitude[0]<=fit["altitude_m"][1]:
        return None
    if fit.get("optical") and optical is None:
        return None
    x=features(obs,cam,rig,attitude,tile,optical if fit.get("optical") else None,label)
    q=float(forest_value(fit["quality"],x)[0])
    if q<fit["threshold"]:
        return None
    result=corrected(obs,forest_value(fit["geometry"],x))
    if not 1<=result["range"]<=fit.get("max_range_m",24):
        return None
    return dict(result,score=q,support=q,error=fit["range_p90_m"])

