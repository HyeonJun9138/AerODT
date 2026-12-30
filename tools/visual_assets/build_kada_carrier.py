"""Build the KADA low-deck skid carrier. Metres, +X front, +Y up, +Z right.

A simulation concept with a front bridge, two side drives and four moving saddles.
Run this file with Python to rebuild the stock glTF, no external models or textures.

The colours lie side by side in three small pictures and every corner points at its own: a part is then drawn at
once, however many colours it has. With one material per colour a carrier took 45 draw commands, it takes 8.
"""
import json
import math
from pathlib import Path
import struct
import zlib

OUTPUT = Path(__file__).resolve().parents[2] / 'visualization/web/kada_skid_carrier.glb'
COLORS = {
    'porcelain': ('e3e8eb', .21, .38), 'panel': ('bac5cc', .38, .48),
    'basalt': ('202b34', .5, .39), 'rubber': ('12191d', .03, .84),
    'tread': ('303e47', .16, .76), 'alloy': ('86949d', .82, .33),
    'piston': ('bbc9d5', .91, .17), 'teal': ('007d94', .38, .32),
    'yellow': ('ffc024', .11, .41), 'stop': ('de3725', .12, .52),
    'lamp': ('ffab1d', .13, .22), 'sensor': ('0c2533', .28, .16),
    'shade': ('121b21', 0., 1.), 'contact': ('080c10',0.,1.),
    'running': ('8effff', .13, .27)
}


GROUND = {'shade': .19, 'contact': .33}   # drawn through, under the carrier
GLOWS = ('lamp', 'running')
PALETTE = 16


def png(pixels, channels):
    # One row of texels.
    def chunk(kind, data):
        return struct.pack('>I', len(data))+kind+data+struct.pack('>I', zlib.crc32(kind+data))
    row = b'\0'+b''.join(bytes(p) for p in pixels)
    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>2I5B', len(pixels), 1, 8, {3: 2, 4: 6}[channels], 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(row, 9))+chunk(b'IEND', b''))


def palette():
    colours, surfaces, glows = [], [], []
    for name, (color, metal, rough) in COLORS.items():
        rgb = [int(color[k:k+2], 16) for k in (0, 2, 4)]
        colours.append(rgb+[round(255*GROUND.get(name, 1.))])
        surfaces.append([0, round(255*rough), round(255*metal)])
        glows.append(rgb if name in GLOWS else [0, 0, 0])
    for row in (colours, surfaces, glows):
        row.extend([row[-1]]*(PALETTE-len(row)))
    return png(colours, 4), png(surfaces, 3), png(glows, 3)


def material(name):
    result = dict(name=name, pbrMetallicRoughness=dict(baseColorTexture=dict(index=0),
                  metallicRoughnessTexture=dict(index=1)))
    if name == 'ground':
        result['alphaMode'] = 'BLEND'
    else:
        result.update(emissiveTexture=dict(index=2), emissiveFactor=[1., 1., 1.])
    return result


class Mesh:
    def __init__(self):
        self.parts = {}

    def face(self, color, points):
        a,b,c = points[:3]
        u = [x-y for x,y in zip(b,a)]
        v = [x-y for x,y in zip(c,a)]
        n = [u[i-2]*v[i-1]-u[i-1]*v[i-2] for i in range(3)]
        length = math.hypot(*n)
        n = [x/length for x in n]
        vertices, normals, indices = self.parts.setdefault(color, ([],[],[]))
        start = len(vertices)
        vertices.extend(points)
        normals.extend([n]*len(points))
        for i in range(1,len(points)-1):
            indices.extend((start,start+i,start+i+1))

    def prism(self, color, axis, center, length, shape):
        # Cross section is counter-clockwise along the two cyclic axes.
        def ring(end):
            return [tuple(center[k]+(end*length*.5, a, b)[(k-axis)%3] for k in range(3)) for a,b in shape]
        lo, hi = ring(-1), ring(1)
        self.face(color, lo[::-1])
        self.face(color, hi)
        for i in range(len(shape)):
            self.face(color, [lo[i-1],lo[i],hi[i],hi[i-1]])

    def box(self, color, x, y, z, length, height, width, bevel=0):
        a, b = width/2, length/2
        r = min(bevel, min(a,b)*.85)
        shape = [(-a,-b),(a,-b),(a,b),(-a,b)] if not r else [
            (-a+r,-b),(a-r,-b),(a,-b+r),(a,b-r),(a-r,b),(-a+r,b),(-a,b-r),(-a,-b+r)]
        self.prism(color,1,(x,y,z),height,shape)

    def round(self, color, center, radius, length, axis=1, sides=16):
        self.prism(color,axis,center,length,[(radius*math.cos(i*math.tau/sides),
                    radius*math.sin(i*math.tau/sides)) for i in range(sides)])

    def stripe(self, color, p, q, z, width):
        x, y = p
        a, b = q
        scale = .5*width/math.hypot(a-x,b-y)
        u,v = (y-b)*scale,(a-x)*scale
        self.prism(color,2,(0.,0.,z),.004,[(x-u,y-v),(a-u,b-v),(a+u,b+v),(x+u,y+v)])


