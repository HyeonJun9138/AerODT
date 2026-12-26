"""Small GLB builder for the lab family. glTF +X nose, +Y up, +Z right. Metres.

Every renderer receives exactly the same airframe, articulated nacelles and lettering.
Meshes share materials and indexed geometry within a rigid part. No file input from users.
"""
from io import BytesIO
import json
import math
import os
from pathlib import Path
import struct
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from .packages.electric_lab.design import geometry
from .electric_finishes import donor_paint, pack_finishes, split_glass


def _lettering(name):
    image = Image.new("RGBA",(1024,160))
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default()
    for source in (Path(os.environ.get("WINDIR","C:/Windows"))/"Fonts/malgunbd.ttf",
                   "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc","DejaVuSans-Bold.ttf"):
        try:
            font = ImageFont.truetype(str(source),117)
            break
        except OSError:
            continue
    box = draw.textbbox((0,0),name,font=font)
    if box[2]-box[0]>1000 and hasattr(font,"font_variant"):
        font=font.font_variant(size=max(22,int(117*1000/(box[2]-box[0]))))
        box=draw.textbbox((0,0),name,font=font)
    draw.text(((1024-box[2]-box[0])/2,(160-box[3]-box[1])/2),name,font=font,fill="white")
    out=BytesIO()
    image.save(out,format="PNG")
    return out.getvalue()


def _color(code):
    return [(v/255)**2.2 for v in bytes.fromhex(code.lstrip("#"))]


def _rasterize(xy, depth, shades, size):
    """Barycentric depth at pixel centres keeps thin glass and livery on the skin.

    The wings, cockpit trim and body overlap. Ordering by face centres would
    alternately show their long narrow triangles through the surface in front.
    Work in small bounded batches, including for unusual aspect ratios.
    """
    width, height = size
    buffer = np.full(width*height, -np.inf, np.float32)
    pixels = np.zeros((width*height, 4), np.uint8)
    xy = xy.astype(np.float32)
    depth = depth.astype(np.float32)
    start = np.maximum(0, np.ceil(xy.min(axis=1))).astype(np.int32)
    stop = np.minimum([width-1,height-1], np.floor(xy.max(axis=1))).astype(np.int32)
    extent = np.maximum(0,stop-start+1)
    edges = xy[:,1:] - xy[:,:1]
    det = edges[:,0,0]*edges[:,1,1]-edges[:,1,0]*edges[:,0,1]
    counts = np.where(np.abs(det)<1.e-7, 0, extent[:,0]*extent[:,1])
    ends = np.cumsum(counts)
    for offset in range(0,int(ends[-1]),80000):
        samples = np.arange(offset, min(offset+80000,ends[-1]))
        ix = np.searchsorted(ends, samples, side="right")
        local = samples-ends[ix]+counts[ix]
        x = start[ix,0]+local%extent[ix,0]
        y = start[ix,1]+local//extent[ix,0]
        dx,dy = x-xy[ix,0,0], y-xy[ix,0,1]
        u = (dx*edges[ix,1,1]-dy*edges[ix,1,0])/det[ix]
        v = (dy*edges[ix,0,0]-dx*edges[ix,0,1])/det[ix]
        inside = (u>=-1.e-5)&(v>=-1.e-5)&(u+v<=1.00001)
        screen = (y*width+x)[inside]
        f = ix[inside]
        u,v = u[inside],v[inside]
        z = ((1-u-v)*depth[f,0]+u*depth[f,1]+v*depth[f,2]).astype(np.float32)
        np.maximum.at(buffer, screen, z)
        near = z>=buffer[screen]
        visible = screen[near]
        pixels[visible,:3] = shades[f[near]]
        pixels[visible,3] = 255
    return Image.fromarray(pixels.reshape(height,width,4))


