"""Build the surveyed library envelope and its photographed entrance from Sadopaul's February 2025 image.

Run with the Wikimedia original and destination GLB. The control points use a 960 by 640
viewport of that photograph. The native image supplies the texels. The existing VWorld
tile supplies the roof footprint, orientation and elevation in the campus frame.
"""

import argparse
import hashlib
import io
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from aircraft_surfaces import Gltf, Mesh, Surface, box
from library_entrance_planting import add_landing
from library_stair_photography import StoneChart, stone_atlas

SOURCE_SHA1 = "ba549ddd07bd779011a06f244e3774f7c193a83b"
RENDITIONS = {
    "e4e6c3695227efa2333525e5499210891ae15722e6ab9377180446b93aea50f9": (3840,2560),
    "bd778e0c1d0f17abe7cd2f128d877fe4ed88a85cff9a84412b12f526a27f9097": (1920,1280),
    "92b416eb0ce0ec7f7481fd456e6394b39c1433240bc59b60267b31db43558e90": (960,640),
}
WIDTH, DEPTH, EAVE = 68.39, 68.95, 33.06
BANK_WIDTH, BANK_BOTTOM, BANK_TOP, BANK_Z = 50.75, 12.8, 27.85, -3.8
SOURCE_PAGE = "https://commons.wikimedia.org/wiki/File:상허기념도서관_(2025-02).jpg"
ATTRIBUTION = "© Gyuwon Lee (Sadopaul), CC BY-SA 4.0. Cropped, rectified and mapped onto the AeroDT mesh."
# Camera fitted to both eave corners and the horizontal and vertical vanishing lines
# of the February photograph. Axes in this transform are building-local metres.
PHOTO_EYE = np.array([1.06716237, 3.85994643, 41.597721])
PHOTO_ROTATION = np.array([[.99938237,-.00625008,.03458050],
                          [.00252542,-.96873767,-.24807448],
                          [.03504992,.24800860,-.96812357]])
PHOTO_FOCAL = 960 * 20 / 35.9
STAIR_CROP_Y = 434


