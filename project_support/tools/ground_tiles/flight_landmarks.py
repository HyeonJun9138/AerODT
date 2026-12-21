"""Rebuild the architecturally distinct gaps confirmed against the drone surveys and photo tiles.

Run python -I project_support/tools/ground_tiles/flight_landmarks.py. Dimensions are in metres.
Ground levels come from the same site grid as collision. No imagery or models are downloaded.
"""
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT), str(Path(__file__).resolve().parent)]
import tree_glb  # noqa: E402
from landmark_mesh import Mesh, finish  # noqa: E402
from tree_tiles import ecef, enu_frame  # noqa: E402
from digital_twin.model_library import gwanghwamun as palace, peace_gate, sebitseom  # noqa: E402

ASSETS = ROOT / "digital_twin/model_library/visual_assets/environment/ground_structures"
FIELDS = ROOT / "data/simulation/drone/places"
TAU = 2 * math.pi


def palette():
    """Small repeatable finishes. Colour swatches keep the indigo roof and dancheong visible in shade."""
    colors = {"enamel": "#f5f3ee", "tile": "#333942", "vermilion": "#a43824", "jade": "#2c7562",
              "gold": "#efc484", "lacquer": "#222126", "cement": "#afa9a0", "rim": "#ebe9e3",
              "charcoal": "#3d4246", "slate": "#797d82", "timber": "#a77a56"}
    table = {name: finish(Image.new("RGB", (4, 4), col), .32 if name != "enamel" else 0)
             for name, col in colors.items()}
    for name in ("stone", "glass", "frost", "zinc", "lattice"):
        im = Image.new("RGB", (512, 512))
        d = ImageDraw.Draw(im)
        rng = np.random.default_rng(809)
        if name == "stone":
            for i in range(6):
                for j in range(-1, 4):
                    x, y = j*128 + 64*(i%2), round(i*512/6)
                    v = int(rng.integers(-10, 10))
                    d.rectangle((x, y, x+127, y+85), fill=(202+v, 194+v, 182+v), outline="#8d877f", width=2)
                    d.line((x+2, y+2, x+126, y+2), fill="#efede6")
        elif name == "lattice":
            d.rectangle((0, 0, 512, 512), fill="#6d4238")
            for i in range(0, 512, 26):
                d.line((i, 0, i, 512), fill="#203534", width=7)
                d.line((0, i, 512, i), fill="#203534", width=7)
                d.line((i+4, 0, i+4, 512), fill="#637868", width=2)
        elif name == "zinc":
            d.rectangle((0, 0, 512, 512), fill="#737a80")
            for i in range(0, 512, 32):
                d.line((i, 0, i, 512), fill="#4d5255", width=3)
                d.line((i+2, 0, i+2, 512), fill="#bfc2c2", width=2)
        else:
            for x in range(0, 512, 128):
                tint = int(rng.integers(-12, 10))
                for y in range(512):
                    c = (195, 207, 204) if name=="frost" else (50, 83, 103)
                    tone = tint + round(16*math.sin(y/74)+9*math.cos((y+x)/31))
                    d.line((x, y, x+127, y), fill=tuple(tone+v for v in c))
                d.line((x, 0, x, 512), fill="#27343a" if name=="glass" else "#909b9b", width=6)
                d.line((x+4, 0, x+4, 512), fill="#d1d6d3", width=2)
            for y in (0, 454):
                d.line((0, y, 512, y), fill="#a7a8a8" if name=="frost" else "#2b363f", width=8)
        noise = rng.normal(0, 5 if name=="stone" else 2, (512, 512, 1))
        table[name] = finish(Image.fromarray((np.asarray(im)+noise).clip(0, 255).astype(np.uint8)), .34,
                             .3 if name=="glass" else .84)
    return table


