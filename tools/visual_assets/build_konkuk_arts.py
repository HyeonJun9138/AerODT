"""Rebuild the Konkuk Art & Design Building frontage from Marcopolis' two public-domain originals.

The local metre frame starts at the west end of the street-facing roof edge. Positive X
follows the roof to the east, Y is up, and Z faces the street. Source pixels are in the
uncropped 1013 x 760 photographs. The municipality's tile supplies the roof and rear.
"""
import argparse
import hashlib
import io
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from aircraft_surfaces import Gltf, Mesh, Surface


SOURCES = (
    ("Konkuk05.jpg", "7c423972098f2984064b7e0aa772e90dc3660259795f72cb6774bfe439e754b2"),
    ("Konkuk06.jpg", "d5856aece6ddec9a06685acd562e6eb4e983f55300aad27b77bb3d32990a31d8"),
)
FEATURE = "g52890045900900332184542100"
UV = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])
# The four corners of the projecting silver screen in each exposure.
BANK = ([[619,96],[850,280],[869,610],[619,562]], [[366,64],[848,208],[895,607],[354,576]])


def rectify(image, corners, size):
    target = UV * (np.asarray(size, np.float32) - 1)
    transform = cv2.getPerspectiveTransform(np.float32(corners), target)
    return cv2.warpPerspective(image, transform, size, flags=cv2.INTER_CUBIC)


def read_photo(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Unexpected source photograph: {path.name}")
    return np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))


def colored_windows(side, front):
    dims = (772, 776)
    oblique, frontal = [rectify(photo, points, dims) for photo, points in zip((side, front), BANK)]
    # Register matching mullion intersections before borrowing the lower storey behind the foreground tree.
    a = np.float32([[16,6],[747,16],[185,325],[445,332],[196,650],[460,652],[44,757],[756,749]])
    b = np.float32([[7,8],[760,15],[166,334],[450,335],[165,665],[465,666],[7,763],[759,766]])
    transform, _ = cv2.findHomography(a, b)
    aligned = cv2.warpPerspective(oblique, transform, dims, flags=cv2.INTER_CUBIC)
    # The small far-right tree in the oblique photograph occludes the lowest two centre-right bays.
    # Their aluminium/blind strips are sampled from another clear bay on the same storey.
    yy, xx = np.indices(frontal.shape[:2])
    donor = frontal[:, np.clip(np.arange(dims[0]) - 4*77, 0, dims[0]-1)]
    use_donor = np.clip((xx-332)/12, 0, 1)[...,None]
    clean = aligned*(1-use_donor) + donor*use_donor
    alpha = (np.clip((xx-167)/10, 0, 1) * np.clip((472-xx)/12, 0, 1)
             * np.clip((yy-622)/14, 0, 1))[...,None]
    return np.uint8(np.clip(frontal*(1-alpha) + clean*alpha, 0, 255))


class Atlas:
    """Pack photographs with a clamped border for mip filtering; geometry refers to chart-local UVs."""
    def __init__(self):
        self.img = Image.new("RGB", (2048, 1536))
        self.charts = {}
        self.x = self.y = self.row = 0

    def add(self, name, rgb):
        h, w = rgb.shape[:2]
        if self.x+w+8 > self.img.width:
            self.x, self.y, self.row = 0, self.y+self.row, 0
        if self.y+h+8 > self.img.height:
            raise ValueError("Photograph atlas is full")
        self.img.paste(Image.fromarray(np.pad(rgb, ((4,4),(4,4),(0,0)), mode="edge")), (self.x,self.y))
        self.charts[name] = (np.array([self.x+4.5,self.y+4.5]), np.array([w-1,h-1]))
        self.x += w+8
        self.row = max(self.row,h+8)

    def uv(self, name, uv):
        offset, span = self.charts[name]
        return (offset + np.asarray(uv)*span) / self.img.size


