"""Blender 5.3 background build for road_signals.py. Metres, +Z up, -Y faces the street.

blender --background --factory-startup --python-exit-code 1 --python tools/ground_tiles/road_signal_models.py
"""
import json
import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]
KIT = ROOT / 'data/workspace/road_signals/kit.json'
INK = '243541'
ALU = 'a5b6bd'
BLUE = '0876ae'
EDGE = '5d7381'
GOLD = 'ffc34d'


class Part:
    """Join the bevels, castings and rails before copying a fixture to any site."""

    def __init__(self):
        self.mesh = bmesh.new()
        self.colours = []

    def shape(self, centre, size, colour, bevel=0, tilt=0, sides=0):
        m = self.mesh
        if sides:
            vertices = bmesh.ops.create_cone(m, cap_ends=True, cap_tris=False, segments=sides,
                                             radius1=size[0], radius2=size[1], depth=size[2])['verts']
        else:
            vertices = bmesh.ops.create_cube(m, size=1)['verts']
            bmesh.ops.scale(m, vec=Vector(size), verts=vertices)
        bmesh.ops.rotate(m, cent=Vector(), matrix=Matrix.Rotation(tilt, 3, 'X'), verts=vertices)
        bmesh.ops.translate(m, vec=Vector(centre), verts=vertices)
        if colour not in self.colours:
            self.colours.append(colour)
        for v in vertices:
            for f in v.link_faces:
                f.material_index = self.colours.index(colour)
        if bevel:
            edges = list(dict.fromkeys(e for v in vertices for e in v.link_edges))
            bmesh.ops.bevel(m, geom=edges, offset=bevel, segments=2, affect='EDGES', clamp_overlap=True)

    def export(self):
        m = self.mesh
        bmesh.ops.triangulate(m, faces=list(m.faces))
        m.normal_update()
        result = {'position': [], 'normal': [], 'color': [], 'index': []}
        lookup = {}
        for face in m.faces:
            if face.calc_area() <= 1e-10:
                continue
            colour = self.colours[face.material_index]
            rgb = [round((c/255)**2.2, 5) for c in bytes.fromhex(colour)]
            normal = face.normal
            for vertex in face.verts:
                key = (vertex, tuple(round(c, 4) for c in normal), colour)
                if key not in lookup:
                    lookup[key] = len(lookup)
                    for name, xyz in [('position', vertex.co), ('normal', normal)]:
                        result[name].append([round(xyz[0], 6), round(xyz[2], 6), round(-xyz[1], 6)])
                    result['color'].append(rgb + [1.])
                result['index'].append(lookup[key])
        m.free()
        return result


