"""Select small pavement crops from RGB, then verify their class with the COCO detector."""
import numpy as np
from PIL import Image

from .fisheye_pedestrians import level_basis, native_ray

GRID = 288
TILE = 210


def components(mask):
    """Run-length connected components on the sparse chromatic foreground."""
    edges = np.diff(np.pad(mask, ((0, 0), (1, 1))).astype(np.int8), axis=1)
    ys, starts = np.where(edges == 1)
    ends = np.where(edges == -1)[1]
    groups = []
    parent = []
    previous = []
    current = []
    last = -2

    def root(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for y, left, right in zip(ys.tolist(), starts.tolist(), ends.tolist()):
        if y != last:
            previous, current = (current if y == last + 1 else []), []
            last = y
        label = len(groups)
        parent.append(label)
        groups.append((left, y, right, y+1, right-left))
        for lo, hi, other in previous:
            if lo > right:
                break
            if hi >= left:
                parent[root(other)] = root(label)
        current.append((left, right, label))
    stats = {}
    for i, (l, t, r, b, count) in enumerate(groups):
        key = root(i)
        if key not in stats:
            stats[key] = [l,t,r,b,count]
        else:
            a = stats[key]
            a[0],a[2],a[3],a[4] = min(a[0],l),max(a[2],r),b,a[4]+count
    return stats.values()


def tan_pixels(rgb):
    red, green, blue = np.asarray(rgb, dtype=np.int16).transpose(2, 0, 1)
    return (red > 50) & (red-green > 10) & (green-blue > 6) & (red-blue > 24)


def pavement_candidates(atlas, rig, attitude):
    altitude, pitch, roll = attitude
    if not 1.0 < altitude < 22:
        return []
    _,_,down = level_basis(pitch,roll)
    small=np.asarray(atlas.resize((2*GRID,2*GRID),Image.Resampling.BILINEAR),dtype=np.int16)
    candidates=[]
    for cam, m in enumerate(rig['mounts']):
        row,col=divmod(cam,2)
        tile=small[row*GRID:(row+1)*GRID,col*GRID:(col+1)*GRID]
        # The simulator's companion has a tan coat. This only proposes windows;
        # skin, paint and pavement must still pass the full dog classifier.
        warm=tan_pixels(tile)
        axis,up=np.array(m['direction_frd']),np.array(m['image_up_frd'])
        basis=np.array([axis,np.cross(axis,up),up])
        for l,t,r,b,count in components(warm):
            w,h=r-l,b-t
            if count<5 or min(w,h)<2 or max(w,h)>38 or count<.28*w*h:continue
            x,y=(l+r)/2,(t+b)/2
            if np.hypot(2*x/GRID-1,2*y/GRID-1)>.92:continue
            ray=native_ray((x/GRID,y/GRID),basis,rig['hfov_deg'])
            depression=float(ray@down)
            if depression<.16:continue
            distance=(altitude-float(np.asarray(m['offset_frd_m'])@down)-.34)/depression
            extent=max(w,h)*np.deg2rad(rig['hfov_deg'])*distance/GRID
            if distance<1.2 or distance>32 or not .16<extent<1.45:continue
            pad=max(2,round(.6*max(w,h)))
            surround=tile[max(0,t-pad):min(GRID,b+pad),max(0,l-pad):min(GRID,r+pad)]
            sr,sg,sb=surround.transpose(2,0,1)
            pale=(sr>83)&(sg>68)&(sb>48)&(sr-sg<46)&(sg-sb<36)&(sr>=sb-5)
            contrast=float(pale.mean())
            score=1.1*min(contrast,.22)-abs(np.log(extent/.60))*.28+.25*min(1,count/24)+.14*depression
            candidates.append((score,cam,x/GRID,y/GRID,float(distance),ray))
    chosen=[]
    for candidate in sorted(candidates,key=lambda p:-p[0]):
        if any(candidate[1]==p[1] and np.hypot(candidate[2]-p[2],candidate[3]-p[3])<.30/candidate[4] for p in chosen):continue
        chosen.append(candidate)
        if len(chosen)==9:break
    return chosen


def zoom_dogs(detector,atlas,rig,attitude):
    candidates=pavement_candidates(atlas,rig,attitude)
    if not candidates:return []
    sheet=Image.new('RGB',(640,640),(114,114,114))
    side=atlas.width//2
    windows=[]
    for i,(_,cam,x,y,distance,_) in enumerate(candidates):
        cx,cy=x*side,y*side
        half=min(side*.22,max(12.,.36*side/distance))
        l,t,r,b=(max(0,round(cx-half)),max(0,round(cy-half)),min(side,round(cx+half)),min(side,round(cy+half)))
        col,row=cam%2,cam//2
        tile=atlas.crop((col*side+l,row*side+t,col*side+r,row*side+b))
        sheet.paste(tile.resize((TILE,TILE),Image.Resampling.BILINEAR),((i%3)*TILE,(i//3)*TILE))
        windows.append((cam,l,t,r-l,b-t,distance))
    dogs=[]
    for _,kind,quality,l,t,r,b in detector.boxes(sheet,0,32):
        if kind!=14:continue
        col,row=(l+r)//(2*TILE),(t+b)//(2*TILE)
        i=3*row+col
        if col>=3 or row>=3 or i>=len(windows):continue
        l,r=l-col*TILE,r-col*TILE
        t,b=t-row*TILE,b-row*TILE
        if min(l,t)<2 or max(r,b)>TILE-2:continue
        cam, x, y, w, h, distance = windows[i]
        rect = (x+l*w/TILE, y+t*h/TILE, x+r*w/TILE, y+b*h/TILE)
        width, height = rect[2]-rect[0], rect[3]-rect[1]
        extent = max(width, height) * np.deg2rad(rig['hfov_deg']) * distance / side
        if not .28 < extent < 1.4:
            continue
        # A person's diffuse skin or clothing can fill a zoom window beside a
        # walking dog. Verify the proposed coat is on the classified torso.
        mx, my = cam%2*side, cam//2*side
        torso = atlas.crop((round(mx+rect[0]+.25*width), round(my+rect[1]+.25*height),
                           round(mx+rect[2]-.25*width), round(my+rect[3]-.25*height)))
        if min(torso.size) and tan_pixels(torso).mean() >= .38:
            dogs.append([cam, kind, quality, *(round(v*640/side) for v in rect)])
    return dogs
