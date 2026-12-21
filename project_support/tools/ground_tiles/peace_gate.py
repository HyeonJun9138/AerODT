"""Build Olympic Park's World Peace Gate for the drone field.

Run with Python, NumPy and Pillow from any directory. Dimensions and plan use the flight model.
The four painted panels are original, stylised interpretations, not copies of the murals.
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
from digital_twin.model_library import peace_gate as gate  # noqa: E402

OUT = ROOT / "digital_twin/model_library/visual_assets/environment/ground_structures/olympic_park"
L, A, B = gate.HALF_LENGTH, gate.AISLE, gate.PIER_EDGE
TAU = 2 * math.pi


def cladding(stone):
    """Four courses of flamed granite, or folded, standing-seam metal roof panels."""
    image = Image.new("RGB", (512, 512))
    d = ImageDraw.Draw(image)
    rng = np.random.default_rng(1988)
    for i in range(4):
        for j in range(4):
            x, y = i * 128, j * 128
            shade = int(rng.integers(-6, 7))
            if stone:
                d.rectangle((x, y, x + 127, y + 127), fill=(211 + shade, 209 + shade, 200 + shade))
                d.rectangle((x, y + 84, x + 127, y + 127), fill=(132 + shade, 133 + shade, 133 + shade))
                d.line((x, y + 84, x + 128, y + 84), fill="#666661")
            else:
                d.rectangle((x, y, x + 127, y + 127), fill=(217 + shade, 217 + shade, 211 + shade))
                for seam in (0, 32, 64, 96):
                    d.line((x + seam + 1, y, x + seam + 1, y + 127), fill="#afb1ac", width=2)
                    d.line((x + seam + 3, y, x + seam + 3, y + 127), fill="#f9f9f5")
            d.line((x, y, x, y + 128), fill="#85827d")
            d.line((x, y, x + 128, y), fill="#8f8e88")
            d.line((x, y + 1, x + 128, y + 1), fill="#f5f5f1")
    grain = rng.normal(0, 7 if stone else 2, (512, 512, 1))
    return Image.fromarray((np.asarray(image) + grain).clip(0, 255).astype(np.uint8))


def painted_wings():
    """Two panels per wing. Broad red and blue bands, broken lozenges and four flowing animal motifs."""
    atlas = Image.new("RGB", (2048, 2048))
    rng = np.random.default_rng(88)
    red, blue, ivory = "#ba2033", "#183b8f", "#f7edd4"
    ink, gold, jade, sky = "#242341", "#f3b561", "#3ac0ae", "#96e3ea"
    for motif in range(4):
        face, wing = divmod(motif, 2)
        im = Image.new("RGB", (1024, 1024), ivory)
        d = ImageDraw.Draw(im)
        rim, band = (blue, red) if face else (red, blue)
        left, right = (band, rim) if wing == 0 else (rim, band)
        d.rectangle((0, 0, 170, 1024), fill=rim)
        d.rectangle((335, 0, 544, 1024), fill=left)
        d.rectangle((544, 0, 735, 1024), fill=right)
        d.polygon([(820, 1024), (820, 690), (856, 690), (856, 300), (812, 300), (812, 0),
                   (1024, 0), (1024, 1024)], fill=rim)
        for x0, width in [(175, 158), (741, 99)]:
            for j in range(27):
                for i in range(1 if wing == 0 else 2, width // 30 + 1):
                    if wing == 0 and rng.random() < .57:
                        continue
                    x, y = x0 + i * 31 - 12 + rng.uniform(-6, 6), j * 40 + rng.uniform(-9, 9)
                    turn = rng.uniform(.25, 1.22)
                    d.polygon([(x + 20 * math.cos(turn + k * TAU / 4), y + 23 * math.sin(turn + k * TAU / 4))
                               for k in range(4)], fill=rng.choice([rim, ink, band, "#434557"]))
        # Tapered calligraphic strokes along quadratic Bezier curves.
        def stroke(p, q, r, width, colour):
            t = np.linspace(0, 1, 48)[:, None]
            curve = (1 - t)**2 * p + 2 * t * (1 - t) * q + t**2 * r
            tangent = np.gradient(curve, axis=0)
            normal = tangent[:, ::-1] * [-1, 1] / np.linalg.norm(tangent, axis=1)[:, None]
            offset = normal * (np.sin(t * math.pi) ** .7 * width)
            d.polygon([tuple(v) for v in np.vstack((curve + offset, (curve - offset)[::-1]))], fill=colour)

        body = [sky, "#ff9264", ivory, jade][motif]
        for j in range(7):
            stroke((388, 480), (740 + j * 26, 290 + j * 36), (470 + j * 52, 1035 - 12 * j),
                   32 - 2 * j, [gold, ink, body, sky, ink, jade, gold][j])
        stroke((310, 380), (720, 300), (375, 840), 87, ink)
        stroke((305, 375), (682, 338), (380, 832), 48, body)
        for j in range(6):
            stroke((500, 616), (275 + j * 6, 812), (223 + j * 25, 375 + j * 39),
                   22 - j, [gold, ink, jade, ink, ivory, body][j])
        # Crests, claws and swept wings distinguish the four quadrants.
        for j in range([3, 7, 4, 2][motif]):
            stroke((471, 450 + j * 21), (510 + j * 29, 317 + j * 46),
                   (753 + j * 8, 123 + j * 47 + 42 * motif), 34 - j * 2, [ivory, gold, ink, body][j % 4])
        for j in range(3):
            stroke((337, 363), (396 + 31 * j, 232), (338 + j * 44, 110 + motif * 24), 14, [jade, body, gold][j])
        d.ellipse((287, 298, 414, 442), fill=ink)
        d.ellipse((295, 307, 409, 427), fill=body)
        if motif == 1:  # vermilion bird
            d.polygon([(340, 342), (221, 368), (318, 402)], fill=gold)
        else:
            d.ellipse((224, 351, 348, 411), fill=body)
            d.ellipse((222, 352, 250, 373), fill=ink)
            stroke((230, 384), (289, 405), (352, 376), 8, ink)
            if motif == 0:  # dragon horns and whiskers
                for j in (0, 1):
                    stroke((312, 342), (231 - j*55, 257), (282-j*84, 90), 10, gold)
                    stroke((251, 382), (124, 319), (150-j*23, 457), 6, ivory)
            elif motif == 2:  # striped tiger
                for j in range(6):
                    stroke((385+j*27, 336+j*13), (430+j*18, 378+j*18), (370+j*29, 414+j*20), 12, ink)
            else:  # tortoise shell, serpent
                for j in range(4):
                    d.arc((345+22*j, 417+22*j, 711-22*j, 777-22*j), 115, 430, fill=[gold, ink, sky, jade][j], width=18)
                stroke((433, 680), (866, 571), (484, 368), 18, gold)
        d.ellipse((320, 345, 351, 376), fill=ink)
        d.ellipse((326, 350, 337, 362), fill=ivory)
        for j in range(4):
            stroke((363, 426), (246, 440 + j * 28), (215, 410 + j * 34), 7, [ink, ivory][j % 2])
        for j in range(1, 16):
            d.line((j * 64, 0, j * 64, 1024), fill="#3b3941", width=1)
        for j in range(1, 9):
            d.line((0, j * 119, 1024, j * 119), fill="#343437", width=2)
        atlas.paste(im, (wing * 1024, face * 1024))
    return atlas


def wings():
    mesh = Mesh()
    for side in (-1, 1):
        for end in (-1, 1):
            ys = np.linspace(0, end * L, 33)
            for height, normal, mat in [(gate.crown, 1, "standing_seam"), (gate.soffit, -1, "guardians")]:
                points = [[(x * side, y, height(y)) for x in (A, gate.edge(y))] for y in ys]
                if normal == 1:
                    uv = [[(x / 6, y / 12) for x, y, _ in row] for row in points]
                else:
                    uv = [[((int(side > 0) + u) / 2, (int(end > 0) + 1 - abs(y) / L) / 2)
                           for u in (0., 1.)] for y in ys]
                mesh.surface(points, (0, 0, normal), mat, uv)
            for edge, outside in [(lambda y: A, -1), (gate.edge, 1)]:
                mesh.surface([[(side * edge(y), y, h(y)) for h in (gate.soffit, gate.crown)] for y in ys],
                             (side * outside, 0, 0), "fascia",
                             [[(y/6, h(y)/10) for h in (gate.soffit, gate.crown)] for y in ys])
            y = end * L
            mesh.surface([[(side * x, y, h(y)) for x in (A, gate.HALF_WIDTH)] for h in (gate.soffit, gate.crown)],
                         (0, end, 0), "fascia", [[(0, .4), (1.25, .4)], [(0, 0), (1.25, 0)]])
            mesh.box(side*A, side*gate.HALF_WIDTH, y-end*.055, y, 22.61, 22.65, colour=(.32, .31, .28))
    return mesh.node("Curved wings and painted soffits")


def piers():
    mesh = Mesh()
    dark, trim = (.015, .022, .03), (.38, .37, .34)
    for side in (-1, 1):
        for end in (-1, 1):
            # A recessed vertical window divides the granite face at each end.
            z0, z1 = -.9, 21.94
            face = end * 18.10
            start = end * gate.SIDE_OPENING
            mesh.box(side*A, side*B, start, face-end*.21, z0, gate.SIDE_CLEARANCE, "granite")
            for x0, x1 in [(A, 7.29), (7.91, B)]:
                mesh.box(side*x0, side*x1, face-end*.21, face, z0, z1, "granite")
            mesh.box(side*7.29, side*7.91, face-end*.21, face-end*.12, .71, z1, colour=dark)
            for z in (0, 21.55):
                mesh.box(side*7.29, side*7.91, face-end*.21, face, z-.8, z+.78, "granite")
            for z in np.arange(1.8, 21.3, 1.8):
                mesh.box(side*7.29, side*7.91, face-end*.16, face-end*.08, z, z+.058, colour=trim)
            # Stone spandrel following the concave underside. Only the two end legs reach the ground.
            ys = np.linspace(0, face-end*.21, 33)
            for x, outward in [(A, -1), (B, 1)]:
                mesh.surface([[(side*x, y, z) for z in (gate.SIDE_CLEARANCE, gate.soffit(y)+.02)] for y in ys],
                             (side*outward, 0, 0), "granite",
                             [[(y/4.65, -z/3.6) for z in (gate.SIDE_CLEARANCE, gate.soffit(y)+.02)] for y in ys])
            mesh.box(side*A, side*B, face-end*.21, face, z1, 22.25, "granite")
            mesh.box(side*A, side*B, start, start+end*.035, gate.SIDE_CLEARANCE-.11, gate.SIDE_CLEARANCE, colour=trim)
            for exterior in (-1, 1):
                x = side * (B if exterior == 1 else A)
                dx = side * exterior
                mesh.box(x, x+dx*.23, end*.5, end*4.55, 9.95, 14.5, "granite")
                mesh.box(x+dx*.23, x+dx*.25, end*.87, end*4.18, 10.38, 14.03, colour=dark)
                for y in (1.73, 2.53, 3.33):
                    mesh.box(x+dx*.25, x+dx*.32, end*y, end*(y+.075), 10.38, 14.03, colour=trim)
        mesh.surface([[(side*x, y, gate.SIDE_CLEARANCE) for x in (A, B)]
                      for y in (-gate.SIDE_OPENING, gate.SIDE_OPENING)], (0, 0, -1), colour=trim)
    return mesh.node("Granite piers and side portals")


def lintels():
    mesh = Mesh()
    for end in (-1, 1):
        y = end * gate.BEAM_OUT
        mesh.box(-A, A, end*gate.BEAM_IN, y, gate.BEAM_BOTTOM, gate.BEAM_TOP, "fascia")
        # Five bevelled, interlaced enamel hoops. The blue ring is on the viewer's left on either face.
        for section, (x, z) in enumerate([(-2.52, 18.), (0., 18.),
                                           (2.52, 18.), (-1.26, 16.97), (1.26, 16.97)]):
            colour = (1, 1, 1)
            angles = np.linspace(0, TAU, 49)
            for inner, outer, y0, y1, normal, tint in [
                    (1.1, 1.1, .0, .19, (1, 0, 0), colour),
                    (.86, .86, .0, .19, (-1, 0, 0), colour),
                    (.86, 1.1, .0, .0, (0, -end, 0), colour),
                    (.86, 1.1, .19, .19, (0, end, 0), colour),
                    (1.1, 1.077, .19, .205, (0, end, 0), (.77, .55, .23))]:
                points = []
                for a in angles:
                    weave = (.066 if z == 18 else -.066) * math.sin(a * 2)
                    points.append([(r*math.cos(a) - x*end, y + end*(offset+.06+weave), z + r*math.sin(a))
                                   for r, offset in ((inner, y0), (outer, y1))])
                mesh.surface(points, normal, "rings", np.tile(((section+.5)/5, .5), (len(points), 2, 1)), tint)
    return mesh.node("Twin lintels and rings")


def hearth():
    mesh = Mesh()
    stone, bronze = (.42, .405, .36), (.25, .104, .037)
    radius = gate.HEARTH_RADIUS
    profile = [(radius, -.8), (radius, .16), (1.55, .16), (1.55, .32), (1.24, .32),
               (1.24, .46), (.46, .48), (.81, .82), (.81, gate.HEARTH_HEIGHT), (.01, .83)]
    for j, (a, b) in enumerate(zip(profile, profile[1:])):
        mesh.surface([[(r*math.cos(t), r*math.sin(t), z) for r, z in (a, b)] for t in np.linspace(0, TAU, 49)],
                     (b[1]-a[1], 0, a[0]-b[0]), colour=stone if j < 6 else bronze)
    for k in range(7):
        angle = k * TAU / 7
        x, y = .19 * math.cos(angle), .19 * math.sin(angle)
        mesh.surface([[(x + r*math.cos(t) + shift, y + r*math.sin(t), z) for t in np.linspace(0, TAU, 9)]
                      for r, z, shift in [(.07, .83, 0), (.135, 1., -.06), (.055, 1.2, .03),
                                          (.003, 1.51 + .18*math.cos(k*3), -.03)]],
                     (1, 0, 0), "flame")
    return mesh.node("Eternal flame")


def paving():
    rng = np.random.default_rng(88)
    a = np.empty((512, 512, 3))
    for i in range(8):
        for j in range(8):
            a[i*64:i*64+64, j*64:j*64+64] = [190, 181, 168] + rng.normal(0, 3, 1)
    a += rng.normal(0, 8, (512, 512, 1))
    a[::64] *= .67
    a[:, ::64] *= .67
    return Image.fromarray(a.clip(0, 255).astype(np.uint8))


def forecourt():
    mesh = Mesh()
    # A shallow paved apron with inset border courses and fine, darker panels on the centreline.
    mesh.box(-26, 26, -21, 21, -.75, .086, "paving")
    for side in (-1, 1):
        mesh.box(side*3.63, side*3.88, -21, 21, .086, .093, "paving", (.48, .49, .5))
        mesh.box(side*9, side*10.2, -21, 21, .086, .093, "paving", (.65, .66, .67))
        for end in (-1, 1):
            mesh.box(side*(A-.14), side*(B+.14), end*7.36, end*18.29, .08, .4, "granite", (.72, .72, .72))
    return mesh.node("Peace Plaza paving")


def main():
    site = json.loads((ROOT / "data/simulation/drone/places/olympic_park.json").read_text(encoding="utf-8"))
    origin, grid = site["origin"], site["terrain"]
    lon, lat = origin["longitude"], origin["latitude"]
    i, j = [grid["half_cells"] + v/grid["spacing_m"] for v in (gate.NORTH, gate.EAST)]
    ground = origin["height_m"] + sum(grid["rise_m"][ii][jj] * (1-abs(ii-i)) * (1-abs(jj-j))
                                       for ii in (int(i), int(i)+1) for jj in (int(j), int(j)+1))
    east, north, up = enu_frame(lon, lat)
    frame = np.eye(4)
    frame[:3, 0] = gate.S*east - gate.C*north
    frame[:3, 1] = gate.C*east + gate.S*north
    frame[:3, 2] = up
    frame[:3, 3] = ecef(lon, lat, ground) + gate.NORTH*north + gate.EAST*east
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "structures.glb"
    palette = {"paving": finish(paving(), .14), "granite": finish(cladding(True), .38), "standing_seam": finish(cladding(False), .13),
               "guardians": finish(painted_wings(), .32),
               "enamel": finish(Image.new("RGB", (4, 4), "white"), 0, .38),
               "flame": finish(Image.new("RGB", (4, 4), "#ff8519"), 1.)}
    rings = Image.new("RGB", (320, 48))
    d = ImageDraw.Draw(rings)
    for i, fill in enumerate(("#008ddd", "#1e1f23", "#ee2530", "#ffaf0a", "#00924c")):
        d.rectangle((64*i, 0, 64*i + 63, 47), fill=fill)
    palette["rings"] = finish(rings, .36, .32)
    fascia = Image.new("RGB", (512, 128), "#e3e3dd")
    d = ImageDraw.Draw(fascia)
    for x in range(0, 512, 128):
        d.line((x, 0, x, 128), fill="#99988e", width=2)
    palette["fascia"] = finish(fascia, .43)
    tree_glb.glb([wings(), piers(), lintels(), hearth(), forecourt()], "", path, palette=palette)
    tiles = {"asset": {"version": "1.1", "generator": "AeroDT ground_tiles/peace_gate"}, "geometricError": 200,
             "root": {"boundingVolume": {"sphere": [0, 0, 12, 40]}, "geometricError": 0, "refine": "ADD",
                      "transform": frame.T.ravel().tolist(), "content": {"uri": path.name}}}
    version = hashlib.sha256(path.read_bytes() + json.dumps(tiles).encode()).hexdigest()[:12]
    meta = {"schema_version": 1, "version": version, "items": [
        {"kind": "gate", "name": gate.NAME, "height_m": gate.HEIGHT, "ground_h": round(ground, 2),
         "source": "올림픽공원 안내 및 건물대장의 외곽선 기준. 아치 단면·개구부는 사진으로 추정, 사신도는 재해석.",
         "reference": "https://www.ksponco.or.kr/menu.es?mid=a20107010000"}], "credit": "AeroDT"}
    index_path = OUT.parent / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    index["places"][site["id"]] = {"version": version, "center": [lon, lat]}
    for dest, data in [(OUT / "tileset.json", tiles), (OUT / "structures.json", meta), (index_path, index)]:
        dest.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    print(OUT.name, version, path.stat().st_size)


if __name__ == "__main__":
    main()