def gwanghwamun():
    m = Mesh()
    w, d = palace.HALF_WIDTH, palace.HALF_DEPTH
    # Three vaulted passages cut through the dressed stone base. The intrados and the facade
    # spring from the same circles used by the contact test.
    last = -w
    for centre, spring, r in palace.ARCHES:
        m.box(last, centre-r, -d, d, -1.7, 7., "stone")
        last = centre+r
        arc = [(centre + r*math.cos(a), spring + r*math.sin(a)) for a in np.linspace(math.pi, 0, 25)]
        m.surface([[(x, y, h) for x, h in arc] for y in (-d, d)], (1, 0, 0), "cement")
        for side in (-1, 1):
            y = side*d
            m.surface([[(x, y, z if j == 0 else 7.) for x, z in arc] for j in range(2)], (0, side, 0),
                      "stone", [[(x/4.65, -(z if j == 0 else 7.)/3.6) for x, z in arc] for j in range(2)])
            for j in range(17):
                angles = (math.pi*j/17, math.pi*(j+.96)/17)
                m.surface([[(centre + radius*math.cos(a), y+side*.05, spring + radius*math.sin(a)) for a in angles]
                           for radius in (r, r+.47)], (0, side, 0), "rim" if j%3 else "cement")
            for x in (centre-r, centre+r):
                m.box(x-.21, x+.21, y, y+side*.08, spring-.1, spring+.1, "cement")
    m.box(last, w, -d, d, -1.7, 7., "stone")
    m.box(-w, w, -d, d, 7., 7.28, "cement")
    for sign in (-1, 1):
        for i in range(-14, 15):
            x = i*.997
            m.box(x-.42, x+.42, sign*6.05, sign*d, 7.28, 7.79, "stone")
        m.box(-w, w, sign*5.96, sign*6.5, 7.79, 7.94, "tile")

    def eaves(rx, ry, base, rise):
        # Four hips with upturned corners. The ridge ends short of the hips.
        ridge = rx - ry
        u = np.linspace(-1, 1, 41)
        v = np.linspace(0, 1, 10)
        for side in (-1, 1):
            for end in (False, True):
                def vertex(s, t):
                    a = rx*(1-t) + ridge*t
                    b = ry*(1-t)
                    z = base + .88*abs(s)**4*(1-t) + rise*(.37*t+.63*t*t)
                    return (side*a, s*b, z) if end else (s*a, side*b, z)
                # Avoid a degenerate last row at the hip tip.
                cap = .994 if end else 1.
                m.surface([[vertex(s, t*cap) for s in u] for t in v], (0, 0, 1), "tile")
                for low, high, paint in [(-.54,-.38,"vermilion"), (-.38,-.2,"jade"), (-.2,-.105,"rim"), (-.105,0,"tile")]:
                    m.surface([[np.array(vertex(s, 0)) + (0,0,h) for s in u] for h in (low, high)],
                              (side, 0, 0) if end else (0, side, 0), paint)
                m.surface([[np.array(vertex(s, 0)) - (0,0,.54) for s in u],
                           [(side*(rx-2.3), s*(ry-2.3), base-1) if end else (s*(rx-2.3), side*(ry-2.3), base-1)
                            for s in u]], (0, 0, -1), "jade")
                for s in np.linspace(-.99,.99,21 if end else 55):
                    m.surface([[np.array(vertex(a, t))+(0,0,.05) for a in (s-.006, s+.006)]
                               for t in v*.97], (0, 0, 1), "slate")
        m.box(-ridge-.4, ridge+.4, -.26, .26, base+rise-.14, base+rise+.24, "tile")
        for side in (-1, 1):
            m.box(side*ridge, side*(ridge+.37), -.23, .23, base+rise+.24, base+rise+.51, "slate")

    for width, depth, low, top, rise in palace.STOREYS:
        m.box(-width, width, -depth, depth, low, top-.62, "lattice")
        for side in (-1,1):
            for x in (-width,-width/3,width/3,width):
                m.box(x-.29, x+.29, side*(depth-.15), side*(depth+.31), low, top-.25, "vermilion")
                for step in range(3):
                    offset = (.41+.17*step)
                    h = top-1.35 + step*.21
                    m.box(x-offset,x+offset,side*(depth+.1),side*(depth+offset),h,h+.19,"jade" if step!=1 else "gold")
            for z in (low,top-1.1,top-.75):
                m.box(-width-.25,width+.25,side*depth,side*(depth+.22),z,z+.17,"vermilion")
        eaves(width+palace.OVERHANG_X,depth+palace.OVERHANG_Y,top,rise)
    m.box(-1.32,1.32,-3.61,-3.26,12.91,13.97,"gold")
    m.box(-1.26,1.26,-3.65,-3.61,12.97,13.91,"lacquer")
    for i, glyph in enumerate(["1110111/1010101/1110111/1010101/1110111/1000001/1000011",
                               "0010100/0100101/1100110/0101100/0110100/0100101/0100111",
                               "0101010/0101010/0001000/1111111/0010100/0100101/1000111"]):
        for j, row in enumerate(glyph.split("/")):
            for k, cell in enumerate(row):
                if cell == "1":
                    x, z = -.8 + i*.8 + (k-3)*.096, 13.76 - j*.112
                    m.surface([[(x+a,-3.66,z+b) for a in (-.047,.047)] for b in (-.055,.055)], (0,-1,0), "gold")
    return m.node("Gwanghwamun")


