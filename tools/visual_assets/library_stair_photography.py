"""Bake a registered photograph onto metric treads, including their visibility from the original lens."""

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass
class StoneChart:
    name: str
    front: np.ndarray
    back: np.ndarray

    @property
    def run(self):
        return float(np.median(np.linalg.norm(self.back-self.front, axis=1)))

    def sample(self, u, v):
        """Evaluate the same two triangles as the GLB, including at a curved wing."""
        cell = np.clip(u*(len(self.front)-1), 0, len(self.front)-1)
        index = np.minimum(cell.astype(np.int32), len(self.front)-2)
        f = (cell-index)[..., None]
        t = v[..., None]
        a, right = self.front[index], self.front[index+1]
        down, far = self.back[index], self.back[index+1]
        lower = t <= f
        p = a + np.where(lower, (right-a)*f+(far-right)*t, (far-down)*f+(down-a)*t)
        normal = np.where(lower, np.cross(right-a, far-a), np.cross(far-a, down-a))
        axis = 2 if self.name == "stair riser" else 1
        normal *= np.where(normal[..., axis:axis+1] < 0, -1, 1)
        normal /= np.maximum(1e-8, np.linalg.norm(normal, axis=-1, keepdims=True))
        return p, normal


class StonePhotograph:
    def __init__(self, rgb, eye, rotation, focal, first_row):
        self.rgb, self.eye, self.rotation, self.focal = rgb, eye, rotation, focal
        self.scale = rgb.shape[1]/960
        self.first_row = first_row
        self.depth = np.zeros((640,960), np.float32)

    def project(self, p):
        camera = (p-self.eye) @ self.rotation.T
        return camera[..., :2]/camera[..., 2:]*self.focal+[480,320], camera[..., 2]

    def rasterize(self, charts):
        # A nearer riser can hide a tread even when its projection is inside the photograph.
        for chart in charts:
            for i in range(len(chart.front)-1):
                vertices = np.array([chart.front[i],chart.front[i+1],chart.back[i+1],chart.back[i]])
                screen, z = self.project(vertices)
                for ids in ([0,1,2],[0,2,3]):
                    tri = screen[ids]
                    x0,y0 = np.maximum(0, np.floor(tri.min(0)).astype(int))
                    x1,y1 = np.minimum([959,639], np.ceil(tri.max(0)).astype(int))
                    if x1<x0 or y1<y0:
                        continue
                    a,b,c = tri
                    bx,by = b-a
                    cx,cy = c-a
                    det = bx*cy-by*cx
                    if abs(det)<1e-7:
                        continue
                    yy,xx = np.ogrid[y0:y1+1,x0:x1+1]
                    s = ((xx-a[0])*cy-(yy-a[1])*cx)/det
                    t = (bx*(yy-a[1])-by*(xx-a[0]))/det
                    inv = (1-s-t)/z[ids[0]]+s/z[ids[1]]+t/z[ids[2]]
                    depth = self.depth[y0:y1+1,x0:x1+1]
                    np.maximum(depth, np.where((s>=0)&(t>=0)&(s+t<=1), inv, 0), out=depth)

    def pixels(self, screen):
        x,y = np.moveaxis((screen*self.scale).astype(np.float32), -1, 0)
        return cv2.remap(self.rgb,x,y,cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)

    def weight(self, p, normals, screen, z):
        u,v = np.moveaxis(screen,-1,0)
        border = np.minimum.reduce([u,959-u,v-self.first_row,639-v])
        sight = self.eye-p
        incidence = (normals*sight).sum(-1)/np.maximum(.001,np.linalg.norm(sight,axis=-1))
        # Inverse depth is linear within a projected triangle. Nearest-pixel
        # lookup incorrectly rejects alternating stripes on a grazing tread.
        near = cv2.remap(self.depth,u.astype(np.float32),v.astype(np.float32),cv2.INTER_LINEAR)
        depth_ok = (near==0)|(near*(z-np.maximum(.075,.003*z))<=1)
        return smoothstep(0,10,border)*smoothstep(.018,.085,incidence)*depth_ok