class Shape:
    def __init__(self, d):
        self.d = d
        self.g = geometry(d)
        self.parts = []
        self.finishes = {}
        self.nodes = []
        self.parent = self.node("Airframe")
        self.paints = {
            "shell":(d["skin"],.25,.28),"trim":(d["accent"],.42,.24),"stripe":("#84cce4",.36,.22),
            "dark":("#1c2a37",.33,.38),"rim":("#778698",.77,.24),"cap":("#c7d2d8",.60,.31),
            "panel_line":("#43586a",.29,.43),"bezel":("#8297a9",.62,.23),
            "canopy":("#24465b",.47,.15),"rubber":("#181d22",.05,.79),"stencil":("#f9fbfd",.1,.48),
            "tip":("#efa543",.41,.33),"red":("#ff322c",.2,.3),"green":("#32fbb3",.2,.3)}
        if d.get("shell") or not (self.g["wing"] or d["seats"]):
            from .electric_airframes import assemble_library
            assemble_library(self)
        else:
            self.assemble()

    def node(self,name,parent=None,xyz=(0,0,0),rotation=None):
        i = len(self.nodes)
        node=dict(name=name,translation=list(xyz))
        if rotation is not None:
            node["rotation"]=rotation
        if parent is not None:
            self.nodes[parent].setdefault("children",[]).append(i)
        self.nodes.append(node)
        return i

    def sheet(self,xyz,paint,*,uv=None,flip=False):
        xyz=np.asarray(xyz,float)
        nr,nc,_=xyz.shape
        i=(np.arange(nr-1)[:,None]*nc+np.arange(nc-1)).ravel()
        faces=np.stack([i,i+nc,i+1,i+1,i+nc,i+nc+1],axis=1).reshape(-1,3)
        if flip:
            faces=faces[:,::-1]
        vertices=xyz.reshape(-1,3)
        du,dv=np.gradient(xyz,axis=(0,1))
        normals=np.cross(du,dv).reshape(-1,3)
        normals*=(-1 if flip else 1)/np.maximum(np.linalg.norm(normals,axis=1,keepdims=True),1e-12)
        self.parts.append((self.parent,paint,vertices,normals,faces,uv))

    def tube(self,a,b,r,paint,r2=None,n=12):
        a,b=np.array(a),np.array(b)
        direction=b-a
        length=np.linalg.norm(direction)
        if length<1.e-9:
            return
        direction=direction/length
        u=np.cross(direction,[0,1,0] if abs(direction[1])<.9 else [1,0,0])
        u/=np.linalg.norm(u)
        v=np.cross(direction,u)
        t=np.linspace(0,2*math.pi,n+1)[:,None]
        disk=np.cos(t)*u+np.sin(t)*v
        r2=r if r2 is None else r2
        self.sheet([a+disk*r*.001,a+disk*r,b+disk*r2,b+disk*r2*.001],paint,flip=True)

    def pod(self,center,scales,paint,n=16):
        t=np.linspace(0,2*math.pi,n+1)[None,:]
        a=np.linspace(-1.569,1.569,11)[:,None]
        sphere=np.stack(np.broadcast_arrays(np.cos(a)*np.cos(t),np.sin(a),np.cos(a)*np.sin(t)),axis=-1)
        self.sheet(sphere*scales+center,paint)

    def wing(self,x,y,span,mean,sweep,side,angle,dihedral=0.,vertical=False):
        # Tapered, cambered airfoil with a swept quarter chord.
        t=np.linspace(0,2*math.pi,65)
        u=(1-np.cos(t))/2
        thickness=.60*(.2969*np.sqrt(u)-.126*u-.3516*u*u+.2843*u**3-.1036*u**4)*np.sign(np.sin(t))
        camber=np.where(u<.4,.02/.4**2*(.8*u-u*u),.02/.6**2*(.2+.8*u-u*u))
        shape=(camber if self.nodes[self.parent]["name"]=="MainWing" else 0.)+thickness
        def section(f,arc=u,ordinate=shape,offset=0.):
            chord=mean*(1.28-.56*f)
            dx=-f*span*math.tan(math.radians(sweep))+chord*(.25-arc)
            h=chord*(ordinate+offset+(.25-arc)*math.sin(math.radians(angle)))+f*span*math.tan(math.radians(dihedral))
            z=np.full_like(dx,f*span*side)
            return np.stack([x+dx,y+(z if vertical else h),h if vertical else z],axis=1)
        for start,end,paint in ((0,.87,"shell"),(.87,.89,"stripe"),(.89,1,"trim")):
            self.sheet([section(f) for f in np.linspace(start,end,1+math.ceil((end-start)*18))],paint,flip=(side==1) != vertical)
        # Control-surface gaps follow the same camber and incidence as the
        # loft. The narrow strips are omitted from aerodynamic contour cuts.
        main=self.nodes[self.parent]["name"]=="MainWing"
        groups=[(.13,.52,.72),(.54,.91,.76)] if main else [(.12,.92,.68)]
        for sign in (1,-1):
            cu,cy=(u[:33],shape[:33]) if sign==1 else (u[32:][::-1],shape[32:][::-1])
            for a,b,hinge in groups:
                def seam(stations,points):
                    self.sheet([section(r,points,np.interp(points,cu,cy),.0019*sign)
                                for r in stations],"panel_line",flip=(side*sign>0)!=vertical)
                seam(np.linspace(a,b,13),np.array([hinge,hinge+.004]))
                for s in (a,b):
                    seam([s,s+.0013],np.linspace(hinge,.997,9))
        tip=section(1.)
        self.sheet([tip,tip.mean(axis=0)+(tip-tip.mean(axis=0))*.001],"trim",flip=(side==1) != vertical)

    def assemble(self):
        from .electric_components import cabin, cross_beam, drive, utility, wing_boom
        g,d=self.g,self.d
        l,h=d["length_m"],g["height_m"]
        b,s=d["span_m"],d["area_m2"]
        if g["wing"]:
            main=self.node("MainWing",0)
            tail=self.node("Tail",0)
            hs=math.sqrt(s*d["tail_ratio"]*4.1)
            vs=math.sqrt(s*d["fin_ratio"]*1.5)
            hx,hy=-.39*l,.21*h
            if g["tilt_count"]==8:
                # The inboard aft pair sweeps through a low stabilizer.
                # Seat the T-tail on the quarter chord of the swept fin.
                hx=-.32*l-.98*vs*math.tan(math.radians(24.))
                hy=.15*h+.98*vs
            for side in (-1,1):
                self.parent=main
                self.wing(g["wing_x_m"],g["wing_z_m"],b/2,s/b,d["sweep_deg"],side,
                          d["incidence_deg"],d["dihedral_deg"])
                self.parent=tail
                self.wing(hx,hy,hs/2,hs/4.1,8.,side,0.)
                y=g["wing_z_m"]+b/2*math.tan(math.radians(d["dihedral_deg"]))
                x=g["wing_x_m"]-b/2*math.tan(math.radians(d["sweep_deg"]))
                self.pod((x,y,side*b/2),(.055*s/b,.019*s/b,.018*s/b),"green" if side==1 else "red")
            self.wing(-.32*l,.15*h,vs,vs/1.5,24.,1,0.,vertical=True)
        if d["seats"]:
            cabin(self)
        else:
            utility(self)
        self.parent=self.node("Mounts",0)
        stations={}
        for m in g["motors"]:
            if m["pusher"]:
                r=min(.13*d["width_m"],.071*d["diameter_m"])
                self.tube((-.39*l,.184*h,0.),(m["x"],m["z"],0.),r,"shell",.73*r,n=32)
            elif g["wing"]:
                stations.setdefault(m["y"],[]).append(m)
            else:
                cross_beam(self,m)
        for motors in stations.values():
            wing_boom(self,motors)
        for i,m in enumerate(g["motors"]):
            drive(self,i,m)

    def glb(self):
        parts,paints=split_glass(self)
        buf=bytearray()
        views,accessors,meshes,materials=[],[],[],[]
        def view(raw):
            while len(buf)%4:
                buf.append(0)
            views.append(dict(buffer=0,byteOffset=len(buf),byteLength=len(raw)))
            buf.extend(raw)
            return len(views)-1
        def accessor(a,kind,indices=False):
            small = indices and np.max(a)<65535
            data=np.asarray(a,dtype=("<u2" if small else "<u4") if indices else "<f4")
            item=dict(bufferView=view(data.tobytes()),componentType=(5123 if small else 5125) if indices else 5126,
                      count=len(data),type=kind)
            if kind=="VEC3":
                item.update(min=data.min(axis=0).tolist(),max=data.max(axis=0).tolist())
            accessors.append(item)
            return len(accessors)-1
        for name,(color,metal,roughness) in paints.items():
            mat=dict(baseColorFactor=_color(color)+[1.],metallicFactor=metal,roughnessFactor=roughness)
            material=dict(name=name,pbrMetallicRoughness=mat,doubleSided=True)
            if name in ("green","red"):
                material["emissiveFactor"]=_color(color)
            if name=="stencil":
                mat["baseColorTexture"]={"index":0}
                material.update(alphaMode="MASK",alphaCutoff=.32)
            materials.append(material)
        batches={}
        for node,paint,pos,norm,faces,uv in parts:
            batches.setdefault(node,{}).setdefault(paint,[]).append((pos,norm,faces,uv))
        for node,groups in batches.items():
            primitives=[]
            for paint,parts in groups.items():
                pos,norm,indices,uv=zip(*parts)
                offsets=np.cumsum([0]+[len(p) for p in pos])
                index=np.concatenate([f+i for f,i in zip(indices,offsets)]).ravel()
                attr=dict(POSITION=accessor(np.vstack(pos),"VEC3"),NORMAL=accessor(np.vstack(norm),"VEC3"))
                if donor_paint(paint) in self.finishes or uv[0] is not None:
                    # Fill only generated wing and cut panels sharing the donor's paint.
                    mapped = [u if u is not None else p[:,(0,2)] for p,u in zip(pos,uv)]
                    attr["TEXCOORD_0"]=accessor(np.vstack([a[:,:2] for a in mapped]),"VEC2")
                    if any(a.shape[1]>2 for a in mapped):
                        rgb=np.vstack([a[:,2:] if a.shape[1]>2 else np.ones((len(a),3)) for a in mapped])
                        attr["COLOR_0"]=accessor(rgb,"VEC3")
                primitives.append(dict(attributes=attr,indices=accessor(index,"SCALAR",True),material=list(paints).index(paint)))
            self.nodes[node]["mesh"]=len(meshes)
            meshes.append(dict(primitives=primitives))
        png=view(_lettering(self.d["name"]))
        meta=dict(asset={"version":"2.0","generator":"AeroDT Flight Lab"},scenes=[dict(nodes=[0])],scene=0,
                  nodes=self.nodes,materials=materials,meshes=meshes,accessors=accessors,bufferViews=views,
                  buffers=[dict(byteLength=len(buf))],images=[dict(bufferView=png,mimeType="image/png")],
                  textures=[dict(source=0)])
        pack_finishes(self,materials,view,meta)
        meta["buffers"][0]["byteLength"]=len(buf)
        table=json.dumps(meta,separators=(",",":"),allow_nan=False).encode()
        table+=b" "*(-len(table)%4)
        buf.extend(b"\0"*(-len(buf)%4))
        return (struct.pack("<4sIII4s",b"glTF",2,28+len(table)+len(buf),len(table),b"JSON")+table+
                struct.pack("<I4s",len(buf),b"BIN\0")+buf)

    def thumbnail(self):
        # Orthographic software rendering of this mesh, including real motor positions.
        eye=np.array([.79,.47,-1.])
        eye/=np.linalg.norm(eye)
        right=np.cross([0.,1.,0.],eye)
        right/=np.linalg.norm(right)
        basis=np.column_stack([right,np.cross(right,eye),eye])
        triangles,colors=[],[]
        transforms=[]
        for i,node in enumerate(self.nodes):
            m=np.eye(4)
            if "rotation" in node:
                m[:3,:3]=[[0,1,0],[-1,0,0],[0,0,1]]
            m[:3,3]=node["translation"]
            if i:
                parent=next(j for j,n in enumerate(self.nodes) if i in n.get("children",[]))
                m=transforms[parent]@m
            transforms.append(m)
        for n,paint,v,norm,f,_ in self.parts:
            if paint=="stencil":
                continue
            tr=transforms[n]
            points=(v@tr[:3,:3].T+tr[:3,3])@basis
            triangles.append(points[f])
            light=(norm@tr[:3,:3].T)@np.array([.34,.83,-.42])
            lit=np.clip(.74+.32*light[f].mean(axis=1),.48,1.15)
            colors.append(lit[:,None]*np.array(list(bytes.fromhex(self.paints[paint][0][1:]))))
        tris=np.vstack(triangles)
        color=np.clip(np.vstack(colors),0,255).astype(np.uint8)
        xy=tris[:,:,:2]
        low=xy.min(axis=(0,1))
        high=xy.max(axis=(0,1))
        scale=min(np.array([610.,356.])/(high-low))
        pix=(xy-(low+high)/2)*scale+[320,190]
        image=_rasterize(pix,tris[:,:,2],color,(640,380))
        out=BytesIO()
        image.resize((320,190),Image.Resampling.LANCZOS).save(out,format="PNG")
        return out.getvalue()