def plaza(width, depth, height):
    """Glazed storefronts, charcoal fascias and pale inset roofs either side of Peace Plaza."""
    m = Mesh()
    x, y, z = width/2, depth/2, height
    m.box(-x, x, -y, y, -1.5, .34, "stone")
    m.box(-x+.7, x-.7, -y+.65, y-.65, .34, z-1.08, "glass")
    for sign in (-1,1):
        for t in np.linspace(-y+.9, y-.9, round(depth/4)+1):
            m.box(sign*(x-.71), sign*x, t-.175, t+.175, .34, z-1., "charcoal")
        for t in np.linspace(-x+.8,x-.8,round(width/4)+1):
            m.box(t-.15,t+.15,sign*(y-.75),sign*y,.34,z-1.,"slate")
        m.box(sign*(x-.3), sign*(x+.9), -y, y, 3.51, 3.74, "timber")
        m.box(sign*(x-.74), sign*(x+.93), -y, y, 3.72, 3.86, "slate")
        m.box(sign*(x-.23),sign*(x+.12), -y, y, z-.47, z, "charcoal")
        m.box(-x,x,sign*(y-.23),sign*(y+.12), z-.47, z, "charcoal")
    m.box(-x, x, -y, y, z-1.15, z-.49, "charcoal")
    m.box(-x+.2, x-.2, -y+.2, y-.2, z-.49, z-.31, "zinc")
    for i in (-1, 0, 1):
        m.box(3.2, 5.4, i*3-1, i*3+1, z-.31, z-.06, "rim")
        m.box(3.54, 5.06, i*3-.7, i*3+.7, z-.06, z-.02, "slate")
    return m.node("Peace Plaza arcade")


def memorial():
    """The twelve translucent vertical volumes of the Ahn Jung-geun Memorial Hall in Namsan Park."""
    m = Mesh()
    m.box(-16.1, 16.1, -11.77, 11.77, -5, .5, "cement")
    m.box(-15.8, 15.8, -11.4, 11.4, .5, 10.8, "glass")
    for i in range(4):
        for j in range(3):
            x, y = -12+i*8, -7.8+j*7.8
            z = 12-.27*((i+2*j)%3)
            m.box(x-3.72, x+3.72, y-3.68, y+3.68, 1.3, z, "frost")
            m.box(x-3.54, x+3.54, y-3.52, y+3.52, z, z+.04, "zinc")
            for sign in (-1,1):
                m.box(x-3.74,x+3.74,y+sign*3.68,y+sign*3.71,z-.12,z,"rim")
    return m.node("Ahn Jung-geun Memorial Hall")


