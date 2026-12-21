"""Small manufactured parts for a single static KP-2 batch, expressed in aircraft coordinates."""
from __future__ import annotations

from functools import lru_cache

import numpy as np

from kp2_finish_mesh import unit


@lru_cache(maxsize=128)
def _colour(hex_value):
    c = np.array(list(bytes.fromhex(hex_value)), dtype=float)/255
    return np.r_[np.round(65535*((c+.055)/1.055)**2.4), 65535].astype(np.uint16)


@lru_cache(maxsize=64)
def _circle(n):
    a = np.arange(n)*2*np.pi/n
    return np.stack([np.cos(a), np.sin(a)], axis=1)


@lru_cache(maxsize=128)
def _strip(h, n, ring=True):
    a = np.arange(n*(h-1)).reshape(h-1, n)
    b = np.roll(a,-1,axis=1)
    if not ring:
        a, b = a[:,:-1], b[:,:-1]
    return np.stack([a,b,a+n,b,b+n,a+n],axis=-1).reshape(-1,3)


def _basis(axis):
    x = unit(np.cross(axis, np.eye(3)[np.argmin(np.abs(axis))]))
    return x, unit(np.cross(axis,x))


class Trim:
    """Rivets, weather seals, rings, bezels and stitched piping. No extra draw per part."""
    def __init__(self, *, surface=7):
        self.surface = surface
        self.vertices = []
        self.normal = []
        self.colours = []
        self.finish = []
        self.tris = []
        self.count = 0

    def patch(self, points, normals, triangles, color, metal=0.):
        p = np.asarray(points).reshape(-1,3)
        n = unit(np.broadcast_to(normals, np.shape(points)).reshape(-1,3))
        f = np.asarray(triangles).reshape(-1,3)
        self.tris.append(f + self.count)
        self.vertices.append(p)
        self.normal.append(n)
        self.colours.append(np.broadcast_to(_colour(color),(len(p),4)))
        self.finish.append(np.broadcast_to((-self.surface, metal),(len(p),2)))
        self.count += len(p)

    def cap(self, ring, axis, color, metal=0.):
        u = np.arange(len(ring))
        triangles = np.stack([np.full(len(u),len(u)),u,np.roll(u,-1)],axis=1)
        self.patch(np.vstack([ring,ring.mean(axis=0)]),axis,triangles,color,metal)

    def tube(self, path, radius, color, metal=0., *, n=10, caps=True, loop=False):
        """Parallel transport the section through bends. No duplicated end at a closed seam."""
        path = np.asarray(path,float)
        if len(path)<2:
            return
        delta = np.diff(path, axis=0)
        if np.any(np.linalg.norm(delta, axis=1)<1.e-8):
            raise ValueError("Repeated point on trim rail")
        if loop:
            tangent = unit(np.roll(path,-1,axis=0)-np.roll(path,1,axis=0))
        else:
            tangent = unit(np.vstack([delta[0],unit(delta[:-1])+unit(delta[1:]),delta[-1]]))
        right = [_basis(tangent[0])[0]]
        for axis in tangent[1:]:
            r = right[-1] - axis*np.dot(right[-1],axis)
            right.append(unit(r) if np.dot(r,r) > 1.e-9 else _basis(axis)[0])
        matrix = np.stack([right,np.cross(tangent,right)],axis=1)
        radial = _circle(n) @ matrix
        profile = np.broadcast_to(radius,(len(path),))
        positions = path[:,None,:]+radial*profile[:,None,None]
        if loop:
            positions = np.concatenate([positions,positions[:1]])
            radial = np.concatenate([radial,radial[:1]])
        self.patch(positions,radial,_strip(len(positions),n),color,metal)
        if caps and not loop:
            self.cap(positions[0],-tangent[0],color,metal)
            self.cap(positions[-1],tangent[-1],color,metal)

    def plate(self, centre, horizontal, vertical, width, height, depth, bevel, color, metal=0., *, steps=3):
        """Rounded perimeter with a small highlight bevel and planar front and back."""
        c = np.asarray(centre)
        a, b = unit(horizontal), unit(vertical)
        out = unit(np.cross(a,b))
        if abs(a@b)>.01 or min(width,height,depth,bevel)<=0:
            raise ValueError('Bad trim plate frame')
        r = min(bevel, .48*min(width,height))
        chamfer = min(.29*depth,r*.48)
        t = (np.arange(4)[:,None]+np.linspace(0.,1.,steps+1))*np.pi*.5
        normal = np.cos(t.ravel())[:,None]*a+np.sin(t.ravel())[:,None]*b
        signs = np.repeat([[1,1],[-1,1],[-1,-1],[1,-1]],steps+1,axis=0)
        core = c+signs[:,0:1]*(width*.5-r)*a+signs[:,1:]*(height*.5-r)*b
        outline = core+r*normal
        rows = [outline-depth*.5*out,outline+(depth*.5-chamfer)*out,
                outline+.5*depth*out-normal*chamfer]
        self.patch(rows,[normal,normal,unit(.43*normal+out)],_strip(3,len(outline)),color,metal)
        self.cap(rows[0],-out,color,metal)
        self.cap(rows[-1],out,color,metal)

    def head(self, centre, normal, size=.002, *, color="888e94", socket=True):
        """A countersunk fastener with an inset, dark drive recess."""
        axis = unit(normal)
        u,v = _basis(axis)
        ring = _circle(10)@np.stack([u,v])
        c = np.asarray(centre)
        base = c+size*ring
        face = c+size*(.84*ring+.19*axis)
        self.patch([base,face],[unit(ring+.48*axis),unit(ring+1.6*axis)],
                   _strip(2,len(ring)),color,.80)
        self.cap(face,axis,color,.68)
        if socket:
            self.cap(c+size*(.325*(_circle(6)@np.stack([u,v]))+.227*axis),axis,"24282b")

    def arrays(self):
        p = np.concatenate(self.vertices).astype(np.float32)
        normals = np.concatenate(self.normal).astype(np.float32)
        labels = np.concatenate(self.finish).astype(np.float32)
        tri = np.concatenate(self.tris)
        a,b,c = p[tri].swapaxes(0,1)
        dot = (np.cross(b-a,c-a)*normals[tri].mean(axis=1)).sum(axis=1)
        tri[dot<0] = tri[dot<0,::-1]
        tri = tri[np.abs(dot)>1.e-12]
        if not len(tri) or np.min(np.linalg.norm(normals,axis=1))<.999:
            raise ValueError("Empty or singular trim section")
        uv = np.c_[p[:,0]+.413*p[:,2],p[:,1]+.23*p[:,2]].astype(np.float32)
        return dict(POSITION=p, NORMAL=normals, COLOR_0=np.concatenate(self.colours),
                    TEXCOORD_0=uv, TEXCOORD_1=labels), tri

    def attach(self, scene, name):
        attrs, tri = self.arrays()
        if scene.select(name):
            target = scene.one(name, name)
            if target.instances != 1 or not np.allclose(target.frame, np.eye(4)):
                raise ValueError("Unexpected transform on precision trim")
            target.cols, target.faces = attrs, tri
            target.normalized = {"COLOR_0"}
        else:
            scene.add_trim(name, attrs, tri)
        return len(tri)

    def fit(self, target, *, replace=False):
        """Bake static details into an existing articulated draw, in its own frame."""
        if target.instances != 1:
            raise ValueError("Cannot place moving detail in a shared mesh")
        attrs, tri = self.arrays()
        w = target.frame
        attrs["POSITION"] = ((attrs["POSITION"]-w[:3,3])@np.linalg.inv(w[:3,:3]).T).astype(np.float32)
        attrs["NORMAL"] = unit(attrs["NORMAL"]@w[:3,:3]).astype(np.float32)
        if replace:
            target.cols, target.faces = attrs, tri
            target.normalized = {"COLOR_0"}
            return
        if 'TEXCOORD_1' not in target.cols or self.surface != 28:
            raise ValueError("Expected labelled support for articulated trim")
        # The previous hardware has its own tag. Rebuilding the tool on a
        # published model cannot keep appending duplicate rivets to that part.
        keep = target.cols["TEXCOORD_1"][:,0] != -self.surface
        index = np.cumsum(keep)-1
        original = index[target.faces[keep[target.faces].all(axis=1)]]
        target.faces = np.vstack([original,tri+keep.sum()])
        if 'COLOR_0' not in target.cols:
            target.normalized.add('COLOR_0')
            target.cols['COLOR_0'] = np.full((len(keep),4),65535,dtype=np.uint16)
        for name, old in target.cols.items():
            values = attrs[name]
            if name=='COLOR_0' and values.dtype != old.dtype:
                if old.dtype != np.float32:
                    raise ValueError("Unsupported articulated paint format")
                values = values.astype(np.float32)/65535.
            if name=='COLOR_0' and old.shape[1]==3:
                values=values[:,:3]
            target.cols[name] = np.concatenate((old[keep],values))