def write_photo_views(frontal, oblique, destination):
    """Package two CC BY-SA field photographs and their building-local perspective cameras."""
    first = frontal.read_bytes()
    if hashlib.sha1(first).hexdigest() != SOURCE_SHA1 and hashlib.sha256(first).hexdigest() not in RENDITIONS:
        raise ValueError("Unregistered frontal photograph")
    if hashlib.sha256(oblique.read_bytes()).hexdigest() != "11fdbf38a42ff0af6aa14e6cba3ab5c27ff91882dd6710849f02026d0387a8b5":
        raise ValueError("Expected the uncropped K148 image")
    # The second camera was solved from eight eave/window/canopy corners and two lines.
    # Its principal point is off-centre in the photographer's panoramic crop.
    side_rotation = cv2.Rodrigues(np.array([2.6281359773,-.1472228922,-.6278702930]))[0]
    views = [
        dict(id="front",date="2025-02-26",author="Gyuwon Lee (Sadopaul)",source=SOURCE_PAGE,
             resolution=[960,640],focal=PHOTO_FOCAL,principal=[480,320],eye=PHOTO_EYE.tolist(),
             world_to_camera=PHOTO_ROTATION.tolist()),
        dict(id="oblique",date="2011-08-25",author="Konkukeditor",
             source="https://commons.wikimedia.org/wiki/File:상허기념도서관_K148.jpg",resolution=[1200,520],
             focal=545.3869871,principal=[634.0182369,186.6152267],eye=[14.8459920,3.2290925,61.5886409],
             world_to_camera=side_rotation.tolist()),
    ]
    for view, filename in zip(views, (frontal, oblique)):
        with Image.open(filename) as image:
            rgb = image.convert("RGB")
            # Close flybys magnify one part of a facade across an entire lens.
            # Retain up to 4096 source pixels across the photograph without enlarging it.
            rgb.thumbnail((4096,4096),Image.Resampling.LANCZOS)
            target = destination / ("sanghuh_" + view["id"] + "_photo.webp")
            rgb.save(target,format="WEBP",quality=96,method=6)
        view["file"] = target.name
    (destination/"sanghuh_cameras.json").write_text(json.dumps(views,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
# Front edge positions estimated jointly from the photographed upper/lower lips.
# Each tuple gives centre distance from the eave and both lip rows at image x=480.
STAIR_EDGES = [
    (26.78,595.75,615.75), (23.725,557.75,570.25), (20.384,529.25,540.25),
    (17.076,509.,518.5), (13.847,495.,502.5), (10.378,482.5,490.),
    (6.621,471.5,479.), (2.483,461.5,467.), (-1.432,454.75,458.5),
    (-4.918,447.25,451.5), (-8.099,442.75,445.5),
]

# Corners run top-left, top-right, bottom-right, bottom-left in photograph coordinates.
PATCHES = {
    "window bank": [(171.3,188.2), (716.5,194.0), (738.4,351.0), (148.1,348.8)],
    "roof fascia": [(54,112.6), (825,124.4), (827.5,138.2), (52,127.6)],
    "eave recess": [(296,176.5), (354,176.8), (354,182.4), (296,182.1)],
    "soffit": [(112,135.4), (729,144.0), (692,171.8), (159,167.4)],
    "granite": [(730.9,251), (752.6,251), (761,304), (738.4,304)],
    "rainscreen return": [(720.5,260), (727.4,260.2), (733.9,311), (726.5,310.7)],
    "clerestory": [(350,170), (472,171.3), (472,182.8), (348,181.6)],
    "lobby glazing": [(389,359), (485,359.5), (485,386), (389,385.6)],
    "entrance doors": [(411,416), (487,416.0), (487,435.0), (410,435.5)],
    "shaded column": [(371,358), (381,358.1), (381,386.7), (371,386.7)],
    "library inscription": [(662,382), (749,382), (749,420), (662,420)],
    "entrance canopy": [(331,389.3), (558.2,389.4), (559.0,398.7), (330.2,398.8)],
    "stair tread": [(70,582.2), (211,578.3), (209,595.2), (66,600.0)],
}


def photograph_patches(path):
    data = path.read_bytes()
    expected = (7008,4672) if hashlib.sha1(data).hexdigest() == SOURCE_SHA1 else RENDITIONS.get(hashlib.sha256(data).hexdigest())
    if not expected:
        raise ValueError("Expected the specified Wikimedia photograph or one of its verified renditions")
    image = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))
    if (image.shape[1], image.shape[0]) != expected:
        raise ValueError("Unexpected photograph dimensions")
    scale = image.shape[1] / 960
    materials = {}
    for name, corners in PATCHES.items():
        points = np.array(corners, np.float32) * scale
        width = min(4096, round(max(np.linalg.norm(points[1]-points[0]), np.linalg.norm(points[2]-points[3]))))
        height = max(2, round(np.linalg.norm(points[3]-points[0]) * width / np.linalg.norm(points[2]-points[3])))
        target = np.float32([[0,0],[width-1,0],[width-1,height-1],[0,height-1]])
        patch = cv2.warpPerspective(image, cv2.getPerspectiveTransform(points,target), (width,height), flags=cv2.INTER_CUBIC)
        if name == "window bank":
            bank = patch
            # Only the lower left cladding is occluded by the pine. Borrow stone at the
            # same height from an adjacent part of this photographed panel.
            edge, shift = round(width*.27), round(width*.339)
            patch[round(height*.896):,:edge] = patch[round(height*.896):,shift:shift+edge]
        encoded = io.BytesIO()
        Image.fromarray(patch).save(encoded, format="JPEG", quality=94, subsampling=0)
        materials[name] = {"color": (1,1,1), "roughness": .92, "textures": {"base": (encoded.getvalue(),"image/jpeg")}}
    return materials, bank, image


def contiguous(mask):
    boundaries = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    return boundaries.reshape(-1,2)