def sevit(island):
    '''Gavit has a scalloped terrace and upper drum, Chavit a lattice shell, Solvit bronze fins.'''
    m = Mesh()
    ts = np.linspace(0, TAU, 73)
    a, b, h = island.a, island.b, island.HEIGHT

    def point(t, z, radius, platform=False):
        r = radius if platform else radius * island.scale(t)
        return (a*r*math.cos(t), b*r*math.sin(t), z)

    def band(z0, z1, r0, r1, mat, platform=False):
        grid = [[point(t, z, r, platform) for t in ts] for z,r in ((z0,r0), (z1,r1))]
        uv = [[(i*20/72, v) for i in range(73)] for v in (max(1,(z1-z0)/4), 0)]
        m.surface(grid, (z1-z0, 0, r0-r1), mat, uv)

    band(-3., 1.2, .978, 1., "charcoal", True)
    band(1.2, 1.32, 1., .001, "timber", True)
    band(1.31, 1.55, .995, .995, "slate", True)
    for (z0,r0),(z1,r1) in zip(island.profile, island.profile[1:]):
        mat = "glass"
        if z0 == z1:
            mat = "zinc"
        elif island.NAME == "채빛" and z0 >= 16:
            mat = "rim"
        band(z0, z1, r0, r1, mat)
        band(z1-.25, z1+.05, r1+.006, r1+.006, "rim")
    band(h, h, island.profile[-1][1], .002, "zinc")
    if island.NAME == "가빛":
        for delta in (-.003,.006):
            band(18., 19.1, .812+delta, .812+delta, "slate")
        band(19.1,19.28,.823,.795,"rim")
        band(26.98,27.03,.31,.2,"rim")
        for t in np.linspace(0,TAU,13)[:-1]:
            x,y,_ = point(t,18.,.59)
            m.box(x-1.,x+1.,y-.66,y+.66,18.,18.88,"slate")
    if island.NAME == "채빛":
        # Two curved trusses, with the glass still visible between their crossing members.
        for side in (0, math.pi):
            for direction in (-1,1):
                for t in np.linspace(-.76,.76,9):
                    m.surface([[point(side+t+direction*.27*math.sin((v-.5)*math.pi)+u, 1.4+v*19.5,
                                      .69+.166*math.sin(v*math.pi)-.18*v**4)
                                for u in (-.009,.009)] for v in np.linspace(0,1,21)],
                              (math.cos(side+t), math.sin(side+t), 0), "rim")
        band(21.,21.12,.31,.2,"rim")
        band(21.12,21.14,.2,.001,"glass")
    if island.NAME == "솔빛":
        for t in np.linspace(.12, math.pi+1.8, 79):
            m.surface([[point(t+u, z, r+.02) for u in (-.018, .018)] for z,r in island.profile],
                      (math.cos(t),math.sin(t),0), "timber")
        band(12.98,13.05,.43,.28,"cement")
        band(13.05,13.07,.28,.001,"lacquer")
    return m.node(island.NAME)


def link(length):
    m = Mesh()
    m.box(-length/2,length/2,-2.6,2.6,.74,1.46,"timber")
    for sign in (-1,1):
        for h in (1.62,2.43):
            m.box(-length/2,length/2,sign*2.46,sign*2.57,h,h+.07,"rim")
        for x in np.linspace(-length/2,length/2,round(length/2.5)):
            m.box(x-.075,x+.075,sign*2.45,sign*2.58,1.44,2.48,"slate")
    return m.node("Footbridge")


def sevit_group():
    islands = sebitseom.ISLANDS
    group = [(sevit(i),i.NAME,i.NORTH,i.EAST,i.heading,i.HEIGHT) for i in islands]
    # Trim both ends to the ellipse of each floating deck.
    for p,q in [(islands[0],islands[1]),(islands[0],islands[2]),(islands[1],islands[2])]:
        dn, de = q.NORTH-p.NORTH, q.EAST-p.EAST
        angle = math.atan2(de,dn)
        def trim(i):
            t = angle - math.radians(i.heading)
            return .97/math.hypot(math.cos(t)/i.a, math.sin(t)/i.b)
        length = math.hypot(dn,de) - trim(p) - trim(q)
        n = p.NORTH + math.cos(angle)*(trim(p)+length/2)
        e = p.EAST + math.sin(angle)*(trim(p)+length/2)
        group.append((link(length),"도교",n,e,math.degrees(angle),2.55))
    return group


def wharf():
    '''Yeouido's 102 by 34 m floating landing as seen on the survey, including the two access ramps.'''
    m = Mesh()
    m.box(-51.,51.,-17.,17.,-3.,1.23,"charcoal")
    m.box(-50.8,50.8,-16.85,16.85,1.23,1.54,"timber")
    m.box(-47.5,47.5,-11.8,15.2,1.54,7.65,"glass")
    m.box(-48.2,48.2,-12.6,15.6,7.64,8.14,"rim")
    m.box(-47.6,47.6,-12.1,15.1,8.14,8.19,"cement")
    for side in (-1,1):
        m.box(side*24,side*31,-4,10,8.15,9.86,"rim")
        m.box(side*24.4,side*30.6,-3.6,9.6,9.86,9.9,"zinc")
        m.box(side*31.3,side*45.7,-7.5,13.4,8.19,8.32,"slate")
        m.box(side*32-2.6,side*32+2.6,-36,-15.8,.9,1.63,"timber")
        for sign in (-1,1):
            x = side*32+sign*2.6
            m.box(x-.09,x+.09,-36,-15.8,1.63,2.6,"rim")
        # The upper edge of the entrance canopy sweeps up to the ends.
        x = np.linspace(0,side*49,21)
        m.surface([[(t,y,5.55+2.32*(t/49)**2) for t in x] for y in (-15.58,-11.74)],
                  (0,0,1),"rim")
    for x in np.linspace(-46,46,21):
        m.box(x-.16,x+.16,-12,-11.73,1.55,7.64,"rim")
        m.box(x-.12,x+.12,15.15,15.32,1.55,7.64,"slate")
    return m.node("Yeouido floating landing")