def kada(mesh, side):
    glyphs = {
        'K': [((0,0),(0,1)),((0,.42),(.74,1)),((.25,.61),(.75,0))],
        'A': [((0,0),(.39,1)),((.39,1),(.78,0)),((.14,.34),(.65,.34))],
        'D': [((0,0),(0,1)),((0,1),(.5,1)),((.5,1),(.74,.76)),((.74,.76),(.74,.24)),
              ((.74,.24),(.5,0)),((.5,0),(0,0))]
    }
    for i,letter in enumerate('KADA'):
        def pos(x,y):
            return ((i+x+.12*y-1.9)*.155*side,.322+y*.155)
        for a,b in glyphs[letter]:
            mesh.stripe('basalt',pos(*a),pos(*b),1.689*side,.026)
    for i in range(3):
        x = (-.56+.052*i)*side
        mesh.stripe('teal',(x,.32),(x+.078*side,.48),1.689*side,.038)


def frame():
    m = Mesh()
    # A soft contact patch at the tyre plane, drawn without a scene-wide shadow map.
    for slot, y, stretch in (('shade',.003,.12),('contact',.005,0.)):
        for side in (-1,1):
            z = side*1.398
            dx, dz = 2.48+stretch, .32+stretch
            m.face(slot,[(-dx,y,z-dz),(-dx,y,z+dz),(dx,y,z+dz),(dx,y,z-dz)])
        m.face(slot,[(2.-stretch,y,-1.1),(2.-stretch,y,1.1),(2.62+stretch,y,1.1),(2.62+stretch,y,-1.1)])
    # A low front bridge keeps both rail entrances clear. Reach the airframe from either end.
    m.box('basalt',2.30,.214,0,.54,.292,3.13,.085)
    m.box('porcelain',2.31,.415,0,.536,.21,3.09,.084)
    m.box('tread',2.304,.53,0,.49,.025,2.32,.053)
    m.box('teal',2.584,.335,0,.012,.048,2.7)
    m.box('rubber',2.587,.15,0,.025,.13,2.48)
    m.box('sensor',2.596,.427,0,.037,.125,.48,.018)
    for z in (-.145,0,.145):
        m.round('alloy',(2.62,.424,z),.043,.014,0)
        m.round('sensor',(2.63,.424,z),.031,.014,0)
    for side in (-1,1):
        z = side*1.398
        m.box('basalt',0,.248,z,4.84,.28,.55,.098)
        m.box('rubber',-.02,.169,side*1.655,4.49,.128,.053,.018)
        m.box('porcelain',0,.407,z,4.804,.302,.568,.102)
        m.box('teal',0,.277,z,4.78,.035,.575,.092)
        m.box('tread',0,.56,z,4.67,.028,.493,.063)
        m.box('porcelain',0,.402,side*1.684,1.36,.237,.006)
        kada(m,side)
        for sign in (-1,1):
            x = sign*1.86
            m.box('basalt',x,.155,z,.686,.168,.593,.067)
            m.box('rubber',sign*2.41,.273,z,.09,.245,.38,.033)
            m.box('running',sign*2.46,.315,z,.015,.047,.31)
            m.box('basalt',sign*2.17,.417,side*1.688,.276,.125,.023)
            m.box('lamp',sign*2.18,.42,side*1.702,.164,.052,.016)
            m.box('basalt',sign*1.59,.42,side*1.686,.58,.158,.016)
            for j in range(8):
                xx=sign*1.59-.219+j*.062
                m.stripe('yellow',(xx-.026,.351),(xx+.026,.489),side*1.698,.037)
            m.box('panel',sign*.97,.422,side*1.686,.468,.207,.013)
            for j in range(7):
                m.box('basalt',sign*.97-.153+j*.051,.42,side*1.696,.024,.115,.014)
            # Corner ranging head, mushroom stop and running light.
            m.round('basalt',(sign*2.156,.605,z),.105,.068)
            m.round('sensor',(sign*2.156,.659,z),.091,.045)
            m.round('lamp',(sign*2.156,.69,z),.08,.021)
            m.round('yellow',(sign*1.892,.585,z),.072,.024)
            m.round('stop',(sign*1.892,.623,z),.054,.056)
            for k in range(3):
                xx=sign*(.378+k*.518)
                m.box('panel',xx,.577,z,.495,.017,.426,.03)
                m.box('basalt',xx,.589,z,.153,.012,.041,.009)
                for dx in (-.19,.19):
                    for dz in (-.172,.172):
                        m.round('alloy',(xx+dx,.589,z+dz),.011,.014,1,6)
            for xx in (sign*.85,sign*1.34):
                m.box('basalt',xx,.291,side*1.115,.102,.42,.086,.012)
                m.round('piston',(xx,.276,side*1.055),.026,.408)
        m.box('rubber',0,.577,z,.219,.025,.42,.036)
        for i in range(10):
            m.box('alloy',2.304,.549,side*(.11+.095*i),.347,.014,.025)
    return m


