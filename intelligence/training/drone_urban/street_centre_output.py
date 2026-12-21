"""Decode the RGB centre head. Boxes and optical centres use fractions of one lens."""
import numpy as np


def area_rgb(tile, side):
    """Area-weighted camera resampling, including fractional source pixels at both edges."""
    if tile.shape[:2]==(side,side):
        return tile
    if tile.dtype==np.uint8 and tile.shape[0]==tile.shape[1] and 5*tile.shape[0]==6*side and side%5==0:
        # Six source pixels cover five detector pixels. In each axis the overlap
        # weights are (5,1), (4,2), ... (1,5), with a common denominator of six.
        blocks=tile.reshape(side//5,6,tile.shape[1],3)
        left=np.arange(5,0,-1,dtype=np.uint16)
        right=6-left
        rows=blocks[:,:5]*left[None,:,None,None]+blocks[:,1:]*right[None,:,None,None]
        cols=rows.reshape(side,side//5,6,3)
        sums=cols[:,:,:5]*left[None,None,:,None]+cols[:,:,1:]*right[None,None,:,None]
        return np.rint(sums.reshape(side,side,3)/np.float32(36)).astype(np.uint8)
    image=tile.astype(np.float32)
    for axis in (0,1):
        band=np.moveaxis(image,axis,0)
        size=len(band)
        edges=np.linspace(0,size,side+1)
        indices=np.minimum(edges.astype(int),size-1)
        prefix=np.empty((size+1,*band.shape[1:]),dtype=np.float32)
        prefix[0]=0
        np.cumsum(band,axis=0,out=prefix[1:])
        samples=band[indices]
        samples*=(edges-indices).astype(np.float32)[:,None,None]
        samples+=prefix[indices]
        image=np.moveaxis(np.diff(samples,axis=0)*(side/size),0,axis)
    np.rint(image,out=image)
    return np.clip(image,0,255,out=image).astype(np.uint8)


def centre_candidates(peaks, geometry, thresholds, limit=32):
    labels, ys, xs = np.nonzero(peaks >= np.asarray(thresholds)[:,None,None])
    order = np.argsort(-peaks[labels,ys,xs],kind="stable")
    side = peaks.shape[-1]
    output = []
    for at in order[:max(128,limit*4)]:
        label,y,x = labels[at],ys[at],xs[at]
        values = geometry[:,y,x]
        if not np.isfinite(values).all():
            continue
        middle = (np.array([x,y])+np.clip(values[:2],-.25,1.25))/side
        extent = np.exp(np.clip(values[2:4],-4,4))/32
        box = np.clip(np.r_[middle-extent/2,middle+extent/2],0,1)
        l,t,r,b = box
        if min(r-l,b-t) < 2/640:
            continue
        for other in output:
            if other["channel"] != label:
                continue
            a,c,d,e = other["box"]
            overlap = max(0,min(r,d)-max(l,a))*max(0,min(b,e)-max(t,c))
            if overlap > .40*((r-l)*(b-t)+(d-a)*(e-c)-overlap):
                break
        else:
            uv = middle+extent*np.clip(values[4:6],-.85,.85)
            output.append(dict(channel=int(label),score=float(peaks[label,y,x]),box=box,
                               uv=uv,range=float(np.exp(np.clip(values[6],-5,5))/max(extent)),
                               height=float(np.exp(np.clip(values[7],-5,4))),breadth=float(np.exp(np.clip(values[8],-5,4))),
                               support=float(1/(1+np.exp(-np.clip(values[9],-20,20))))))
            if len(output)==limit:
                break
    return output


def distinct_ranges(rows):
    """Suppress a nested crop only when its independent optical centre and range agree."""
    accepted=[]
    for row in sorted(rows,key=lambda r:-r[2]):
        l,t,r,b=row[3:7]
        for other in accepted:
            if row[1]!=other[1] or not row[9] or not other[9]:
                continue
            a,c,d,e=other[3:7]
            overlap=max(0,min(r,d)-max(l,a))*max(0,min(b,e)-max(t,c))
            small=min((r-l)*(b-t),(d-a)*(e-c))
            similar_vehicle=row[1] in (2,11,12) and small>=.65*max((r-l)*(b-t),(d-a)*(e-c))
            if overlap<(.53 if similar_vehicle else .70)*small:
                continue
            separation=np.hypot((row[7]-other[7])/min(r-l,d-a),(row[8]-other[8])/min(b-t,e-c))
            tolerance=min(.45*(row[12]+other[12]),max(90,.11*min(row[9],other[9]))) if similar_vehicle else max(65,.08*min(row[9],other[9]))
            if separation<.36 and abs(row[9]-other[9])<tolerance:
                break
        else:
            accepted.append(row)
    return accepted

