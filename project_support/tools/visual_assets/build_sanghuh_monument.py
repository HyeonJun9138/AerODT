"""Reconstruct the University Library Square monument in the surveyed building frame.

Supply the three pinned field photographs in avenue, terrace and oblique order.
The survey beside this file records the registered cameras and independently traced
outlines. The figure is a silhouette intersection. Occluded faces get a sampled
bronze material. The stepped stonework uses dimensions estimated from the photographs.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage
from skimage.measure import marching_cubes

from aircraft_surfaces import Gltf, Mesh, Surface, fan, srgb_to_linear, unit
from library_forecourt_pine import add_pines
from prepare_library_visibility import depth_image

VIEWS = Path(__file__).with_name("sanghuh_monument_views.json")
ASSETS = Path(__file__).resolve().parents[3] / "digital_twin/model_library/visual_assets/environment/urban_photography"
CENTRE = np.array([-.10, 46.63])  # x and z in the library roof frame, metres
STEP = .045


def photographed(rgb, roughness=.87):
    buf = io.BytesIO()
    Image.fromarray(np.asarray(rgb, np.uint8)).save(buf, "JPEG", quality=96, subsampling=0)
    return {"color": (1, 1, 1), "roughness": roughness, "textures": {"base": (buf.getvalue(), "image/jpeg")}}


class Exposure:
    def __init__(self, row, path):
        if hashlib.sha256(path.read_bytes()).hexdigest() != row["sha256"]:
            raise ValueError(f"Unexpected field photograph for {row['id']}")
        self.row = row
        c = row["camera"]
        self.eye, self.rotation = np.array(c["eye"]), np.array(c["world_to_camera"])
        self.principal, self.focal = np.array(c["principal"]), c["focal"]
        rgb = Image.open(path).convert("RGB")
        # The 2008 public-domain file is natively 1013 px wide, including its 3840 px server rendition.
        if row["id"] == "avenue":
            rgb = rgb.resize(tuple(c["resolution"]), Image.Resampling.LANCZOS)
        self.scale = rgb.width / c["resolution"][0]
        self.frame = np.asarray(rgb)
        outline = np.asarray(row["silhouette"])
        low = np.floor(outline.min(0)-3)
        high = np.ceil(outline.max(0)+3)
        start = np.floor(low*self.scale).astype(int)
        end = np.ceil(high*self.scale).astype(int)
        self.start = start
        self.size = end - start
        crop = self.frame[start[1]:end[1], start[0]:end[0]]
        self.mask = np.zeros(crop.shape[:2], np.uint8)
        cv2.fillPoly(self.mask, [np.round((outline*self.scale-start)*16).astype(np.int32)], 1, shift=4)
        self.distance = (ndimage.distance_transform_edt(self.mask) -
                         ndimage.distance_transform_edt(1-self.mask)) / self.scale
        # Extend edge colour into the texture gutter. Bilinear filtering at a
        # silhouette must sample bronze rather than the sky between an arm and the torso.
        interior = ndimage.binary_erosion(self.mask, iterations=max(1, round(self.scale*.8)))
        nearest = ndimage.distance_transform_edt(~interior, return_distances=False, return_indices=True)
        self.color = crop[tuple(nearest)]
        self.samples = self.color[interior]

    def projection(self, positions):
        coords = (np.asarray(positions)-self.eye) @ self.rotation.T
        pixels = self.focal * coords[..., :2] / coords[..., 2:3] + self.principal
        return pixels*self.scale-self.start, coords[..., 2]

    def uv(self, positions):
        pixels, _ = self.projection(positions)
        return pixels / self.size

    def inset(self, projected, part=None):
        pixel, distance = projected
        field=self.distance
        if part is not None:
            mask=np.zeros_like(self.mask)
            outline=np.asarray(self.row["parts"][part])*self.scale-self.start
            cv2.fillPoly(mask,[np.rint(outline*16).astype(np.int32)],1,shift=4)
            field=(ndimage.distance_transform_edt(mask)-ndimage.distance_transform_edt(1-mask))/self.scale
        values = ndimage.map_coordinates(field, pixel[..., ::-1].T, order=1, mode="constant", cval=-24)
        return values * distance / self.focal

    def rectified(self, corners, size):
        to = np.float32([[0, 0], [size[0]-1, 0], [size[0]-1, size[1]-1], [0, size[1]-1]])
        matrix = cv2.getPerspectiveTransform(np.float32(corners)*self.scale, to)
        return cv2.warpPerspective(self.frame, matrix, size, flags=cv2.INTER_CUBIC)


def visual_hull(views):
    axes = [np.arange(a, b, STEP) for a, b in [(-2.5, 2.7), (6.15, 11.35), (44.60, 48.95)]]
    points = np.stack(np.meshgrid(*axes, indexing="ij"), -1)
    flat = points.reshape(-1, 3)
    # The distant views have 60-75 pixels over the figure and uncertain foot
    # correspondences. Leave a small edge tolerance in those distant exposures.
    projections=[v.projection(flat) for v in views]
    field = np.minimum.reduce([v.inset(p)+allowance for v,p,allowance in zip(views,projections,[.035,.052,.008])])
    # A head and a raised hand overlap in the oblique image. Only corresponding
    # parts across the other photographs can support the same volume of bronze.
    parts=[np.minimum.reduce([v.inset(p,name)+allowance for v,p,allowance in
                              zip(views,projections,[.085,.10,.048])]) for name in views[0].row["parts"]]
    field=np.minimum(field,np.maximum.reduce(parts))
    field = ndimage.gaussian_filter(field.reshape(points.shape[:3]), .72)
    vertices, faces, normals, _ = marching_cubes(field, level=0, spacing=(STEP,)*3)
    vertices += [axis[0] for axis in axes]
    return vertices, normals, faces


def source_visibility(view, vertices, faces):
    pixels, depth = view.projection(vertices)
    centre = vertices[faces].mean(axis=1)
    cp, cd = view.projection(centre)
    zbuf = np.full(tuple(view.size[::-1]), np.inf)
    for xy, z in [(pixels, depth), (cp, cd)]:
        x, y = np.clip(np.rint(xy).astype(int), 0, view.size-1).T
        np.minimum.at(zbuf, (y, x), z)
    zbuf = ndimage.minimum_filter(zbuf, size=5)
    x, y = np.clip(np.rint(cp).astype(int), 0, view.size-1).T
    return cd <= zbuf[y, x]+.085


def registered_bronze_atlas(doc, views, triangles):
    """Pack true native colour and the first surface visible to each source camera."""
    width = max(v.size[0] for v in views)+8
    height = sum(v.size[1]+8 for v in views)
    atlas = np.zeros((height,width,4),np.uint8)
    cameras, y = [], 4
    target=srgb_to_linear(np.percentile(views[-1].samples,[25,75],axis=0)/255)
    for v in views:
        w,h = v.size.tolist()
        c = dict(v.row["camera"],resolution=[w,h],principal=(v.principal*v.scale-v.start).tolist(),
                 focal=v.focal*v.scale)
        depth = depth_image(triangles,c)
        valid = (depth[...,2]>0) & (v.mask>0)
        metres = (256*depth[...,0].astype(float)+depth[...,1])*.01
        near,far = float(metres[valid].min()-.1),float(metres[valid].max()+.1)
        patch = atlas[y:y+h,4:4+w]
        patch[...,:3]=v.color
        patch[...,3]=np.where(valid,1+np.rint(254*(metres-near)/(far-near)).clip(0,254),0).astype(np.uint8)
        levels=srgb_to_linear(np.percentile(v.samples,[25,75],axis=0)/255)
        gain=np.clip((target[1]-target[0])/np.maximum(levels[1]-levels[0],.01),.40,2.8)
        bias=(target.mean(axis=0)-gain*levels.mean(axis=0))
        cameras.append(dict(id=v.row["id"],eye=c["eye"],rotation=c["world_to_camera"],gain=gain.tolist(),bias=bias.tolist(),
                            intrinsics=[c["focal"]/w,c["focal"]/h,c["principal"][0]/w,c["principal"][1]/h],
                            rect=[4/width,y/height,w/width,h/height],depth=[near,far]))
        y+=h+8
    out=io.BytesIO()
    Image.fromarray(atlas).save(out,"PNG",optimize=True)
    return {"atlas":doc._texture(out.getvalue(),"image/png"),"cameras":cameras}


def bronze_figure(doc, materials, views):
    vertices, normals, faces = visual_hull(views)
    centres = vertices[faces].mean(axis=1)
    directions = unit(normals[faces].mean(axis=1))
    scores = []
    ref_median = np.median(views[2].samples, axis=0)
    ref_scale = np.percentile(views[2].samples, 76, axis=0)-np.percentile(views[2].samples, 24, axis=0)
    names = []
    for view, weight in zip(views, [.80, .83, 1.08]):
        score = np.sum(unit(view.eye-centres)*directions, axis=1)*weight
        score[~source_visibility(view, vertices, faces)] = -1
        scores.append(score)
        color = view.color
        if view != views[2]:
            span = np.percentile(view.samples, 76, axis=0)-np.percentile(view.samples, 24, axis=0)
            color = (color.astype(float)-np.median(view.samples, axis=0))*np.clip(ref_scale/np.maximum(span, 1), .55, 1.55)+ref_median
        name = "Bronze photograph " + view.row["id"]
        materials[name] = photographed(np.clip(color, 0, 255))
        names.append(name)
    scores = np.array(scores)
    best = scores.argmax(axis=0)
    best[scores.max(axis=0) < .13] = len(views)
    names.append("Bronze patina")
    materials[names[-1]] = {"color": ref_median/255, "roughness": .73, "metallic": .22}
    mesh = Mesh()
    for i, name in enumerate(names):
        ids, remap = np.unique(faces[best == i], return_inverse=True)
        if len(ids):
            uv = views[i].uv(vertices[ids]) if i < len(views) else np.zeros((len(ids), 2))
            mesh.add(name, Surface(vertices[ids], normals[ids], uv, remap.reshape(-1, 3)))
    node=doc.mesh("Yoo Seok-chang bronze", mesh, materials, extras={"campusLabel": 5,
             "photoFaces": {k: int((best == i).sum()) for i, k in enumerate(names)},
             "method": "Three registered field silhouettes; photo colour on camera-visible faces"})
    return node,vertices[faces]


def quad(mesh, material, points, uv, outward):
    pts = np.array(points)
    mesh.add(material, Surface(pts, np.tile(outward, (4, 1)), uv, [[0, 1, 2], [0, 2, 3]]))


def ring_part(mesh, bottom, top, sides, material, *, start=0, span=360, origin=CENTRE, joint=1.6):
    """A ring profile in (radius, height) order with physical top, bevel and riser normals."""
    r0, y0 = bottom
    r1, y1 = top
    angles = np.radians(np.linspace(start, start+span, sides+1))
    def ring(r, y):
        return np.c_[origin[0]+r*np.sin(angles), np.full(len(angles), y), origin[1]+r*np.cos(angles)]
    lo, hi = ring(r0, y0), ring(r1, y1)
    for k, (a, b) in enumerate(zip(angles, angles[1:])):
        pts = np.array([lo[k], lo[k+1], hi[k+1], hi[k]])
        a_mid = (a+b)/2
        normal = unit([(y1-y0)*np.sin(a_mid), r0-r1, (y1-y0)*np.cos(a_mid)])
        if abs(r1-r0) > abs(y1-y0):
            uv = pts[:, [0, 2]] / [4.0, .67]
        else:
            u0, u1 = np.array([a, b])*max(r0, r1)/joint
            uv = [(u0, -y0), (u1, -y0), (u1, -y1), (u0, -y1)]
        quad(mesh, material, pts, uv, normal)
    return hi


def top_cap(mesh, material, radius, y, sides):
    a = np.arange(sides)*2*np.pi/sides
    pts = np.c_[CENTRE[0]+radius*np.sin(a), np.full(sides, y), CENTRE[1]+radius*np.cos(a)]
    mesh.add(material, fan(pts, [0, 1, 0], pts[:, [0, 2]] / [4.0, .67]))


def stonework(doc, materials, oblique):
    gray = np.asarray(Image.open(ASSETS/"sanghuh_paving.webp").convert("RGB"))
    # One slab course from the actual landing. A narrow edge makes the joints readable from above.
    tile = gray[round(gray.shape[0]*.23):round(gray.shape[0]*.64)].copy()
    tile[-2:] = (tile[-2:].astype(float)*.78).astype(np.uint8)
    materials["Paved granite"] = photographed(tile)
    materials["Grey dressed stone"] = photographed(oblique.rectified(
        [[435, 392], [447, 392], [445, 433], [431, 433]], (48, 146)))
    materials["Carved relief"] = photographed(oblique.rectified(
        [[479.8, 385.3], [497.5, 389.0], [496.4, 436.8], [474.8, 435.0]], (72, 175)))
    materials["Drum inscription"] = photographed(oblique.rectified(
        [[420.9, 381.0], [437.3, 379.4], [436.7, 384.1], [420.9, 385.2]], (60, 19)))
    stairs = Mesh()
    # The surrounding urban terrain is level. Feather its raised square to the
    # existing paving instead of leaving a vertical gap beneath the four visible steps.
    profile = [(14.0, .012), (10.28, 1.65)]
    for i in range(4):
        radius, height = 10.28-.50*i, 1.65+.166*i
        profile.extend([(radius, height+.137), (radius-.026, height+.166), (radius-.50, height+.166)])
    for lower, upper in zip(profile, profile[1:]):
        ring_part(stairs, lower, upper, 96, "Paved granite")
    top_cap(stairs, "Paved granite", profile[-1][0], profile[-1][1], 96)
    doc.mesh("Circular granite forecourt steps", stairs, materials, extras={"campusLabel": 6, "courses": 4})
    drum = Mesh()
    profile = [(2.74, 2.314), (2.74, 2.55), (2.48, 2.55), (2.48, 2.78),
               (1.58, 2.78), (1.58, 3.04), (1.29, 3.04), (1.29, 3.23),
               (1.14, 3.28), (1.07, 5.96), (1.18, 6.03), (1.21, 6.10),
               (1.21, 6.42), (1.04, 6.44), (.86, 6.59), (.63, 6.69), (.36, 6.81)]
    for lower, upper in zip(profile, profile[1:]):
        ring_part(drum, lower, upper, 8, "Grey dressed stone", start=-22.5)
    top_cap(drum, "Grey dressed stone", profile[-1][0], profile[-1][1], 8)
    # The forward face carries the small rectangular engraved name plate.
    z = CENTRE[1]+1.095
    quad(drum, "Drum inscription", [[-.60,5.12,z],[.35,5.12,z],[.35,5.38,z],[-.60,5.38,z]],
         [[0,1],[1,1],[1,0],[0,0]], [0,0,1])
    doc.mesh("Octagonal inscribed stone pedestal", drum, materials, extras={"campusLabel": 5})
    wings = Mesh()
    for side in (-1, 1):
        angle = side*77
        axis = np.array([np.cos(np.radians(angle)), 0, -np.sin(np.radians(angle))])
        radial = np.array([np.sin(np.radians(angle)), 0, np.cos(np.radians(angle))])
        base = np.array([CENTRE[0], 2.72, CENTRE[1]])+2.10*radial
        corners = np.array([base-axis*.78, base+axis*.78, base+axis*.78+[0,2.46,0], base-axis*.78+[0,2.46,0]])
        back = corners-radial*.40
        quad(wings, "Carved relief", corners, [[0,1],[1,1],[1,0],[0,0]], radial)
        quad(wings, "Grey dressed stone", back, [[0,1],[1,1],[1,0],[0,0]], -radial)
        for i, normal in enumerate(([0,-1,0],axis,[0,1,0],-axis)):
            j=(i+1)%4
            quad(wings, "Grey dressed stone", [corners[i], corners[j], back[j], back[i]],
                 [[0,1],[1,1],[1,0],[0,0]], normal)
    doc.mesh("Flanking carved stone panels", wings, materials, extras={"campusLabel": 5})


def planted_terrace(doc, materials, terrace, pine_source):
    # Four forked pines stand in the raised bed behind the monument in the terrace
    # exposure. Their compact crowns and trunk spacing are estimated from that view.
    grass = terrace.rectified([[641,647],[657,647],[657,657],[641,657]], (52,32))
    grass = np.concatenate((grass,grass[:,::-1]),axis=1)
    grass = np.concatenate((grass,grass[::-1]),axis=0)
    materials["Forecourt planting"] = photographed(grass)
    bed, cx, cz = Mesh(), CENTRE[0], CENTRE[1]-.60
    theta = np.linspace(-np.pi/2, np.pi/2, 49)
    outline = np.c_[cx+7.15*np.sin(theta), np.full(len(theta),2.72), cz-5.40*np.cos(theta)]
    # The forward edge bends behind the plinth and leaves its stone returns exposed.
    inner = np.c_[cx+6.92*np.sin(theta[::-1]), np.full(len(theta),2.72), cz-1.65*np.cos(theta[::-1])]
    ring = np.concatenate([outline,inner])
    for i,p in enumerate(ring):
        q=ring[(i+1)%len(ring)]
        n=unit(np.cross(q-p,[0,1,0]))
        quad(bed,"Grey dressed stone",[p-[0,.42,0],q-[0,.42,0],q,p],
             [[0,1],[1,1],[1,0],[0,0]],-n)
    for a,b,c,d in zip(outline[:-1],outline[1:],inner[-2::-1],inner[:0:-1]):
        points=np.array([a,b,c,d])
        quad(bed,"Forecourt planting",points,points[:,[0,2]]/[.85,.5],[0,1,0])
    doc.mesh("Raised pine bed",bed,materials,extras={"campusLabel":4})
    add_pines(doc,materials,pine_source,cx,cz)


def build(paths, destination, pine_source):
    rows = json.loads(VIEWS.read_text("utf8"))
    views = [Exposure(row, path) for row, path in zip(rows, paths, strict=True)]
    doc, materials = Gltf("AeroDT Sanghuh field photograph reconstruction"), {}
    doc.root("Sanghuh Library Square monument")
    node,triangles=bronze_figure(doc, materials, views)
    stonework(doc, materials, views[-1])
    planted_terrace(doc, materials, views[1], pine_source)
    doc.doc["nodes"][node]["extras"]["fieldPhotographs"]=registered_bronze_atlas(doc,views,triangles)
    doc.doc["extensionsUsed"] = ["KHR_materials_unlit"]
    for m in doc.doc["materials"]:
        if m["name"].startswith("Bronze photograph") or m["name"] in (
                "Carved relief", "Drum inscription"):
            m["extensions"] = {"KHR_materials_unlit": {}}
    doc.doc["asset"]["copyright"] = ("Marcopolis (public domain), Konkukeditor and Gyuwon Lee (Sadopaul) "
                                    "(CC BY-SA 4.0). Pine Tree 01 by Poly Haven (CC0). Photo-derived mesh and textures CC BY-SA 4.0.")
    doc.doc["scenes"][0]["extras"] = {"coordinateFrame": "Sanghuh building, metres, Y up, +Z towards square",
        "sources": [dict(source=v.row["source"], author=v.row["author"], license=v.row["license"]) for v in views],
        "planting": "Poly Haven Pine Tree 01 A, CC0, adapted for the photographed forecourt. https://polyhaven.com/a/pine_tree_01",
        "rearSurface": "Silhouette-constrained shape with representative patina; no back photograph",
        "stonework": "Dimensions inferred from field photographs and the aerial plaza footprint"}
    destination.write_bytes(doc.bytes())


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("photographs", type=Path, nargs=3)
    ap.add_argument("--pine-source", type=Path, help="Directory prepared by library_forecourt_pine.py --fetch")
    ap.add_argument("--output", type=Path, default=ASSETS/"sanghuh_monument.glb")
    args = ap.parse_args()
    build(args.photographs, args.output, args.pine_source or args.photographs[0].parent)

