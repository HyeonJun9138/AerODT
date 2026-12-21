"""Register the tree, planters and stone on the library landing to the February field photograph."""

import io

import cv2
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt

from aircraft_surfaces import Mesh, Surface, box, unit


class LandingPhoto:
    # Coordinates refer to the published 960-wide preview. Keep native source texels.
    crop = np.array([94, 325, 664, 452])

    def __init__(self, image, eye, rotation, focal):
        self.eye, self.rotation, self.focal = eye, rotation, focal
        scale = image.shape[1] / 960
        x0, y0, x1, y1 = np.round(self.crop * scale).astype(int)
        self.rgb = image[y0:y1, x0:x1]

    def point(self, pixel, depth):
        ray = np.append((np.asarray(pixel) - [480, 320]) / self.focal, 1) @ self.rotation
        return self.eye + ray * ((depth - self.eye[2]) / ray[2])

    def uv(self, positions):
        camera = (positions - self.eye) @ self.rotation.T
        pixels = camera[..., :2] / camera[..., 2:] * self.focal + [480, 320]
        return (pixels - self.crop[:2]) / (self.crop[2:] - self.crop[:2])


def material(image, fmt):
    destination = io.BytesIO()
    Image.fromarray(image).save(destination, format=fmt, **({"quality": 95, "subsampling": 0} if fmt == "JPEG" else {}))
    return {"color": (1, 1, 1), "textures": {"base": (destination.getvalue(), "image/" + fmt.lower())}}


def ring_surface(photo, rings):
    """Close both ends of the measured profiles so the ground and orbit cameras see a volume."""
    rings = np.asarray(rings)
    count, width, _ = rings.shape
    positions = np.concatenate((rings.reshape(-1, 3), [rings[0].mean(0), rings[-1].mean(0)]))
    faces = []
    for j in range(width):
        k = (j + 1) % width
        faces.extend([(count * width, k, j), (count * width + 1, (count-1)*width+j, (count-1)*width+k)])
        for i in range(count-1):
            a, b = i * width, (i + 1) * width
            faces.extend([(a+j, a+k, b+j), (a+k, b+k, b+j)])
    faces = np.asarray(faces)
    tri = positions[faces]
    normals = np.zeros_like(positions)
    flat = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    for index in faces.T:
        np.add.at(normals, index, flat)
    return Surface(positions, normals, photo.uv(positions), faces)


def loft(photo, profile, depth, thickness, *, angular=26):
    angles = np.arange(angular) * 2 * np.pi / angular
    rings = []
    for v, left, right in profile:
        centre, radius = (left+right)/2, (right-left)/2
        rings.append([photo.point([centre + radius*np.cos(a), v], depth + thickness*radius*np.sin(a))
                      for a in angles])
    return ring_surface(photo, rings)


def sculpture_depth(photo, profile, thickness):
    """Intersect the two field rays through the right-hand crest, in library metres."""
    # K148 (2011), 1200 x 520 reference grid. Camera fitted to eave ends,
    # window bank edges and canopy using the native 5571 x 2413 photograph.
    rotation=cv2.Rodrigues(np.array([2.62813598,-.14722289,-.62787029]))[0]
    eye=-rotation.T @ np.array([14.64519957,29.60877087,54.15560939])
    oblique=unit(np.r_[(np.array([689.1,400.5])-[634.01823691,186.61522675])/545.38698712,1] @ rotation)
    front=unit(photo.point([310,397],0)-photo.eye)
    a,b=np.linalg.lstsq(np.column_stack((front,-oblique)),eye-photo.eye,rcond=None)[0]
    first,second=photo.eye+a*front,eye+b*oblique
    depth=(first[2]+second[2])/2
    # Keep the whole stone in front of the independently modelled lobby glazing.
    radius=max((right-left)*thickness/2 for _,left,right in profile)
    centre=max(depth,-8.1+radius+.12)
    return centre, {"reference":"Sanghuh library K148 (2011) and February 2025 facade",
                    "rayAngleDeg":float(np.degrees(np.arccos(np.clip(front@oblique,-1,1)))),
                    "raySeparationM":float(np.linalg.norm(first-second)),
                    "unconstrainedDepthM":float(depth),"centreDepthM":float(centre)}