def jamsil_row():
    """The three red roofs south of the pad. Fit the ridge along each long footprint edge."""
    site = json.loads((FIELDS/"jamsil_hangang.json").read_text(encoding="utf-8"))
    nodes = []
    for north, east in [(-177., -40.), (-160., 9.), (-144., 46.)]:
        roof = min(site["buildings"], key=lambda r: np.linalg.norm(
            np.mean(r["footprint"], axis=0) - (north, east)))
        points = np.asarray(roof["footprint"])
        n, e = points.mean(axis=0)
        assert math.hypot(n-north, e-east) < 2 and len(points) == 4
        edges = np.roll(points, -1, axis=0) - points
        across, along = sorted((edges[i]-edges[i+2] for i in range(2)), key=np.linalg.norm)
        x, y = np.linalg.norm(along)/4, np.linalg.norm(across)/4
        bearing = math.degrees(math.atan2(along[1], along[0])) % 180
        height = roof["height_m"]
        m = Mesh()
        m.box(-x,x,-y,y,-1.2,.56,"cement")
        m.box(-x,x,-y,y,.56,height-.76,"rim")
        for sign in (-1, 1):
            m.surface([[(a,b,z) for a in (-x-.34, x+.34)]
                       for b,z in [(0,height), (sign*(y+.37),height-.91)]], (0,sign,1), "zinc",
                      [[(a/5.,b) for a in (-x,x)] for b in (0.,1.)], (1.,.38,.25))
            m.box(-x-.33,x+.33,sign*(y+.24),sign*(y+.37),height-1.1,height-.91,"charcoal")
            for side in (-1, 1):
                m.surface([[(sign*x,b,z) for b,z in row] for row in (
                    [(0,height-1.06), (side*y,height-1.06)],
                    [(0,height), (side*y,height-.91*y/(y+.37))])], (sign,0,0), "rim")
        m.box(-x-.37,x+.37,-.12,.12,height-.06,height,"timber")
        bays = round(2*x/5)
        for a in np.linspace(-x,x,bays,endpoint=False):
            b = a+2*x/bays
            m.box(a+.32,b-.32,-y-.06,-y, .45,3.84,"slate")
            m.box(a+.44,b-.44,-y-.09,-y-.06,.51,3.64,"zinc")
            for sign in (-1,1):
                m.box(a+.37,b-.37,sign*y,sign*(y+.06),4.32,5.24,"glass")
                m.box((a+b)/2-.04,(a+b)/2+.04,sign*y,sign*(y+.08),4.3,5.26,"slate")
            m.box(a,a+.13,y,y+.14,0,height-.92,"slate")
        m.box(-x,x,y,y+.14,4.13,4.28,"charcoal")
        m.box(-x,x,y,y+.11,.42,.57,"slate")
        for side in (-1,1):
            a = side*x*.68
            m.box(a-.77,a+.77,y,y+.17,.12,2.75,"charcoal")
            m.box(a-.65,a+.65,y+.17,y+.19,.12,2.62,"zinc")
            m.box(a-1,a+1,y,y+.74,2.83,2.94,"slate")
        nodes.append((m.node("Jamsil riverside"), "잠실 한강공원 남측 건물", n, e, bearing, height))
    return nodes