def station_kit():
    pole = Part()
    # Buried footing, flange, four captive nuts and a stainless kick sleeve.
    pole.shape((0, 0, -.165), (.25, .22, .43), EDGE)
    pole.shape((0, 0, .074), (.275, .243, .055), INK, .012)
    for x in (-.094, .094):
        for y in (-.082, .082):
            pole.shape((x, y, .112), (.017, .017, .022), ALU, sides=6)
    pole.shape((0, 0, .864), (.075, .061, 1.53), INK, sides=12)
    pole.shape((0, 0, .344), (.086, .084, .48), ALU, sides=12)
    for z in (.597, .68):
        pole.shape((0, 0, z), (.078, .078, .029), GOLD, sides=12)
    pole.shape((0, 0, 1.49), (.19, .145, .09), EDGE, .012)
    pole.shape((0, 0, 2.28), (.68, .139, 1.57), INK, .029)
    pole.shape((0, 0, 2.28), (.637, .153, 1.511), ALU, .012)
    pole.shape((0, 0, 3.064), (.655, .127, .057), BLUE, .015)
    for x in (-.327, .327):
        pole.shape((x, 0, 2.38), (.013, .14, .92), BLUE)

    frame, glass, bench, light = Part(), Part(), Part(), Part()
    # Rounded cantilever ribs over the front edge, glazed rear windscreen,
    # anodised fascia with a contrasting locator strip and sealed end caps.
    pitch = math.radians(-5)
    for x in (.57, 2.34, 4.11):
        frame.shape((x, 1.47, 1.08), (.11, .137, 2.96), INK, .012)
        frame.shape((x, 1.47, .105), (.196, .222, .27), EDGE, .015)
        frame.shape((x, .82, 2.55), (.095, 1.67, .122), INK, .009, pitch)
        frame.shape((x, 1.186, 2.29), (.073, .711, .069), EDGE, .006, -.63)
        frame.shape((x, 1.396, 1.19), (.111, .015, .078), GOLD)
        for z in (.33, 2.33):
            frame.shape((x, 1.392, z), (.022, .022, .027), ALU, tilt=math.pi/2, sides=8)
    for z in (.29, 2.36):
        frame.shape((2.34, 1.48, z), (3.56, .088, .072), EDGE)
    for x in (1.456, 3.224):
        glass.shape((x, 1.48, 1.326), (1.64, .016, 1.999), '88bbcc')
        for z in (1.05, 1.102):
            frame.shape((x, 1.48, z), (1.64, .021, .016), ALU)
    frame.shape((2.34, .82, 2.646), (3.93, 1.764, .093), EDGE, .018, pitch)
    for x in (.42, 2.34, 4.26):
        frame.shape((x, .82, 2.702), (.075, 1.73, .024), ALU, .006, pitch)
    frame.shape((2.34, -.031, 2.672), (3.955, .073, .19), INK, .013)
    frame.shape((2.34, -.07, 2.672), (2.672, .036, .196), EDGE, .009)
    frame.shape((2.34, 1.708, 2.547), (3.954, .07, .133), INK, .012)
    for x in (.7, 3.98):
        frame.shape((x, -.071, 2.724), (.558, .013, .045), BLUE)
        frame.shape((x, -.073, 2.67), (.433, .01, .02), GOLD)
        for i in range(9):
            frame.shape((x-.18+.045*i, -.071, 2.62), (.021, .008, .032), EDGE)
    for x in (1.46, 3.22):
        frame.shape((x, .31, 2.602), (1.514, .106, .04), INK)
        light.shape((x, .31, 2.578), (1.427, .085, .012), 'fff4dd')

    # Separate bench module. Five slats and three bolted arm supports.
    for x in (1.32, 2.34, 3.36):
        bench.shape((x, 1.018, .117), (.078, .126, .63), INK)
        bench.shape((x, 1.015, .409), (.085, .481, .058), EDGE, .008)
        bench.shape((x, 1.273, .676), (.057, .064, .571), INK, .008, -.15)
        bench.shape((x, 1.048, .718), (.062, .475, .043), ALU, .013)
        bench.shape((x, .836, .595), (.041, .042, .211), EDGE, .008)
    for i, colour in enumerate(('955833', 'ae6a3d', '99552d', 'b57544', 'ab683d')):
        bench.shape((2.34, .834+i*.089, .457), (2.34, .078, .055), colour, .009)
    for x in (1.83, 2.85):
        for i, colour in enumerate(('a76339', 'b6794b', '995a30')):
            bench.shape((x, 1.214+.016*i, .678+i*.103), (.944, .047, .092), colour, .008, -.15)
        for end in (x-.42, x+.42):
            bench.shape((end, 1.285, .777), (.05, .045, .334), EDGE, .005, -.15)
            bench.shape((end, 1.325, .778), (.15, .056, .075), EDGE)
    return {k: v.export() for k, v in [('pole', pole), ('shelter', frame), ('glass', glass),
                                      ('bench', bench), ('light', light)]}


if __name__ == '__main__':
    KIT.parent.mkdir(exist_ok=True, parents=True)
    kit = station_kit()
    KIT.write_text(json.dumps(kit, separators=(',', ':')), encoding='utf8')
    print('Blender', bpy.app.version_string, {k: len(p['index'])//3 for k, p in kit.items()})