def pine_coverage(photo):
    # The clumps extend across grey granite, glass, and the shaded lobby. Hue and
    # a traced outer silhouette keep those backgrounds out of the leaf texture.
    outline = [(99,380),(105,376),(108,371),(101,367),(111,362),(109,357),
               (122,352),(121,348),(133,342),(148,336),(166,335),(181,332),
               (200,331),(216,333),(234,336),(240,342),(252,344),(268,346),
               (273,352),(283,359),(280,366),(284,371),(281,377),(285,383),
               (284,390),(271,394),(257,399),(244,402),(235,402),(227,400),
               (213,403),(200,398),(190,398),(177,392),(165,394),(153,390),
               (141,393),(126,391),(119,389),(115,401),(105,403),(99,400),
               (100,395),(104,391),(98,388)]
    h, w = photo.rgb.shape[:2]
    scale = np.array([w, h])/(photo.crop[2:]-photo.crop[:2])
    outer = np.zeros((h, w), np.uint8)
    cv2.fillPoly(outer, [np.round((np.asarray(outline)-photo.crop[:2])*scale).astype(np.int32)], 255)
    red, green, blue = np.moveaxis(photo.rgb.astype(float), -1, 0)
    strength = np.minimum((green-blue-2)/6, (red-blue-3)/8)
    alpha = (outer * np.clip(strength, 0, 1)).astype(np.uint8)
    # Pull colour under transparent mip texels from the nearest needle.
    _, nearest = distance_transform_edt(alpha < 60, return_indices=True)
    rgba = np.dstack((photo.rgb[nearest[0], nearest[1]], alpha))
    return alpha, rgba


def pine(photo, alpha):
    tree = Mesh()
    # Branch centre lines traced through visible forks. Depth separation and radii
    # are estimates, with each center still constrained to the measured camera ray.
    paths = [
        [(191,438,-4.1, .43),(185,422,-4,.36),(177,411,-4.3,.3),(168,397,-4.7,.23),(157,382,-4.3,.15),(137,367,-5,.07)],
        [(188,427,-4.1,.33),(188,409,-4.5,.29),(184,395,-4.8,.23),(183,381,-5.2,.15),(175,357,-5.8,.06)],
        [(188,419,-4.2,.32),(196,401,-4.1,.26),(198,389,-3.6,.18),(207,373,-2.7,.12),(220,352,-2.4,.06)],
        [(193,428,-4,.31),(205,413,-3.4,.26),(218,398,-3,.17),(237,382,-3.4,.12),(266,364,-2.4,.06)],
        [(190,435,-4,.32),(210,428,-3.6,.22),(224,414,-4.1,.19),(231,404,-4.7,.15),(243,392,-4.9,.11),(270,384,-5.2,.04)],
        [(183,432,-4.15,.22),(165,425,-3.8,.17),(151,416,-4.1,.13),(141,406,-4.4,.105),(122,402,-4.9,.07),(108,390,-5,.035)],
        [(179,414,-4.3,.19),(166,401,-4.8,.14),(153,397,-5,.11),(143,388,-5.5,.08),(120,382,-6,.04)],
        [(197,400,-4,.18),(211,389,-4.9,.14),(218,377,-5.5,.10),(232,365,-6.2,.05)]]
    for path in paths:
        points = np.asarray([photo.point([u, v], z) for u, v, z, _ in path])
        rings = []
        for p, direction, (_, _, _, radius) in zip(points, np.gradient(points, axis=0), path):
            a = unit(np.cross(direction, [0,0,1]))
            b = unit(np.cross(direction, a))
            rings.append([p + radius*(a*np.cos(t)+b*np.sin(t)) for t in np.arange(10)*2*np.pi/10])
        tree.add("Landing photograph", ring_surface(photo, rings))

    rng = np.random.default_rng(20250226)
    scale = alpha.shape[1] / (photo.crop[2]-photo.crop[0])
    # Keep the photographed branch groups connected between needle sprays. Two
    # depth surfaces enclose the crown; alpha holes expose its branches in orbit.
    density=cv2.resize(alpha,None,fx=1/scale,fy=1/scale,interpolation=cv2.INTER_AREA)
    body=(cv2.GaussianBlur(density,(0,0),1.7)>67).astype(np.uint8)
    distance=cv2.distanceTransform(body,cv2.DIST_L2,5)
    for face in (-1,1):
        points, triangles, lookup = [], [], {}
        for y in range(2,82,2):
            for x in range(4,194,2):
                if body[y,x] == 0:
                    continue
                u,v=photo.crop[:2]+[x,y]
                radius=min(2.8,.22*distance[y,x])
                depth=-4+.8*np.sin(x*.072+y*.083)+face*(.32+radius)
                lookup[x,y]=len(points)
                points.append(photo.point([u,v],depth))
                for neighbours in [[(x-2,y),(x-2,y-2)],[(x-2,y-2),(x,y-2)]]:
                    if all(p in lookup for p in neighbours):
                        triangles.append([lookup[x,y],*[lookup[p] for p in neighbours]])
        points=np.asarray(points)
        tree.add("Pine needles", Surface(points, np.tile([0,0,face],(len(points),1)), photo.uv(points), triangles))
    # Static, closed sprays distributed in depth. Source-facing projections keep
    # the needle gaps; a second viewpoint exposes the physical gaps between boughs.
    for row in np.arange(333, 402, 3.2):
        for col in np.arange(100, 285, 5.4):
            u, v = np.array([col,row]) + rng.uniform(-1.5, 1.5, 2)
            ix, iy = np.round(([u,v]-photo.crop[:2])*scale).astype(int)
            if alpha[iy-3:iy+4, ix-3:ix+4].mean() < 36:
                continue
            spread = np.sqrt(max(.03, 1-((u-190)/98)**2))
            z = -4 + spread*(2.1*np.sin(.099*u + .18*v) + rng.uniform(-1.9,1.9))
            rx, ry = rng.uniform(4.7, 7.2), rng.uniform(2.8, 4.3)
            rings = []
            for factor, dy in [(.12,-1),(.82,-.61),(1,-.14),(.81,.47),(.12,1)]:
                ring = []
                for angle in np.arange(10)*2*np.pi/10:
                    dx = rx*factor*np.cos(angle)
                    ring.append(photo.point([u+dx, v+ry*dy+.08*dx], z+factor*.47*np.sin(angle)))
                rings.append(ring)
            tree.add("Pine needles", ring_surface(photo, rings))
    return tree