def smoothstep(low,high,values):
    t = np.clip((values-low)/(high-low),0,1)
    return t*t*(3-2*t)


def photo_strip(photo, chart, left, width, t0, t1):
    length = (t1-t0)*chart.run
    w,h = round(width*144), max(16,round(length*144))
    x = left+(np.arange(w)+.5)*width/w
    v = (t0+(np.arange(h)+.5)*(t1-t0)/h)[:,None]
    # The bounding endpoints vary across a curved flight. Choose physical metres
    # on each row so the sample keeps the original stone joints at their scale.
    left_edge = (1-v)*chart.front[0,0]+v*chart.back[0,0]
    right_edge = (1-v)*chart.front[-1,0]+v*chart.back[-1,0]
    u = (x-left_edge)/(right_edge-left_edge)
    pts,normals = chart.sample(u,v)
    screen,z = photo.project(pts)
    if np.quantile(photo.weight(pts,normals,screen,z),.05)<.75:
        raise ValueError("The stone sample is not supported by the registered photograph")
    return photo.pixels(screen), (width,length)


def stone_atlas(rgb,charts,eye,rotation,focal,first_row):
    photo = StonePhotograph(rgb,eye,rotation,focal,first_row)
    photo.rasterize(charts)
    # These strips are on the third course, clear of the tree shadow on the
    # lowest landing. The tread keeps grain and mortar, the riser keeps its lip.
    tread,tread_size = photo_strip(photo,charts[4],-7.6,8.4,.22,.72)
    riser,riser_size = photo_strip(photo,charts[5],-7.6,8.4,.08,.94)
    width,gutter = 4096,4
    heights = [max(16,round(chart.run*83)) for chart in charts]
    total = sum(h+2*gutter for h in heights)
    atlas = np.empty((total,width,3),np.uint8)
    ranges,coverage = [],[]
    offset = 0
    inner = width-2*gutter
    us = (np.arange(inner,dtype=np.float32)+.5)[None,:]/inner
    for i,(chart,h) in enumerate(zip(charts,heights)):
        is_riser = chart.name=="stair riser"
        stone,dimensions = (riser,riser_size) if is_riser else (tread,tread_size)
        support = 0
        for start in range(0,h,48):
            vs = ((np.arange(start,min(h,start+48),dtype=np.float32)+.5)/h)[:,None]
            pts,normals = chart.sample(us,vs)
            screen,z = photo.project(pts)
            weight = photo.weight(pts,normals,screen,z)
            metric_x = (pts[...,0]+(i//2)*.83)/dimensions[0]*stone.shape[1]
            if is_riser:
                metric_y = np.broadcast_to(vs*(stone.shape[0]-1),metric_x.shape)
            else:
                # Keep the grain parallel to the nosing as each stair bends.
                metric_y = np.broadcast_to(vs*chart.run/dimensions[1]*stone.shape[0],metric_x.shape)
            fill = cv2.remap(stone,metric_x.astype(np.float32),metric_y.astype(np.float32),
                             cv2.INTER_LINEAR,borderMode=cv2.BORDER_REFLECT_101)
            observed = photo.pixels(screen)
            patch = (fill+(observed.astype(np.float32)-fill)*weight[...,None]).round().clip(0,255).astype(np.uint8)
            atlas[offset+gutter+start:offset+gutter+start+len(vs),gutter:-gutter] = patch
            support += int((weight>=.99).sum())
        view=atlas[offset:offset+2*gutter+h]
        view[gutter:-gutter,:gutter]=view[gutter:-gutter,gutter:gutter+1]
        view[gutter:-gutter,-gutter:]=view[gutter:-gutter,-gutter-1:-gutter]
        view[:gutter]=view[gutter:gutter+1];view[-gutter:]=view[-gutter-1:-gutter]
        ranges.append((gutter/width,(offset+gutter)/total,1-gutter/width,(offset+gutter+h)/total))
        coverage.append(round(support/(h*inner),5))
        offset+=h+2*gutter
    return atlas,ranges,coverage,tread,tread_size