def publish(place, key, nodes, source):
    site = json.loads((FIELDS/(place+".json")).read_text(encoding="utf-8"))
    origin, grid = site["origin"], site["terrain"]
    lat, lon = origin["latitude"], origin["longitude"]
    east, north, up = enu_frame(lon, lat)
    frame = np.eye(4)
    frame[:3, 0], frame[:3, 1], frame[:3, 2] = east, north, up
    frame[:3, 3] = ecef(lon, lat, origin["height_m"])
    items, points = [], []
    for node, name, n, e, theta, height in nodes:
        # theta is the bearing of the local x-axis measured clockwise from north.
        c, s = math.cos(math.radians(theta)), math.sin(math.radians(theta))
        rotate = np.array([[s, 0, -c], [0, 1, 0], [c, 0, s]])
        i, j = [grid["half_cells"] + v/grid["spacing_m"] for v in (n, e)]
        h = sum(grid["rise_m"][ii][jj] * (1-abs(ii-i)) * (1-abs(jj-j))
                for ii in (int(i), int(i)+1) for jj in (int(j), int(j)+1))
        for part, _, _ in node["parts"]:
            part["position"] = part["position"] @ rotate + (e,h,-n)
            part["normal"] = part["normal"] @ rotate
            points.append(part["position"][:, [0,2,1]] * (1,-1,1))
        items.append({"kind":"landmark", "name":name, "height_m":height, "ground_h":round(h+origin["height_m"],2),
                      "north_m":round(n,2), "east_m":round(e,2)})
    out = ASSETS/key
    out.mkdir(exist_ok=True)
    glb = out/"structures.glb"
    tree_glb.glb([item[0] for item in nodes], "", glb, palette=palette())
    p = np.vstack(points)
    assert np.isfinite(p).all()
    center = (p.min(axis=0)+p.max(axis=0))/2
    radius = math.ceil(np.linalg.norm(p-center,axis=1).max()+1)
    tiles = {"asset":{"version":"1.1","generator":"AeroDT ground_tiles/flight_landmarks"}, "geometricError":200,
             "root":{"boundingVolume":{"sphere":[*center.tolist(),radius]}, "geometricError":0, "refine":"ADD",
                     "transform":frame.T.ravel().tolist(), "content":{"uri":glb.name}}}
    version = hashlib.sha256(glb.read_bytes()+json.dumps(tiles).encode()).hexdigest()[:12]
    meta = {"schema_version":1, "version":version, "items":items, "source":source,
            "credit":"AeroDT. 건물대장 위치와 외곽을 기준으로 생김새와 재질을 재구성한 모형."}
    index_path = ASSETS/"index.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    index["places"][key] = {"version":version,"center":[lon,lat]}
    for dest, data in [(out/"tileset.json", tiles), (out/"structures.json",meta), (index_path,index)]:
        dest.write_text(json.dumps(data,ensure_ascii=False,indent=1),encoding="utf-8")
    print(key, version, glb.stat().st_size)


def main():
    publish("gwanghwamun_square", "gwanghwamun_gate",
            [(gwanghwamun(), palace.NAME, palace.NORTH, palace.EAST, 90., palace.HEIGHT)],
            "https://encykorea.aks.ac.kr/Article/E0002439")
    # The register lists two overlapping outlines at each of the first two sites. One building
    # is drawn per union of footprints, up to the higher of the two registered roof elevations.
    shops = []
    for x,y,w,d,h in [(-57.6,36.7,25.8,32.,13.2), (58.2,94.5,24.8,49.,9.9), (57.6,39.,25.7,26.5,8.6)]:
        n = peace_gate.NORTH - x*peace_gate.C + y*peace_gate.S
        e = peace_gate.EAST + x*peace_gate.S + y*peace_gate.C
        shops.append((plaza(w,d,h), "올림픽공원 플라자", n,e,160.,h))
    publish("olympic_park", "olympic_plaza", shops, "올림픽공원 평화의 광장 건물대장과 공원 전경")
    publish("namsan_baekbeom", "namsan_baekbeom", [(memorial(),"안중근의사기념관",-114.,109.3,117.,12.)],
            "https://www.aurum.re.kr/Bits/BuildingDoc.aspx?mm=4&num=1844&ss=1")
    publish("yeouido_hangang", "yeouido_hangang", [(wharf(),"여의도 수상 선착장",14.8,121.8,136.,9.9)],
            "여의도 한강공원 건물대장과 항공사진의 지붕 및 접안부 외곽")
    publish("jamsil_hangang", "jamsil_hangang", jamsil_row(),
            "잠실 한강공원 남측 건물대장의 세 동. 항공사진의 붉은 지붕과 위치가 달라 등록 외곽을 따랐고 입면은 추정.")
    publish("banpo_hangang", "banpo_hangang",
            sevit_group(),
            "https://www.somesevit.co.kr/kr/company/facilities.do")


if __name__ == "__main__":
    main()