def add_landing(doc, materials, image, eye, rotation, focal):
    photo = LandingPhoto(image, eye, rotation, focal)
    alpha, foliage = pine_coverage(photo)
    materials["Landing photograph"] = material(photo.rgb, "JPEG")
    materials["Pine needles"] = material(foliage, "PNG")
    doc.mesh("West landing pine", pine(photo, alpha), materials, extras={"campusLabel": 4})
    doc.doc["materials"][doc.material_index["Pine needles"]].update(alphaMode="MASK", alphaCutoff=.37)

    shrubs, bowls, sculpture = Mesh(), Mesh(), Mesh()
    for offset, yoff, z, scale in [(0, 0, -6.7, 1), (172.5, -.6, -6.5, .96), (306, -4, -5.9, 1.19), (-137, 2.4, -1.2, 1.25)]:
        def shift(rows):
            return [(440+yoff+(v-440)*scale, 332+offset+(l-332)*scale, 332+offset+(r-332)*scale) for v,l,r in rows]
        foliage_profile = [(413.1,330,333),(415,326,336),(419,323,340),(425,321.6,341),
                           (432,321.4,341.2),(435,323,340),(437.7,327.5,335.7),(440,330,333)]
        # Each landing plant uses the pixels of its own photograph footprint.
        if offset == -137:
            foliage_profile = [(414,330,333),(417,324,337),(423,322,340),(435,322,340),(440,328,335)]
        shrubs.add("Landing photograph", loft(photo, shift(foliage_profile), z, .066))
        pot = [(439.2,330,334),(440,324,338),(441,321.5,341),(442,320.8,341.9),
               (443.5,321.2,341.5),(447,324.5,338.5),(448,327,336)]
        bowls.add("Landing photograph", loft(photo, shift(pot), z, .065))

    rock = [(389,299,302),(390.3,297,305),(392.2,292,308),(394,285,309.7),
            (396,282.8,310.2),(399,282,309.3),(402,281.8,306.8),(406,282,303.8),
            (412,281.8,302),(417,282.2,300.4),(420.7,282.6,298.8)]
    depth,registration=sculpture_depth(photo,rock,.079)
    materials["Carved west stone"]=materials["Landing photograph"]
    sculpture.add("Carved west stone", loft(photo, rock, depth, .079))
    # Rectangular plinth, with photo registration on the front and its two returns.
    front = [(274.5,421.1),(306,421.1),(306,428.2),(274.4,428.2)]
    near = np.asarray([photo.point(v,depth+1.18) for v in front])
    far = near - [0,0,2.06]
    for face in [near,far[::-1],*[np.array([near[i],near[(i+1)%4],far[(i+1)%4],far[i]]) for i in range(4)]]:
        normal = np.cross(face[1]-face[0], face[2]-face[0])
        sculpture.add("Landing photograph", Surface(face,[normal]*4,photo.uv(face),[[0,1,2],[0,2,3]]))
    doc.mesh("Landing topiary", shrubs, materials, extras={"campusLabel": 4})
    doc.mesh("Stone planting bowls", bowls, materials)
    doc.mesh("West landing stone sculpture", sculpture, materials, extras={"fieldTriangulation":registration})
    landing = Mesh()
    # The upper terrace supports the planting locations outside the stair fan.
    # Its two visible stone courses register to the pedestal in the frontal image.
    for lo,hi in [((-27.7,-.12,-8.18),(-12.4,4.31,.79)),
                  ((11.9,-.12,-8.18),(23.2,4.68,-2.62)),
                  ((-25.7,4.31,-7.65),(-18.2,5.45,-2.1))]:
        landing.add("granite",box(lo,hi,uv_scale=.34))
    footing=np.concatenate((near,far))
    left,y,back=footing.min(0)
    right,_,front_edge=footing.max(0)
    landing.add("granite",box((left-.18,-.12,back-.13),(right+.18,y+.02,front_edge+.09),uv_scale=.34))
    doc.mesh("Stone landing below the planting",landing,materials)