def build(side, front, output):
    atlas = Atlas()
    atlas.add("bank", colored_windows(side,front))
    # Ordered top-left, top-right, bottom-right, bottom-left as seen looking toward each surface.
    patches = [
        ("left green",side,[[534,36],[605,100],[616,565],[537,554]],(142,515)),
        ("right green",front,[[850,213],[902,229],[949,617],[895,608]],(90,420)),
        ("west glass",side,[[437,75],[530,38],[534,554],[426,567]],(128,520)),
        ("west front pier",side,[[329,95],[429,49],[419,509],[311,507]],(130,470)),
        ("west back pier",side,[[184,120],[253,86],[230,465],[157,477]],(95,395)),
        ("west rear glass",side,[[121,174],[178,146],[147,452],[95,470]],(85,345)),
        ("atrium glass",side,[[253,245],[310,226],[306,293],[248,310]],(82,92)),
        ("bridge",side,[[243,321],[309,301],[309,315],[242,335]],(84,20)),
        ("garden side",side,[[702,415],[777,371],[785,505],[702,482]],(134,180)),
        ("garden back",front,[[500,367],[551,379],[549,417],[500,409]],(72,54)),
        ("ceiling",front,[[502,298],[677,337],[638,360],[503,341]],(185,68)),
        ("terrace",side,[[383,356],[396,350],[395,383],[384,387]],(20,43)),
        ("pavement",side,[[481,747],[547,740],[534,747],[467,753]],(80,18)),
        ("kerb",side,[[565,741],[652,730],[652,733],[565,744]],(95,6)),
        ("coping",front,[[238,25],[357,59],[356,64],[237,31]],(130,8)),
        ("pier stone",side,[[681,602],[694,607],[694,667],[680,665]],(22,72)),
        ("shadow stone",front,[[713,613],[781,616],[781,629],[713,629]],(76,23)),
        ("storefront",front,[[717,648],[783,648],[780,742],[714,746]],(90,112)),
        ("glazing",side,[[441,577],[509,575],[510,624],[439,632]],(85,74)),
        ("rail",side,[[714,491],[751,499],[751,502],[714,494]],(44,6)),
        ("campus map",side,[[414,643],[481,649],[480,702],[412,699]],(90,73)),
        ("notice rail",side,[[411,700],[472,703],[471,707],[411,704]],(76,7)),
        ("ochre post",side,[[408,646],[413,646],[409,719],[404,719]],(9,80)),
        ("entry sign west",side,[[519,632],[536,630],[536,693],[519,694]],(30,89)),
        ("entry sign front",side,[[539,631],[549,632],[549,702],[539,702]],(18,85)),
        ("entry lintel",side,[[551,640],[566,642],[566,666],[551,664]],(26,37)),
        ("awning cloth",side,[[568,643],[585,644],[591,658],[569,657]],(38,27)),
        ("awning hem",side,[[570,658],[591,659],[591,661],[570,661]],(35,5)),
        ("cafe glazing",side,[[580,667],[595,668],[595,681],[580,681]],(30,25)),
    ]
    for name, photo, points, size in patches:
        patch=rectify(photo,points,size)
        if name=="pavement":
            # The street photograph has few vertical texels here. Avoid repeating the
            # long bright curb across each square metre of the pedestrian surface.
            base=np.median(patch.reshape(-1,3),axis=0)
            patch=np.uint8(np.clip(base+.32*(patch.astype(float)-base),0,255))
        if name=="garden side":
            # A branch crosses the stone in the oblique photograph. Its 3D tree
            # supplies that silhouette when the observer moves past the terrace.
            hsv=cv2.cvtColor(patch,cv2.COLOR_RGB2HSV)
            yy,xx=np.indices(hsv.shape[:2])
            leaves=((xx<size[0]*.63)&(yy>size[1]*.32)&(hsv[:,:,0]>21)&
                    (hsv[:,:,0]<66)&(hsv[:,:,1]>45)).astype(np.uint8)
            patch=cv2.inpaint(patch,cv2.dilate(leaves,np.ones((3,3),np.uint8)),3,cv2.INPAINT_TELEA)
        atlas.add(name,patch)
    doc = Gltf("AeroDT · Konkuk University Art & Design Building")
    doc.root("College of Art and Design")
    pieces = {}

    def quad(group, chart, points, uv=UV):
        points = np.array(points,float)
        normal = np.cross(points[1]-points[0],points[3]-points[0])
        pieces.setdefault(group,Mesh()).add("Registered field photography",
            Surface(points,[normal]*4,atlas.uv(chart,uv),[[0,1,2],[0,2,3]]))

    def face(group, chart, left, right, bottom, top, z, uv=UV):
        quad(group,chart,[(left,top,z),(right,top,z),(right,bottom,z),(left,bottom,z)],uv)

    def slab(group,chart,x0,x1,y0,y1,z0,z1):
        face(group,chart,x0,x1,y0,y1,z1)
        quad(group,chart,[(x0,y1,z0),(x1,y1,z0),(x1,y1,z1),(x0,y1,z1)])
        quad(group,chart,[(x0,y0,z1),(x1,y0,z1),(x1,y0,z0),(x0,y0,z0)])
        for x in [x0,x1]:
            quad(group,chart,[(x,y1,z0),(x,y1,z1),(x,y0,z1),(x,y0,z0)])

    # Joint fit of the floating glass line and street-level column feet in both exposures.
    width, low, high, lip = 55.3, 10.364, 46.1, 1.50
    x_at = lambda px: 8.4 + 38.6*px/771
    y_at = lambda px: high - (high-low)*px/775

    def bank(x0,x1,y0,y1,z):
        uv = np.float32([[x0,y0],[x1,y0],[x1,y1],[x0,y1]])/[771,775]
        face("Photographed curtain wall","bank",x_at(x0),x_at(x1),y_at(y1),y_at(y0),z,uv)

    # Each photographed panel is set behind its actual grid. The garden cuts across four bays.
    columns = [0,81,157,234,311,390,466,543,618,692,771]
    levels = [0,104,205,307,409,511,665,775]
    for j,(top,bottom) in enumerate(zip(levels,levels[1:])):
        for i,(left,right) in enumerate(zip(columns,columns[1:])):
            if 2<=i<6 and 3<=j<6:
                continue
            bank(left,right,top,bottom,lip-.17)
            bank(left,left+3,top,bottom,lip+.05)
            bank(left+3,right,top,top+3,lip+.05)
    # Use the photographed border pixels around the void. No pixels inside it go on the front plane.
    for region in [(157,466,307,335),(157,466,638,665),(157,167,335,638),(450,466,335,638)]:
        bank(*region,lip+.04)
    gx, ex, floor, ceiling = x_at(167),x_at(450),y_at(638),y_at(335)
    back = -6.9
    for x in [gx,ex]:
        quad("Recessed sky garden","garden side",[(x,ceiling,back),(x,ceiling,lip),(x,floor,lip),(x,floor,back)])
    quad("Recessed sky garden","ceiling",[(gx,ceiling,lip),(ex,ceiling,lip),(ex,ceiling,back),(gx,ceiling,back)])
    quad("Recessed sky garden","terrace",[(gx,floor,back),(ex,floor,back),(ex,floor,lip),(gx,floor,lip)])
    for left,right in zip(np.linspace(gx,ex,4),np.linspace(gx,ex,4)[1:]):
        for bottom,top in [(floor,floor+6.4),(floor+6.4,ceiling)]:
            face("Recessed sky garden","garden back",left,right,bottom,top,back)
    for x in np.linspace(gx+.14,ex-.14,9):
        slab("Terrace guardrail","rail",x-.032,x+.032,floor,floor+.97,.68,.75)
    for ht in [.44,.94]:
        slab("Terrace guardrail","rail",gx,ex,floor+ht,floor+ht+.055,.68,.75)

    for a,b,chart in [(0,8.4,"left green"),(47,width,"right green")]:
        face("Corner glazing",chart,a,b,low,high,.12)
        x = b if a==0 else a
        quad("Curtain wall reveals","pier stone",[(x,high,.12),(x,high,lip),(x,low,lip),(x,low,.12)])
    face("Roof return","terrace",0,13.32,46.08,48.22,.14)
    face("Roof return","coping",0,13.32,48.22,48.3,.14)
    def west(chart,z0,z1,x,y0,y1,uv=UV):
        quad("West wing and bridges",chart,[(x,y1,z0),(x,y1,z1),(x,y0,z1),(x,y0,z0)],uv)
    west("west glass",-7.6,.12,-.12,7.3,46.1)
    west("west rear glass",-41.8,-32.2,.23,8.0,46.25)
    for z0,z1,x,yt,chart in [(-17.1,-7.6,-.36,48.3,"west front pier"),(-32.2,-25,-.26,47.3,"west back pier")]:
        west(chart,z0,z1,x,11.2,yt)
        west(chart,z0,z1,x,0,11.2,[[0,.64],[1,.64],[1,.97],[0,.97]])
        for z in [z0,z1]:
            face("West wing and bridges","pier stone",x,x+.6,0,yt,z)
    for bottom,top in [(0,8.5),(8.5,17),(17,25.5),(25.5,34),(34,46.1)]:
        west("atrium glass",-25,-17.1,4.63,bottom,top)
    # Street photograph intersections with the west wall give the three deck elevations.
    for y in [21.05,29.75,38.9]:
        slab("West wing and bridges","shadow stone",-.25,4.69,y-1.4,y,-25,-17.1)
        west("bridge",-25,-17.1,-.27,y-1.4,y)
    # The street-level glazing is recessed and has independent structural columns in the original.
    for i,(x0,x1) in enumerate(zip(np.linspace(0,width,9),np.linspace(0,width,9)[1:])):
        face("Entrance colonnade","glazing" if i<3 else "storefront",x0,x1,.02,low,-2.55)
        slab("Entrance colonnade","pier stone",x0,x0+.52,0,low,-1.19,-.47)
    slab("Entrance colonnade","pier stone",width-.55,width,0,low,-1.19,-.47)
    slab("Entrance colonnade","shadow stone",0,width,low-.24,low,-2.6,lip)
    slab("Entrance colonnade","pier stone",27.5,52.8,5.08,5.37,-2.6,3.1)
    for x in [28.0,40.1,52.2]:
        slab("Entrance colonnade","pier stone",x,x+.38,0,5.08,2.5,2.90)
    # Plane intersections with the calibrated oblique camera place each sign in metres.
    # The campus map and fascia use clear pixels above the people in the source.
    board = "Campus information board"
    face(board,"campus map",-15.52,-11.12,1.12,3.79,5.61)
    face(board,"notice rail",-15.52,-11.12,.77,1.12,5.61)
    slab(board,"shadow stone",-15.53,-11.11,.66,3.83,5.43,5.56)
    for x in [-15.84,-11.09]:
        slab(board,"ochre post",x,x+.23,.02,4.03,5.39,5.66)
    sign="Cafe entrance sign"
    slab(sign,"shadow stone",-.55,.46,.02,.70,-.39,1.01)
    face(sign,"entry sign front",-.55,.46,.70,5.23,1.01)
    quad(sign,"entry sign west",[(-.55,5.23,-.39),(-.55,5.23,1.01),(-.55,.7,1.01),(-.55,.7,-.39)])
    face(sign,"entry sign front",-.55,.46,.70,5.23,-.39)
    quad(sign,"entry sign front",[(.46,5.23,-.39),(.46,5.23,1.01),(.46,.70,1.01),(.46,.70,-.39)])
    quad(sign,"rail",[(-.55,5.23,-.39),(.46,5.23,-.39),(.46,5.23,1.01),(-.55,5.23,1.01)])
    slab(sign,"entry lintel",.46,2.70,3.46,4.83,.16,.91)
    slab(sign,"entry sign front",2.49,2.70,.03,3.46,.59,.91)

    awning="Folded cafe awnings"
    for z0,z1 in [(-8.8,-5.4),(-5.34,-1.52)]:
        quad(awning,"cafe glazing",[(-.08,5.05,z0),(-.08,5.05,z1),(-.08,.05,z1),(-.08,.05,z0)])
        quad(awning,"awning cloth",[(-.14,5.07,z0),(-.14,5.07,z1),(-1.62,3.87,z1),(-1.62,3.87,z0)])
        quad(awning,"awning hem",[(-1.62,3.87,z0),(-1.62,3.87,z1),(-1.62,3.70,z1),(-1.62,3.70,z0)])
    for x0,x1 in [(3.1,6.46),(7.14,10.7),(11.0,14.45)]:
        quad(awning,"awning cloth",[(x0,4.90,-1.85),(x1,4.90,-1.85),(x1,3.74,.83),(x0,3.74,.83)])
        face(awning,"awning hem",x0,x1,3.56,3.74,.83)
    for x in np.arange(-2,54,4):
        for z in np.arange(1.1,5.1,1.):
            quad("Street pavement","pavement",[(x,.12,z),(x+4,.12,z),(x+4,.12,z+1),(x,.12,z+1)])
        face("Street pavement","kerb",x,x+4,0,.12,5.1)
    color = io.BytesIO()
    atlas.img.save(color,format="JPEG",quality=96,subsampling=0,optimize=True)
    material = {"Registered field photography":{"color":[1,1,1],"textures":{"base":(color.getvalue(),"image/jpeg")},"double":True}}
    for name,mesh in pieces.items():
        doc.mesh(name,mesh,material,extras={"campusLabel":6 if name=="Street pavement" else 5})
    doc.doc["materials"][0]["extensions"]={"KHR_materials_unlit":{}}
    doc.doc["extensionsUsed"]=["KHR_materials_unlit"]
    doc.doc["asset"].update(copyright="Marcopolis · public-domain field photography.",extras={
        "vworldFeature":FEATURE,"source":["https://commons.wikimedia.org/wiki/File:"+name for name,_ in SOURCES],
        "sourceSha256":[digest for _,digest in SOURCES],"sourcePixels":[1013,760],"bankBays":10,
        "skyGarden":{"x":[gx,ex],"y":[floor,ceiling],"frontZ":lip,"rearZ":back},
        "entrance":{"source":"Konkuk05.jpg","mapFrontZ":5.61,"signHeight":5.23,"fabricBays":5,
                    "dimensions":"Estimated by intersecting source pixels with the calibrated ground and storefront planes."},
        "dimensions":"Surveyed roof edges and volume. Garden depth, lobby setbacks, sills and bridges estimated from the two street photographs."})
    output.write_bytes(doc.bytes())


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("oblique",type=Path)
    parser.add_argument("frontal",type=Path)
    parser.add_argument("output",type=Path)
    args=parser.parse_args()
    build(read_photo(args.oblique,SOURCES[0][1]),read_photo(args.frontal,SOURCES[1][1]),args.output)