def saddle(side):
    m = Mesh()
    # Two electrically driven fork shoes on a guided lift carriage, per side.
    for x in (-1.02,1.02):
        m.box('alloy',x,.122,1.254*side,.54,.208,.144,.035)
        m.box('yellow',x,.078,1.166*side,.47,.134,.147,.024)
        m.box('basalt',x,.014,1.072*side,.469,.02,.297,.04)
        m.box('tread',x,.027,.984*side,.416,.012,.125,.023)
        m.box('alloy',x,.237,1.232*side,.432,.046,.141,.011)
        for dx in (-.155,.155):
            m.round('piston',(x+dx,.179,side*1.146),.027,.054,2,8)
    return m


def wheel():
    m = Mesh()
    m.round('rubber',(0,0,0),.157,.235,2,28)
    for s in (-1,1):
        m.round('tread',(0,0,s*.111),.151,.036,2,28)
        m.round('alloy',(0,0,s*.135),.103,.018,2,24)
        m.round('basalt',(0,0,s*.149),.068,.023,2)
        for i in range(6):
            a = math.tau*i/6
            m.round('piston',(.083*math.cos(a),.083*math.sin(a),s*.149),.009,.014,2,6)
    return m


def build():
    doc = dict(asset=dict(version='2.0',generator='AeroDT KADA ground handling'),scene=0,
               scenes=[dict(nodes=[])],nodes=[],meshes=[],bufferViews=[],accessors=[],
               materials=[material(c) for c in ('carrier', 'ground')], images=[], textures=[],
               samplers=[dict(magFilter=9728, minFilter=9728, wrapS=33071, wrapT=33071)])
    blob = bytearray()
    def accessor(data, index=False, texel=False):
        blob.extend(bytes(-len(blob)%4))
        start = len(blob)
        if index:
            assert max(data) < 65535
            blob.extend(struct.pack('<'+'H'*len(data),*data))
        elif texel:
            for i in data:
                blob.extend(struct.pack('<2H',round(65535*(i+.5)/PALETTE),32767))
        else:
            for xyz in data:
                blob.extend(struct.pack('<3f',*xyz))
        doc['bufferViews'].append(dict(buffer=0,byteOffset=start,byteLength=len(blob)-start,
                                       target=34963 if index else 34962))
        a = dict(bufferView=len(doc['bufferViews'])-1,componentType=5123 if index or texel else 5126,
                 count=len(data),type='SCALAR' if index else 'VEC2' if texel else 'VEC3')
        if texel:
            a['normalized'] = True
        elif not index:
            a.update(min=list(map(min,zip(*data))),max=list(map(max,zip(*data))))
        doc['accessors'].append(a)
        return len(doc['accessors'])-1
    def mesh(m):
        joined = {}
        for c,(v,n,f) in m.parts.items():
            vertices, normals, texels, indices = joined.setdefault(int(c in GROUND), ([],[],[],[]))
            start = len(vertices)
            vertices.extend(v)
            normals.extend(n)
            texels.extend([list(COLORS).index(c)]*len(v))
            indices.extend(start+i for i in f)
        primitives=[]
        for kind,(v,n,t,f) in sorted(joined.items()):
            primitives.append(dict(attributes=dict(POSITION=accessor(v),NORMAL=accessor(n),TEXCOORD_0=accessor(t,texel=True)),
                                   indices=accessor(f,True),material=kind))
        doc['meshes'].append(dict(primitives=primitives))
        return len(doc['meshes'])-1
    def node(name, idx, xyz):
        doc['scenes'][0]['nodes'].append(len(doc['nodes']))
        doc['nodes'].append(dict(name=name,mesh=idx,translation=xyz))
    node('KADA',mesh(frame()),[0,0,0])
    axle=mesh(wheel())
    for side,name in ((-1,'L'),(1,'R')):
        node('Shoes_'+name,mesh(saddle(side)),[0,0,0])
        for x,tag in ((-1.84,'aft'),(1.84,'fore')):
            node('Wheel_'+name+'_'+tag,axle,[x,.157,side*1.58])
    for picture in palette():
        blob.extend(bytes(-len(blob)%4))
        doc['bufferViews'].append(dict(buffer=0,byteOffset=len(blob),byteLength=len(picture)))
        blob.extend(picture)
        doc['images'].append(dict(bufferView=len(doc['bufferViews'])-1,mimeType='image/png'))
        doc['textures'].append(dict(sampler=0,source=len(doc['images'])-1))
    blob.extend(bytes(-len(blob)%4))
    doc['buffers']=[dict(byteLength=len(blob))]
    header=json.dumps(doc,separators=(',',':')).encode()
    header+=b' '*(-len(header)%4)
    return (struct.pack('<4s4I',b'glTF',2,28+len(header)+len(blob),len(header),0x4E4F534A)
            +header+struct.pack('<II',len(blob),0x004E4942)+blob)


if __name__ == '__main__':
    OUTPUT.write_bytes(build())