def window_openings(rectified):
    gray = cv2.cvtColor(cv2.resize(rectified, (1024,308), interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY)
    columns = np.median(gray[np.r_[38:77,123:162,209:248]], axis=0)
    threshold, _ = cv2.threshold(columns.astype(np.uint8), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    spans = [(a,b) for a,b in contiguous(columns<threshold) if b-a>6 and a>2 and b<1021]
    if len(spans)!=39:
        raise ValueError(f"Expected 39 photographed windows per storey, found {len(spans)}")
    centres = np.rint(np.mean(spans,axis=1)).astype(int)
    rows = [(a,b) for a,b in contiguous(np.median(gray[:,centres],axis=1)<threshold) if b-a>35]
    if len(rows)!=3:
        raise ValueError("Expected three window rows in the rectified bank")
    return np.array(spans)/1024, np.array(rows)/308


def quad(mesh, material, points, uv=((0,1),(1,1),(1,0),(0,0))):
    points = np.asarray(points,float)
    normal = np.cross(points[1]-points[0],points[2]-points[0])
    mesh.add(material,Surface(points,np.tile(normal,(4,1)),uv,[[0,1,2],[0,2,3]]))


def wall(mesh, material, left, right, bottom, top, z, uv=None):
    points = [(left,bottom,z),(right,bottom,z),(right,top,z),(left,top,z)]
    if uv is None:
        quad(mesh,material,points)
    else:
        quad(mesh,material,points,uv)


def masonry(mesh, left, right, bottom, top, z):
    # Measured granite block courses repeat at a physical scale on surfaces with no front-on photograph.
    wall(mesh,"granite",left,right,bottom,top,z,
         [(left/2.3,-bottom/5.3),(right/2.3,-bottom/5.3),(right/2.3,-top/5.3),(left/2.3,-top/5.3)])


def window_bank(mesh, columns, rows):
    def face(u0,v0,u1,v1,depth=BANK_Z):
        x0,x1=(u0-.5)*BANK_WIDTH,(u1-.5)*BANK_WIDTH
        y0,y1=BANK_TOP-v1*(BANK_TOP-BANK_BOTTOM),BANK_TOP-v0*(BANK_TOP-BANK_BOTTOM)
        wall(mesh,"window bank",x0,x1,y0,y1,depth,[(u0,v1),(u1,v1),(u1,v0),(u0,v0)])
        return x0,x1,y0,y1

    visible_top = 0
    for v0,v1 in rows:
        face(0,visible_top,1,v0)
        left = 0
        for u0,u1 in columns:
            face(left,v0,u0,v1)
            inside = BANK_Z-.28
            x0,x1,y0,y1 = face(u0,v0,u1,v1,inside)
            opening = [(x0,y0),(x1,y0),(x1,y1),(x0,y1)]
            for (a,b),(c,d) in zip(opening,opening[1:]+opening[:1]):
                quad(mesh,"rainscreen return",[(a,b,BANK_Z),(a,b,inside),(c,d,inside),(c,d,BANK_Z)])
            left = u1
        face(left,v0,1,v1)
        visible_top = v1
    face(0,visible_top,1,1)


def column(mesh,x,z,base,top,radius):
    angles=np.linspace(0,2*np.pi,17)
    points=[(x+radius*np.sin(t),z+radius*np.cos(t)) for t in angles]
    for i,((xa,za),(xb,zb)) in enumerate(zip(points,points[1:])):
        quad(mesh,"shaded column",[(xa,base,za),(xb,base,zb),(xb,top,zb),(xa,top,za)],
             [(i/4,1),((i+1)/4,1),((i+1)/4,0),(i/4,0)])


def elevation(columns,rows,front):
    mesh = Mesh()
    window_bank(mesh,columns,rows)
    for lo,hi in [(-29.2,-25.375),(25.375,29.2)]:
        masonry(mesh,lo,hi,0,27.1,-5.)
    for lo,hi in [(-29.2,-20.7),(20.7,29.2)]:
        masonry(mesh,lo,hi,0,12.8,-5.)
    for x in (-BANK_WIDTH/2,BANK_WIDTH/2):
        quad(mesh,"granite",[(x,BANK_BOTTOM,BANK_Z),(x,BANK_TOP,BANK_Z),(x,BANK_TOP,-5.1),(x,BANK_BOTTOM,-5.1)])
    quad(mesh,"soffit",[(-25.375,BANK_BOTTOM,BANK_Z),(-25.375,BANK_BOTTOM,-8),(25.375,BANK_BOTTOM,-8),(25.375,BANK_BOTTOM,BANK_Z)])
    wall(mesh,"clerestory",-29.2,29.2,27.05,30.1,-6.5,[(0,1),(6,1),(6,0),(0,0)])
    wall(mesh,"roof fascia",-WIDTH/2,WIDTH/2,31.4,EAVE,.015)
    quad(mesh,"soffit",[(-WIDTH/2,31.4,.015),(-29.2,29.88,-5.0),(29.2,29.88,-5.0),(WIDTH/2,31.4,.015)])
    for x in (-21,-7,7,21):
        column(mesh,x,-5.7,4.7,12.82,.51)
        column(mesh,x,-5.9,27.0,30.35,.45)
    wall(mesh,"lobby glazing",-21.,21.,0.,12.86,-8.1,[(0,1),(3.5,1),(3.5,0),(0,0)])
    for x in (-20.7,20.7):
        quad(mesh,"granite",[(x,0,-5),(x,0,-8.12),(x,12.8,-8.12),(x,12.8,-5)])
    if front:
        mesh.add("entrance canopy",box((-9.95,8.51,-8.05),(9.95,9.51,-4.33),uv_scale=.095))
        wall(mesh,"entrance canopy",-9.95,9.95,8.51,9.51,-4.32)
        wall(mesh,"entrance doors",-4.15,3.05,5.15,7.21,-8.08)
    return mesh


def stair_charts():
    charts = []
    fractions = np.linspace(-1, 1, 45)

    def edge(z, height):
        width = np.interp(z, [-9,-5,-1,3,12,27], [12.3,13.6,18.2,23.6,23.3,19.8])
        x = fractions * width
        # The lowest stone courses bow towards the plaza on both sides in the photograph.
        curve = .014 * np.clip((z + 4) / 25, 0, 1)
        return np.column_stack([x, np.full_like(x, height), z + curve * x**2])

    def at_image_row(z, row):
        ray = PHOTO_ROTATION.T @ np.array([0., (row-320) / PHOTO_FOCAL, 1.])
        return PHOTO_EYE[1] + (z - PHOTO_EYE[2]) * ray[1] / ray[2]

    previous = edge(29.6, .015)
    for z, lip, base in STAIR_EDGES:
        lower = edge(z, max(.015, at_image_row(z, base)))
        upper = edge(z, at_image_row(z, lip))
        charts.extend((StoneChart("photographed stair tread",previous,lower),StoneChart("stair riser",lower,upper)))
        previous = upper
    charts.append(StoneChart("photographed stair tread",previous,edge(-8.46,5.15)))
    return charts


def entrance_steps(charts,ranges):
    mesh,top = Mesh(),5.15
    for index,(chart,(left,v0,right,v1)) in enumerate(zip(charts,ranges)):
        coords = np.linspace(left,right,len(chart.front))
        for j,(u0,u1) in enumerate(zip(coords,coords[1:])):
            quad(mesh,chart.name,[chart.front[j],chart.front[j+1],chart.back[j+1],chart.back[j]],
                 [(u0,v0),(u1,v0),(u1,v1),(u0,v1)])
        if chart.name=="photographed stair tread" and 0<index<len(charts)-1:
            for k in (0,-1):
                x,y,z=chart.front[k];nx,ny,nz=chart.back[k]
                quad(mesh,"granite",[(x,0,z),(x,y,z),(nx,ny,nz),(nx,0,nz)])
    for left,right in [(-27.8,-12.2),(12.2,27.8)]:
        masonry(mesh,left,right,0,top,1.15)
        quad(mesh,"stair tread",[(left,top,1.15),(right,top,1.15),(right,top,-8.12),(left,top,-8.12)],
             [(0,0),(6,0),(6,6),(0,6)])
        for x in (left,right):
            quad(mesh,"granite",[(x,0,1.15),(x,top,1.15),(x,top,-8.12),(x,0,-8.12)])
    return mesh


def entrance_inscription():
    mesh=Mesh()
    # Trace the photographed stone's silhouette so pixels outside it stay with the original scene.
    silhouette=[(666,390),(667,387),(679,384),(691,382.8),(729,383.3),(740,385.2),
                (747,389.5),(746,401),(740,417.9),(681,418.8),(676,406)]
    uv=np.array([[(x-662)/87,(y-382)/38] for x,y in silhouette])
    front=np.array([[16.9+7.2*u,5.15+3.03*(1-v),.76] for u,v in uv])
    centre=front.mean(0)
    for i,a in enumerate(front):
        j=(i+1)%len(front)
        mesh.add("library inscription",Surface([centre,a,front[j]],[(0,0,1)]*3,[uv.mean(0),uv[i],uv[j]],[[0,1,2]]))
        b=front[j];inset=np.array([0,0,-.92])
        quad(mesh,"granite",[a,b,b+inset,a+inset])
    return mesh


def build(source,destination,paving_detail=None):
    materials,bank,photo=photograph_patches(source)
    charts=stair_charts()
    atlas,ranges,coverage,paving,paving_size=stone_atlas(photo,charts,PHOTO_EYE,PHOTO_ROTATION,PHOTO_FOCAL,STAIR_CROP_Y)
    encoded=io.BytesIO()
    Image.fromarray(atlas).save(encoded,format="JPEG",quality=94,subsampling=0)
    stone={"color":(1,1,1),"roughness":.92,"textures":{"base":(encoded.getvalue(),"image/jpeg")}}
    materials["photographed stair tread"]=materials["stair riser"]=stone
    if paving_detail:
        # Retain stone grain and joints. Broad colour and illumination come from the registered aerial image.
        gray=cv2.cvtColor(paving,cv2.COLOR_RGB2GRAY).astype(np.float32)
        detail=np.clip(128 + 2.8*(gray-cv2.GaussianBlur(gray,(0,0),12)),0,255).astype(np.uint8)
        Image.fromarray(np.dstack([paving,detail])).save(paving_detail,format="WEBP",lossless=True,method=6,exact=True)
    columns,rows=window_openings(bank)
    doc=Gltf("AeroDT photographed Sanghuh Memorial Library")
    doc.root("Sanghuh Memorial Library")
    for side in range(4):
        mesh=elevation(columns,rows,side==0)
        angle=side*np.pi/2
        rotation=np.array([[np.cos(angle),0,np.sin(angle)],[0,1,0],[-np.sin(angle),0,np.cos(angle)]])
        # The shape surveyed at roof level differs by 56 cm between its two axes.
        transform=np.diag([1,1,DEPTH/WIDTH])@rotation
        offset=(np.diag([1,1,DEPTH/WIDTH])@(rotation@np.array([0,0,WIDTH/2]))) - np.array([0,0,DEPTH/2])
        for material,parts in mesh.by_material.items():
            mesh.by_material[material]=[part.transformed(transform,offset) for part in parts]
        doc.mesh(["Photographed entrance","East elevation","North elevation","West elevation"][side],mesh,materials,
                 extras={"surveyElevation": ["front","east","north","west"][side]})
    # The recessed storey continues behind the columns on all four sides.
    # Close the setback between the thin photographed elevations and the survey roof.
    interior = Mesh()
    interior.add("lobby glazing",box((-27.8,-.05,-DEPTH+8.65),(27.8,27.0,-8.65),uv_scale=.21))
    interior.add("eave recess",box((-28.55,26.95,-DEPTH+6.92),(28.55,32.58,-6.92),uv_scale=.17))
    doc.mesh("Enclosed recessed storeys",interior,materials)
    doc.mesh("Entrance stair flights",entrance_steps(charts,ranges),materials)
    doc.mesh("Sanghuh Memorial Library inscription",entrance_inscription(),materials)
    add_landing(doc, materials, photo, PHOTO_EYE, PHOTO_ROTATION, PHOTO_FOCAL)
    doc.doc["extensionsUsed"]=["KHR_materials_unlit"]
    for mat in doc.doc["materials"]:
        mat["extensions"]={"KHR_materials_unlit":{}}
        mat["doubleSided"]=True
    doc.doc["asset"].update(copyright=ATTRIBUTION,extras={
        "source":SOURCE_PAGE, "source_width_px":photo.shape[1], "license":"https://creativecommons.org/licenses/by-sa/4.0/",
        "vworld_feature":"g52890045901000332183847500", "windows_per_storey":len(columns),"storeys_in_bank":len(rows),
        "eave_width_m":WIDTH,"eave_depth_m":DEPTH,"eave_height_m":EAVE,"photographed_stair_edges":len(STAIR_EDGES),
        "stair_atlas_px":[atlas.shape[1],atlas.shape[0]],"stair_direct_photo_fraction":coverage,
        "paving_sample_m":list(paving_size),
        "registration":"Surveyed roof corners and calibrated frontal photograph. Non-frontal wall colours use the matching survey tile at runtime. Landing silhouettes constrain the front view. Branch depths, pots and sculpture thickness are estimated."
    })
    destination.write_bytes(doc.bytes())


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photograph",type=Path)
    parser.add_argument("destination",type=Path)
    parser.add_argument("--paving-detail",type=Path)
    parser.add_argument("--oblique-photo",type=Path,help="Also export the frontal and K148 photographs and their registered cameras")
    args=parser.parse_args()
    build(args.photograph,args.destination,args.paving_detail)
    if args.oblique_photo:
        write_photo_views(args.photograph,args.oblique_photo,args.destination.parent)

