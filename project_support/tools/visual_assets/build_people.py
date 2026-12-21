"""Build the people of the vertiport: travellers, ground crew and terminal staff.

The first walkers were Kenney's blocky characters (six boxes, 72 triangles): good for showing that a schedule
moves people, and nothing like people. These are made here instead, so that nothing is acquired or vendored:
a body of real proportions (stature, shoulder and hip breadth, limb lengths from adult anthropometry), dressed,
with hair and a face, skinned to twenty joints, and moved by clips that are worked out rather than drawn:
  walk    one gait cycle. The feet are placed by inverse kinematics on a track that moves back under the body at
          the schedule's walking speed (1.15 m/s), so a foot on the ground stays where it is on the ground;
  idle    standing as people stand, the weight on one leg, each figure in its own way (arms hanging, reading a
          phone, hands clasped, hands behind the back), breathing and shifting a little;
  sit     seated on a 0.45 m seat, hands on the thighs;
  signal  (ground crew) both arms raised and beckoning.
Every clip moves every joint, so changing clip never leaves a limb where the last clip put it.

The file keeps the conventions the page already draws people by: +Y up, facing +Z, feet at y = 0, one clip
named `walk`. A figure is drawn at its own height in metres (asset.json display.native_height), not the 2.7 units
of the blocky ones. One mesh: clothing, skin and hair are vertex colours (with the shade of the body's own folds
baked in), a texture carries the face and the cut of the clothes, and a soft dark disc under the feet is the
shade a body leaves on the ground.

The second cast (r3, 2026-11-23: "not like a person: the hair, the shape of the face, the contours"; then "the hair
isn't Korean") gives a head a real form and not an egg's: a face nearly upright from brow to chin, a nose with a
bridge, a tip and wings, lips, a chin, cheekbones, the corner of the jaw, and ears that stand out. The hair lies in
locks over the skull with its strands drawn in the texture (`hair_strands`), cut as people in Korea wear it: a
dandy cut or a two-block with a fringe, a side parting, see-through bangs, a bob that curls in, a short perm, a low
bun. The body is a curve rather than a run of straight pieces: deeper behind at the seat and the shoulder blades,
the shoulders sloping from the neck into the round of the arm, sleeves that end in a hem, and fingers apart.

What makes a made figure frightening is known, and each is avoided here on purpose: a face darker below than
above (the head is lit as a smooth form tipped to the sky, and the page lights these figures as it lights
everything else, by a constant and the sun), brows that slope down to the nose, dark around the eyes, a mouth
set straight, a small head on wide shoulders, open hands turned to the front, and feet that touch nothing.

    python project_support/tools/visual_assets/build_people.py [--library <dir>] [--preview <dir>]

Representative figures for a display: nobody's likeness, and no measurement of any passenger.
"""
from __future__ import annotations

import argparse
import functools
import hashlib
import io
import json
import math
import struct
from pathlib import Path
from typing import NamedTuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[3]
LIBRARY = ROOT / 'digital_twin/model_library/visual_assets'
CATEGORY = 'people/civilian'
TOOL = 'project_support/tools/visual_assets/build_people.py'
VERSION = 'aerodt_people_20261213_r7'
WALK_MPS = 1.15                       # the schedule's walking speed (passenger_boarding.py)
REFERENCE_M = 1.75                    # the stature the dimensions below are written for
SEGMENTS = 14                         # vertices round a limb
TEXTURE = (1024, 1024)                # top half: the head unwrapped (left 768) and a white patch for whatever is
FACE_W = 768                          # coloured by its vertices; bottom half: the torso unwrapped, with its clothes
WHITE_UV = (0.875, 0.375)            # (the top right corner, above it, holds the strands of the hair)
TORSO_Y = (0.78, 1.50)                # the heights the torso's half of the texture runs between
# What the display lights a model with (measured in the dashboard, 2026-11-23): a constant from every side and
# the sun. The pictures made here use the same two numbers, so a face looks here as it will there.
AMBIENT, SUNLIGHT = 0.354, 0.64

# ---- small maths ---------------------------------------------------------------------------------------------

def srgb(hex_colour):
    """Linear RGB of '#rrggbb'."""
    c = np.array([int(hex_colour[i:i + 2], 16) for i in (1, 3, 5)]) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def rot(axis, degrees):
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    if axis == 'x':
        return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
    if axis == 'y':
        return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def quaternion(m):
    """Unit quaternion (x, y, z, w) of a rotation matrix."""
    t = m[0, 0] + m[1, 1] + m[2, 2]
    if t > 0:
        s = math.sqrt(t + 1.0) * 2
        q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, 0.25 * s]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q = [0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q = [(m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s, (m[1, 0] - m[0, 1]) / s]
    q = np.array(q)
    return q / np.linalg.norm(q)


def smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


# ---- the skeleton --------------------------------------------------------------------------------------------
# name: (parent, position at 1.75 m). +X is the figure's left, +Z is forward.
ARM_OUT = math.radians(9)             # how far the arms hang out from the body in the bind pose
UPPER_ARM, FOREARM, HAND = 0.285, 0.255, 0.185
THIGH, SHIN = 0.430, 0.425
HIP_Y, HIP_X, ANKLE_Y = 0.930, 0.092, 0.075


def skeleton(shoulder_x):
    arm = np.array([math.sin(ARM_OUT), -math.cos(ARM_OUT), 0.0])
    fore = arm + np.array([0.0, 0.0, 0.10])
    fore /= np.linalg.norm(fore)
    joints = {'root': (None, (0, 0, 0)), 'pelvis': ('root', (0, 0.985, 0)), 'spine': ('pelvis', (0, 1.090, 0)),
              'chest': ('spine', (0, 1.260, 0)), 'neck': ('chest', (0, 1.480, -0.008)), 'head': ('neck', (0, 1.560, 0.0))}
    for side, sign in (('l', 1), ('r', -1)):
        mirror = np.array([sign, 1, 1])
        shoulder = np.array([shoulder_x, 1.395, -0.008]) * mirror
        elbow = shoulder + UPPER_ARM * arm * mirror
        wrist = elbow + FOREARM * fore * mirror
        joints[f'shoulder_{side}'] = ('chest', tuple(shoulder))
        joints[f'elbow_{side}'] = (f'shoulder_{side}', tuple(elbow))
        joints[f'wrist_{side}'] = (f'elbow_{side}', tuple(wrist))
        joints[f'hip_{side}'] = ('pelvis', (sign * HIP_X, HIP_Y, 0))
        joints[f'knee_{side}'] = (f'hip_{side}', (sign * HIP_X, HIP_Y - THIGH, 0))
        joints[f'ankle_{side}'] = (f'knee_{side}', (sign * HIP_X, ANKLE_Y, 0))
        joints[f'toe_{side}'] = (f'ankle_{side}', (sign * HIP_X, 0.022, 0.125))
    return joints


# ---- the body's surface -----------------------------------------------------------------------------------------

class Surface:
    def __init__(self):
        self.position, self.colour, self.uv, self.weights, self.faces = [], [], [], [], []

    def ring(self, centre, u, w, a, b, colour, weights, n=SEGMENTS, power=2.0, uv=None):
        """n vertices round `centre` in the plane of u and w. `colour` is RGB or a function of the angle
        (0 at +u, a quarter turn at +w); `power` > 2 squares the section off."""
        start = len(self.position)
        for k in range(n):
            phi = 2 * math.pi * k / n
            c, s = math.cos(phi), math.sin(phi)
            c, s = (math.copysign(abs(c) ** (2 / power), c), math.copysign(abs(s) ** (2 / power), s))
            self.position.append(np.asarray(centre, float) + a * c * np.asarray(u, float) + b * s * np.asarray(w, float))
            self.colour.append(np.asarray(colour(phi) if callable(colour) else colour, float))
            self.uv.append(WHITE_UV if uv is None else uv(phi))
            self.weights.append(weights(phi) if callable(weights) else weights)
        return start

    def sheet(self, rows, n, uv_of):
        """A tube with a seam down its back, so that it can be unwrapped: rows of (y, a, bf, bb, dz, weights, power)
        (half breadth, half depth to the front and to the back), n + 1 vertices each from the back round the
        figure's right, front and left to the back again."""
        face_from, vertex_from = len(self.faces), len(self.position)
        grid = []
        for row in rows:
            line = []
            for j in range(n + 1):
                theta = -math.pi + 2 * math.pi * j / n
                x, z = math.sin(theta), math.cos(theta)
                x, z = math.copysign(abs(x) ** (2 / row['power']), x), math.copysign(abs(z) ** (2 / row['power']), z)
                line.append(len(self.position))
                self.position.append(np.array([row['a'] * x, row['y'], row['dz'] + (row['bf'] if z > 0 else row['bb']) * z]))
                self.colour.append(np.ones(3)); self.uv.append(uv_of(theta, row['y'])); self.weights.append(row['weights'])
            grid.append(line)
        for a, b in zip(grid, grid[1:]):
            for j in range(n):
                self.faces += [(a[j], b[j], b[j + 1]), (a[j], b[j + 1], a[j + 1])]
        self.outward(face_from, vertex_from)

    def bridge(self, first, second, n=SEGMENTS):
        for k in range(n):
            j = (k + 1) % n
            self.faces += [(first + k, second + k, second + j), (first + k, second + j, first + j)]

    def cap(self, ring, centre, colour, weights, n, reverse):
        at = len(self.position)
        self.position.append(np.asarray(centre, float)); self.colour.append(np.asarray(colour, float))
        self.uv.append(self.uv[ring]); self.weights.append(weights)
        for k in range(n):
            a, b = ring + k, ring + (k + 1) % n
            self.faces.append((at, b, a) if reverse else (at, a, b))

    def loft(self, rings, n=SEGMENTS, start=True, end=True):
        """Rings (keyword sets for ring()) joined in order, closed at each end. Faces are turned outward."""
        face_from = len(self.faces)
        vertex_from = len(self.position)
        indices = [self.ring(n=n, **r) for r in rings]
        for a, b in zip(indices, indices[1:]):
            self.bridge(a, b, n)
        for flag, index, r in ((start, indices[0], rings[0]), (end, indices[-1], rings[-1])):
            if flag:
                colour = r['colour'](math.pi / 2) if callable(r['colour']) else r['colour']
                self.cap(index, r['centre'], colour, r['weights'](math.pi / 2) if callable(r['weights']) else r['weights'], n, index == indices[-1])
        self.outward(face_from, vertex_from)
        return indices

    def outward(self, face_from, vertex_from):
        points = np.array(self.position[vertex_from:])
        faces = np.array(self.faces[face_from:])
        p = np.array(self.position)
        normal = np.cross(p[faces[:, 1]] - p[faces[:, 0]], p[faces[:, 2]] - p[faces[:, 0]])
        # each face against the nearest point of the loft's own middle line (its ring centres would do; the mean
        # of its three corners' ring is not known here, so the loft's centroid weighted by face area is used)
        centre = p[faces].mean(axis=1)
        middle = points.mean(axis=0)
        if (normal * (centre - middle)).sum() < 0:
            self.faces[face_from:] = [(a, c, b) for a, b, c in self.faces[face_from:]]


def spline_rows(keys, per, fields):
    """`per` rows for each span between key rows (dicts), the `fields` taken along a Catmull-Rom curve through
    the keys, so that a body's outline is a curve and not a run of straight pieces."""
    out = []
    for i in range(len(keys) - 1):
        p0, p1, p2, p3 = keys[max(0, i - 1)], keys[i], keys[i + 1], keys[min(len(keys) - 1, i + 2)]
        for k in range(per):
            u = k / per
            row = dict(p1)
            for f in fields:
                a, b, c, d = (np.asarray(q[f], float) for q in (p0, p1, p2, p3))
                row[f] = 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u ** 3)
            out.append(row)
    out.append(dict(keys[-1]))
    return out


def blend(*pairs):
    total = sum(w for _, w in pairs)
    return {name: w / total for name, w in pairs if w > 0}


def coat_hem(phi):
    """The skirt of a coat or a jacket goes a little with the thigh under it, so that a stride does not put the
    knee through it."""
    side = math.cos(phi)
    return blend(('pelvis', 0.36), ('hip_l', 0.32 + 0.32 * side), ('hip_r', 0.32 - 0.32 * side))


def skirt_hem(phi):
    """A skirt's hem goes with the thigh beneath it: it swings a little with a step and lies over the lap when seated."""
    side = math.cos(phi)
    return blend(('pelvis', 0.3), ('hip_l', 0.35 + 0.35 * side), ('hip_r', 0.35 - 0.35 * side))


def hem_of(top):
    """The height at which a top stops over the hips."""
    return {'jacket': 0.865, 'coat': 0.80, 'hoodie': 0.90, 'vest': 0.90}.get(top, 0.985)


def lapels(surface, rows, weights, colours, top):
    """Tailor patches over the superelliptic torso, in polar degrees and metres."""
    if top in ('tshirt','hoodie','knit'):
        return
    y = [r['y'] for r in rows]

    def piece(side, sections, colour):
        previous = []
        for height, inner, outer, lift in sections:
            current = []
            a, b, power, dz = (float(np.interp(height,y,[r[k] for r in rows])) for k in ('a','bf','power','dz'))
            for u in (0., .16, .65, 1.):
                angle = math.radians(inner+(outer-inner)*u)
                point = (side*a*math.sin(angle)**(2/power), height,
                         dz+b*math.cos(angle)**(2/power) + lift*(.66+.42*math.sin(u*math.pi)))
                current.append(len(surface.position))
                surface.position.append(np.array(point))
                surface.colour.append(colour*(.78+.22*math.cos((u-.35)*4)))
                surface.weights.append(weights(height))
                surface.uv.append(WHITE_UV)
            if previous:
                for a0, a1, b0, b1 in zip(previous,previous[1:],current,current[1:]):
                    pair=[(a0,a1,b0),(a1,b1,b0)]
                    surface.faces.extend(pair if side>0 else [(u,w,v) for u,v,w in pair])
            previous=current

    for sign in (-1,1):
        coat=top in ('coat','jacket')
        # Open lapel and notch, with a distinct rim catching sky light.
        if coat:
            lapel=colours['top']*1.24 + .005
            piece(sign,[(1.153,2,3,.006), (1.205,7,14,.009), (1.30,13,27,.011),
                        (1.365,18,39,.012), (1.386,21,31,.010)],lapel)
            piece(sign,[(1.38,21,27,.011), (1.403,23,46,.012), (1.44,26,43,.010),
                        (1.466,27,40,.005)],lapel*1.14)
            if sign>0:
                piece(sign,[(1.297,26,44,.009),(1.303,26,44,.012),(1.315,26,44,.010)],lapel)
        # The collar tips and facing continue through a forward bend.
        spread=1. if coat else 1.19
        colour=colours['shirt'] if top!='polo' else colours['top']*1.07+.004
        piece(sign,[(1.377,11,12,.013),(1.401,8,14*spread,.015),(1.438,3,21*spread,.018),
                    (1.457,2,23*spread,.015),(1.483,8,33*spread,.008)],colour)
        if top in ('vest','shirt'):
            ink=colours['gear']*.83
            piece(sign,[(1.237,23,42,.005),(1.251,22,43,.008),(1.312,22,43,.008),
                        (1.319,22,43,.005)],colours['top']*1.05)
            piece(sign,[(1.303,22,43,.010),(1.31,22,43,.014),(1.327,22,43,.009)],
                  ink if top=='vest' else colours['top']*.89)


def cloth_drape(s, start, end, kind, centre_x=0.):
    """Millimetres of relief for compressed fabric at elbows, waist, knees and cuffs."""
    p=np.asarray(s.position[start:end],float)
    x,y,z=p.T
    if kind=='sleeve':
        x=x-centre_x-np.sign(centre_x)*.158*(1.395-y)
        z=z-np.maximum(1.11-y,0)*.10
        angle=np.arctan2(x,z)
        envelope=.75*np.exp(-((y-1.11)/.096)**2)+.52*np.exp(-((y-.92)/.044)**2)
        phase=135*y+2.7*np.sin(angle)+np.sin(y*47-angle)
    elif kind=='trousers':
        x=x-centre_x
        angle=np.arctan2(x,z)
        envelope=.78*np.exp(-((y-.492)/.115)**2)+.72*np.exp(-((y-.162)/.08)**2)
        phase=61*y+3*np.cos(angle+.23)+np.sin(29*y-2.6*angle)
    else:
        angle=np.arctan2(x,z)
        envelope=.67*np.exp(-((y-1.107)/.075)**2)+.36*np.exp(-((y-1.32)/.071)**2)
        phase=85*y+4*np.cos(angle+.25)+np.sin(y*47+angle)
        envelope*=np.clip((np.abs(angle)-.27)*3.,0,1)
    wrinkle=(np.sin(phase)+.43*np.sin(2*phase+.4))*envelope
    radial=.0048*wrinkle
    p[:,0]+=np.sin(angle)*radial
    p[:,2]+=np.cos(angle)*radial
    shade=np.clip(1.+.22*wrinkle,.68,1.32)
    if kind=='sleeve':
        # The underarm, inside elbow and wrist gather read in silhouette
        # as well as under diffuse light. Do not shade the bare forearm.
        shade*=1.-.23*np.exp(-((y-1.31)/.092)**2)*np.clip(-np.sign(centre_x)*np.sin(angle),0,1)
        shade*=1.-.18*np.exp(-((y-1.105)/.046)**2)*np.clip(np.cos(angle),0,1)
        shade*=1.-.24*np.exp(-((y-.903)/.011)**2)
    if kind=='trousers':
        shade*=1.-.17*np.exp(-((np.abs(angle)-1.57)/.081)**2)
        shade*=1.+.085*np.exp(-(angle/.082)**2)
    s.position[start:end]=list(p)
    s.colour[start:end]=list(np.asarray(s.colour[start:end])*shade[:,None])


def shoe_finish(s, colours, x, k, foot, toe, ball, bare, side):
    """Separate sole, heel welt and cords. Keep flexion at the toe joint."""
    X,Y,Z=np.eye(3)
    def contact(phi):
        front=math.sin(phi)
        return toe if front>.72 else ball if front>.41 else foot
    sole=colours['sole']
    leather=colours['shoes']
    welt=leather*.64+sole*.54+.013
    s.loft([dict(centre=(x,y,.058*k),u=X,w=Z,a=a*k,b=b*k,colour=c,weights=contact,power=3.35)
            for y,a,b,c in ((.001,.042,.124,sole*.52),(.009,.045,.131,sole),
                            (.015,.0455,.132,welt),(.019,.043,.129,leather*.85))],n=16)
    if bare:
        return
    sock=colours['legs']*.5+.006
    s.loft([dict(centre=(x,y,-.004),u=X,w=Z,a=width,b=width+.002,colour=sock,weights=blend((f'ankle_{side}',t),(f'knee_{side}',1-t)))
            for y,width,t in ((.07,.031,.87),(.104,.033,.55),(.129,.034,.21),(.175,.035,.02))],
           n=10,start=False,end=False)
    for j in range(4):
        dz=(.019+j*.016)*k
        h=.109-.31*dz
        lace=leather*.74+.029
        s.loft([dict(centre=(x+t*.024*k,h-.006*abs(t),dz+.003*t),u=Y,w=Z,
                     a=.002,b=.0025,colour=lace,weights=foot) for t in (-1,0,1)],
               n=5,start=False,end=False)


# Longitudinal distance and inward offset from each wrist, in bind metres.
# The seated pilot and the rigid grip use the same palm frame.
GRIP_IN_PALM = {'r': (.079, .037), 'l': (.077, .035)}


def sculpt_hand(s, wrist, along, sign, side, size, skin, closed=False):
    """Sweep a cupped palm and five digits in the wrist's anatomical frame.

    The actor's +Z is the thumb side. A section follows each joint, so even
    a curled finger has a pad rather than flattening as it bends. A regular
    walking hand and both cockpit grips share the same twenty-joint rig.
    """
    across = np.array([0.,0.,1.]) - along[2]*along
    across /= np.linalg.norm(across)
    inside = sign * np.cross(along,across)
    hand = {'wrist_'+side:1.}
    def point(a,b,d):
        return wrist + (a*along + b*across + d*inside)*size

    palm = []
    for a,b,d,width,depth in ((-.026,0.,0.,.025,.019), (.002,0.,0.,.026,.017),
                              (.028,.002,.002,.035,.017), (.049,.002,.002,.040,.0175),
                              (.071,0.,0.,.041,.014), (.085,.001,.001,.040,.013),
                              (.096,.003,.002,.034,.008)):
        tone = (.875 if a<0 else 1.)*skin
        w = blend(('elbow_'+side,.58),('wrist_'+side,.42)) if a<0 else hand
        palm.append(dict(centre=point(a,b,d),u=across,w=inside,a=width*size,b=depth*size,
                         power=2.5, colour=tone, weights=w))
    s.loft(palm, n=14)

    def digit(curve, widths, scale, direction):
        pts = np.array([point(*row) for row in curve])
        tangent = np.gradient(pts,axis=0)
        tangent /= np.linalg.norm(tangent,axis=1,keepdims=True)
        rings = []
        for i,(p,axis,r) in enumerate(zip(pts,tangent,widths,strict=True)):
            span = direction - axis*(axis@direction)
            span /= np.linalg.norm(span)
            pad = sign*np.cross(axis,span)
            def tone(phi,i=i):
                # Subtle warm knuckle, lighter pad and a short nail on the back.
                if 6<=i<=7 and math.sin(phi)<-.54:
                    return skin * [1.09,1.21,1.27]
                return skin*[1.016, .96, .957] if i in (2,5) else skin
            rings.append(dict(centre=p, u=span, w=pad, a=r*scale*size, b=.92*r*scale*size,
                              colour=tone, weights=hand))
        s.loft(rings,n=8)

    for j,(b,length,r,spread) in enumerate(((.027,.076,.0091,.064),(.0089,.084,.0094,.003),
                                            (-.009,.078,.009,-.041),(-.026,.065,.0081,-.11))):
        curve = []
        for t in (0.,.18,.39,.49,.60,.75,.84,.95,1.):
            if closed:
                # Both handle centres are inside the curled hand. The middle
                # finger wraps furthest, the little finger ends earlier.
                a0,d0 = GRIP_IN_PALM[side]
                distance = d0 - .004 - t*.002
                theta = .22 + length*t/distance
                a = a0 + math.sin(theta)*distance
                d = d0 - math.cos(theta)*distance
            else:
                turn = (.99 + .12*j)*t
                a = .085 + length*math.sin(turn)/(.99+.12*j)
                d = .001 + length*(1.-math.cos(turn))/(.99+.12*j)
            curve.append((a,b+spread*length*t*(.25 if closed else 1.),d))
        digit(curve,(1.02,.99,.92,.96,.86,.815,.797,.64,.30),r,across)

    # The thumb leaves the heel of the hand diagonally and opposes the
    # fingers. In the aircraft it rests across the end of the grip.
    thumb = [(.021,.020,.003),(.035,.030,.007),(.044,.037,.010)]
    if closed:
        thumb += [(.050,.040,.017),(.054,.041,.026),(.059,.042,.040),
                  (.066,.040,.048),(.074,.036,.053),(.078,.033,.054)]
    else:
        thumb += [(.053,.043,.012),(.067,.048,.017),(.077,.051,.021),
                  (.086,.052,.024),(.093,.052,.027),(.096,.051,.028)]
    digit(thumb,(1.25,1.28,1.15,1.,.97,.90,.84,.65,.34),.011,across)


def build_body(spec):
    """The dressed figure at 1.75 m; the caller scales it to the figure's own height."""
    s = Surface()
    c = {k: srgb(v) for k, v in spec['colours'].items()}
    girth, female = spec.get('girth', 1.0), spec['sex'] == 'f'
    shoulder_x = 0.152 if female else 0.170
    joints = skeleton(shoulder_x)
    J = {name: np.array(p, float) for name, (_, p) in joints.items()}
    X, Y, Z = np.eye(3)
    top, legs = spec['top'], spec['legs']
    sleeve_end = {'tshirt': 0.30, 'polo': 0.32}.get(top, 2.0)          # along the arm: where the sleeve stops
    hip_w = (0.182 if female else 0.174) * girth
    waist_w = (0.132 if female else 0.146) * girth
    chest_w = (0.156 if female else 0.172) * girth
    bust = 0.022 if female and spec.get('age', 35) >= 13 else 0.0

    # --- torso: (height, half width, half depth to the front, to the back, forward shift, squareness). A body is
    # deeper behind at the seat and the shoulder blades and in front at the chest; above the chest it slopes from
    # the neck down to the shoulders, where the round of the arm takes over. ---
    g = girth
    sections = [(0.800, 0.105 * g, 0.080 * g, 0.088 * g, -0.004, 2.4), (0.860, hip_w * 0.94, 0.094 * g, 0.112 * g, -0.008, 2.5),
                (0.930, hip_w, 0.100 * g, 0.122 * g, -0.010, 2.5), (1.010, (hip_w + waist_w) / 2, 0.100 * g, 0.100 * g, -0.004, 2.5),
                (1.090, waist_w, 0.096 * g, 0.086 * g, 0.0, 2.4), (1.190, (waist_w + chest_w) / 2, 0.100 * g, 0.092 * g, 0.004, 2.4),
                (1.290, chest_w, 0.106 * g + bust, 0.100 * g, 0.006 + bust * 0.5, 2.5),
                (1.360, chest_w * 1.03, 0.098 * g + bust * 0.4, 0.106 * g, 0.002, 2.5),
                (1.405, shoulder_x + 0.008, 0.086 * g, 0.094 * g, -0.004, 2.3), (1.438, shoulder_x * 0.94, 0.072 * g, 0.080 * g, -0.006, 2.2),
                (1.464, shoulder_x * 0.70, 0.064 * g, 0.068 * g, -0.008, 2.1), (1.490, 0.062, 0.058, 0.060, -0.008, 2.0)]

    def torso_weights(y):
        if y < 0.98:
            return {'pelvis': 1.0}
        if y < 1.14:
            t = smooth(0.98, 1.14, y)
            return blend(('pelvis', 1 - t), ('spine', t))
        if y < 1.32:
            t = smooth(1.14, 1.32, y)
            return blend(('spine', 1 - t), ('chest', t))
        return {'chest': 1.0}

    hem = hem_of(top)
    open_front = top in ('jacket', 'coat', 'vest')

    def torso_uv(theta, y):
        return (theta / (2 * math.pi) + 0.5, 0.5 + 0.5 * (1 - (y - TORSO_Y[0]) / (TORSO_Y[1] - TORSO_Y[0])))
    rows = spline_rows([dict(y=y, a=a, bf=bf, bb=bb, dz=dz, power=pw) for y, a, bf, bb, dz, pw in sections], 3,
                       ('y', 'a', 'bf', 'bb', 'dz', 'power'))
    s.sheet([dict(r, weights=torso_weights(float(r['y']))) for r in rows], 40, torso_uv)
    cloth_drape(s,0,len(s.position),'torso')
    lapels(s,rows,torso_weights,c,top)
    depth = lambda y: (float(np.interp(y, [r['y'] for r in rows], [r['bf'] for r in rows])),
                       float(np.interp(y, [r['y'] for r in rows], [r['bb'] for r in rows])))
    if open_front or top == 'hoodie':                        # the top's skirt hangs a little clear of the hips
        flare = 0.012 if top != 'coat' else 0.02
        def around(y, dz, extra):                            # centre and half depth that clear the body's front and back
            bf, bb = depth(y)
            bf = max(bf, (0.106 if y < 0.97 else 0.0) * girth)      # clear of the thighs in front
            return (0, y, dz + (bf - bb) / 2), (bf + bb) / 2 + extra
        (c1, b1), (c2, b2), (c3, b3), (c4, b4) = around(1.03, -0.004, 0.006), around(0.93, -0.010, flare), around(hem, -0.008, flare), around(hem + 0.004, -0.008, -0.010)
        s.loft([dict(centre=c1, u=X, w=Z, a=(hip_w + waist_w) / 2 + 0.006, b=b1, colour=c['top'], weights=torso_weights(1.03), power=2.5),
                dict(centre=c2, u=X, w=Z, a=hip_w + flare, b=b2, colour=c['top'], weights={'pelvis': 1.0}, power=2.5),
                dict(centre=c3, u=X, w=Z, a=hip_w * 0.97 + flare, b=b3, colour=c['top'], weights=coat_hem, power=2.5),
                dict(centre=c4, u=X, w=Z, a=hip_w * 0.90, b=b4, colour=c['top'] * 0.5, weights=coat_hem, power=2.5)],
               n=28, start=False, end=False)
    if legs == 'skirt':
        bf, bb = depth(0.90)
        bf = max(bf, 0.106 * girth)
        s.loft([dict(centre=(0, 1.00, -0.004), u=X, w=Z, a=waist_w + 0.012, b=0.098 * girth + 0.006, colour=c['legs'], weights={'pelvis': 1.0}),
                dict(centre=(0, 0.90, -0.008 + (bf - bb) / 2), u=X, w=Z, a=hip_w + 0.014, b=(bf + bb) / 2 + 0.012, colour=c['legs'], weights={'pelvis': 1.0}),
                dict(centre=(0, 0.66, 0.0), u=X, w=Z, a=hip_w + 0.050, b=0.185, colour=c['legs'], weights=skirt_hem),
                dict(centre=(0, 0.665, 0.0), u=X, w=Z, a=hip_w + 0.030, b=0.165, colour=c['legs'] * 0.45, weights=skirt_hem)],
               n=28, start=False, end=False)
    # --- neck, and a collar ---
    neck = .047 if female else .052
    s.loft([dict(centre=(0, 1.448, -0.016),u=X,w=Z,a=neck+.012,b=neck+.009,colour=c['skin']*.78,weights={'chest':1.}),
            dict(centre=(0, 1.470, -0.016), u=X, w=Z, a=neck, b=neck + 0.002, colour=c['skin'], weights={'chest': 1.0}),
            dict(centre=(0, 1.515, -.014), u=X, w=Z, a=neck-.005, b=neck-.003,
                 colour=c['skin']*.93, weights=blend(('chest',.39),('neck',.61))),
            dict(centre=(0, 1.542, -.012), u=X, w=Z, a=neck-.007, b=neck-.003,
                 colour=c['skin']*.80, weights=blend(('neck',.88),('head',.12))),
            dict(centre=(0, 1.585, -0.012), u=X, w=Z, a=neck - 0.004, b=neck, colour=c['skin'], weights=blend(('neck', 0.5), ('head', 0.5)))],
           start=False, end=False)
    if top not in ('tshirt', 'hoodie'):
        collar = c['shirt'] if (open_front or top in ('polo', 'shirt')) else c['top']
        s.loft([dict(centre=(0, 1.474, -0.014), u=X, w=Z, a=neck + 0.010, b=neck + 0.009, colour=collar, weights={'chest': 1.0}),
                dict(centre=(0, 1.500, -0.018), u=X, w=Z, a=neck + 0.004, b=neck + 0.005, colour=collar, weights={'chest': 1.0}),
                dict(centre=(0, 1.497, -0.018), u=X, w=Z, a=neck - 0.001, b=neck + 0.001, colour=collar * 0.6, weights={'chest': 1.0})], start=False, end=False)
    if top == 'hoodie':                                      # the hood lying on the back
        s.loft([dict(centre=(0, 1.40, -0.085), u=X, w=Y, a=0.105, b=0.075, colour=c['top'], weights={'chest': 1.0}),
                dict(centre=(0, 1.42, -0.125), u=X, w=Y, a=0.085, b=0.060, colour=c['top'], weights={'chest': 1.0}),
                dict(centre=(0, 1.42, -0.140), u=X, w=Y, a=0.040, b=0.030, colour=c['top'] * 0.8, weights={'chest': 1.0})])

    for side, sign in (('l', 1), ('r', -1)):
        mirror = np.array([sign, 1, 1])
        # --- arm ---
        shoulder, elbow, wrist = J[f'shoulder_{side}'], J[f'elbow_{side}'], J[f'wrist_{side}']
        upper = (elbow - shoulder) / np.linalg.norm(elbow - shoulder)
        lower = (wrist - elbow) / np.linalg.norm(wrist - elbow)
        thick = 0.5 + 0.5 * girth

        def frame(axis):
            w = np.cross(axis, X * sign)
            w /= np.linalg.norm(w)
            return np.cross(w, axis), w

        def sleeve(distance):                                # skin once past the sleeve's end
            cloth = c['shirt'] if top == 'vest' else c['top']
            return cloth if distance / (UPPER_ARM + FOREARM) < sleeve_end else c['skin']
        cuff = 0.006 if sleeve_end > 1 else 0.004
        total = UPPER_ARM + FOREARM
        sleeve_at = min(sleeve_end, 1.0) * total - (0.012 if sleeve_end > 1 else 0.0)
        # half thickness (across) and half breadth along the arm: the round of the shoulder over the top of the
        # arm, the arm narrowing to the elbow, the forearm full below it and flat at the wrist
        along = [-0.034, -0.018, 0.0, 0.022, 0.052, 0.095, 0.150, 0.215, UPPER_ARM - 0.02, UPPER_ARM,
                 UPPER_ARM + 0.035, UPPER_ARM + 0.085, UPPER_ARM + 0.150, total - 0.03, total]
        across = [0.016, 0.026, 0.036, 0.043, 0.046, 0.046, 0.044, 0.042, 0.039, 0.039, 0.041, 0.040, 0.034, 0.028, 0.025]
        breadth = [1.00, 1.02, 1.04, 1.05, 1.06, 1.05, 1.04, 1.05, 1.06, 1.06, 1.10, 1.12, 1.12, 1.16, 1.20]

        def arm_weights(d):
            if d < 0.025:
                t_ = smooth(-0.03, 0.025, d)
                return blend(('chest', 1 - t_ * 0.9), (f'shoulder_{side}', 0.1 + t_ * 0.9))
            if d < UPPER_ARM - 0.035:
                return {f'shoulder_{side}': 1.0}
            if d < UPPER_ARM + 0.035:
                t_ = smooth(UPPER_ARM - 0.035, UPPER_ARM + 0.035, d)
                return blend((f'shoulder_{side}', 1 - t_), (f'elbow_{side}', t_))
            if d < total - 0.03:
                return {f'elbow_{side}': 1.0}
            return blend((f'elbow_{side}', 0.5), (f'wrist_{side}', 0.5))

        def arm_ring(d, extra, colour):
            if d <= UPPER_ARM - 0.03:
                centre, axis = shoulder + upper * d, upper
            elif d >= UPPER_ARM + 0.03:
                centre, axis = elbow + lower * (d - UPPER_ARM), lower
            else:                                            # round the elbow
                t_ = (d - UPPER_ARM + 0.03) / 0.06
                centre = (shoulder + upper * d) * (1 - t_) + (elbow + lower * (d - UPPER_ARM)) * t_
                axis = upper * (1 - t_) + lower * t_
                axis /= np.linalg.norm(axis)
            u, w = frame(axis)
            r = float(np.interp(d, along, across)) * thick
            return dict(centre=centre, u=u, w=w, a=r + extra, b=r * float(np.interp(d, along, breadth)) + extra,
                        colour=colour, weights=arm_weights(d))
        cloth = c['shirt'] if top == 'vest' else c['top']
        steps = sorted(set(np.round(np.arange(along[0], total, 0.022), 4).tolist() + [total]))
        arm_rings = []
        hemmed = False
        for d in steps:
            if not hemmed and d >= sleeve_at:                # the sleeve ends in a hem that turns in
                hemmed = True
                arm_rings.append(arm_ring(sleeve_at, cuff + 0.003, cloth))
                arm_rings.append(arm_ring(sleeve_at + 0.001, cuff - 0.002, cloth * 0.45))
                if sleeve_at < total - 0.02:
                    arm_rings.append(arm_ring(sleeve_at + 0.003, 0.0, c['skin']))
                continue
            if hemmed and d < sleeve_at + 0.01:
                continue
            if not hemmed or sleeve_at < total - 0.02:
                arm_rings.append(arm_ring(d, cuff if not hemmed else 0.0, cloth if not hemmed else c['skin']))
        start=len(s.position)
        s.loft(arm_rings, n=16)
        cloth_drape(s,start,start+16*sum(r['centre'][1] > 1.395-sleeve_at for r in arm_rings),'sleeve',shoulder[0])
        hand = {f'wrist_{side}': 1.0}
        size = .94 if female else 1.
        sculpt_hand(s, wrist, lower, sign, side, size, c['skin'], spec.get('holds_controls', False))
        if side == 'r' and 'phone' in spec.get('extras', ()):  # held in the right hand, its face to the body's middle
            at = wrist + (lower * 0.095 - (X * sign) * 0.020 + Z * 0.004) * size
            s.loft([dict(centre=at - lower * 0.072, u=Z, w=X, a=0.036, b=0.0045, colour=c['gear'], weights=hand, power=6.0),
                    dict(centre=at + lower * 0.072, u=Z, w=X, a=0.036, b=0.0045, colour=c['gear'], weights=hand, power=6.0)], n=8)
        # --- leg ---
        hip, knee, ankle = J[f'hip_{side}'], J[f'knee_{side}'], J[f'ankle_{side}']
        bare = legs == 'skirt'
        loose = 0.0 if bare else (0.012 if legs != 'slim' else 0.004)
        leg_colour = c['hose'] if bare else c['legs']
        hem_y = 0.105 if not bare else 0.0
        leg_rings = []
        for y, radius, depth, dz, weights in (
                (HIP_Y + 0.025, 0.056, 0.074, -0.006, {'pelvis': 1.0}),
                (HIP_Y - 0.06, 0.070, 0.086, -0.004, blend(('pelvis', 0.35), (f'hip_{side}', 0.65))),
                (0.76, 0.074, 0.084, 0.0, {f'hip_{side}': 1.0}), (0.62, 0.066, 0.071, 0.002, {f'hip_{side}': 1.0}),
                (0.545, 0.056, 0.060, 0.004, {f'hip_{side}': 1.0}),
                (0.50, 0.053, 0.057, 0.004, blend((f'hip_{side}', 0.5), (f'knee_{side}', 0.5))),
                (0.455, 0.050, 0.055, -0.002, {f'knee_{side}': 1.0}), (0.36, 0.051, 0.058, -0.012, {f'knee_{side}': 1.0}),
                (0.22, 0.041, 0.045, -0.008, {f'knee_{side}': 1.0}), (0.115, 0.036 if bare else 0.040, 0.040 if bare else 0.046, -0.004, {f'knee_{side}': 1.0})):
            scale = (0.5 + 0.5 * girth) if y > 0.5 else 1.0
            leg_rings.append(dict(centre=(sign * HIP_X, y, dz), u=X, w=Z, a=radius * scale + loose, b=depth * scale + loose,
                                  colour=leg_colour, weights=weights))
        if not bare:                                         # the trouser hem turns in
            leg_rings.append(dict(centre=(sign * HIP_X, hem_y, -0.004), u=X, w=Z, a=0.030, b=0.034, colour=c['legs'] * 0.5, weights={f'knee_{side}': 1.0}))
        else:
            leg_rings.append(dict(centre=(sign * HIP_X, 0.085, -0.004), u=X, w=Z, a=0.032, b=0.036, colour=leg_colour, weights=blend((f'knee_{side}', 0.5), (f'ankle_{side}', 0.5))))
        start=len(s.position)
        s.loft(spline_rows(leg_rings[:-1], 2, ('centre', 'a', 'b')) + leg_rings[-1:], n=16, start=False)
        if not bare:
            cloth_drape(s,start,len(s.position),'trousers')
        # --- shoe: sections across the foot, heel to toe ---
        foot, toe = {f'ankle_{side}': 1.0}, {f'toe_{side}': 1.0}
        ball = blend((f'ankle_{side}', 0.5), (f'toe_{side}', 0.5))
        x = sign * HIP_X
        sole = c['sole']

        def shoe(height):
            return lambda phi: sole if math.sin(phi) < -0.72 and height > 0.03 else c['shoes']
        k = 0.90 if female else 0.96                          # a shoe's length and breadth against the largest drawn
        s.loft([dict(centre=(x, 0.040, -0.072 * k), u=X, w=Y, a=0.026 * k, b=0.034, colour=shoe(0.03), weights=foot, power=2.6),
                dict(centre=(x, 0.050, -0.045 * k), u=X, w=Y, a=0.038 * k, b=0.050, colour=shoe(0.05), weights=foot, power=3.0),
                dict(centre=(x, 0.054, 0.000), u=X, w=Y, a=0.044 * k, b=0.054, colour=shoe(0.06), weights=foot, power=3.0),
                dict(centre=(x, 0.044, 0.065 * k), u=X, w=Y, a=0.047 * k, b=0.044, colour=shoe(0.05), weights=foot, power=3.0),
                dict(centre=(x, 0.036, 0.125 * k), u=X, w=Y, a=0.047 * k, b=0.036, colour=shoe(0.04), weights=ball, power=3.0),
                dict(centre=(x, 0.030, 0.170 * k), u=X, w=Y, a=0.040 * k, b=0.030, colour=shoe(0.03), weights=toe, power=2.8),
                dict(centre=(x, 0.024, 0.196 * k), u=X, w=Y, a=0.022 * k, b=0.022, colour=shoe(0.02), weights=toe)], n=12)
        shoe_finish(s,c,x,k,foot,toe,ball,bare,side)
    head(s, spec, c)
    extras(s, spec, c, J, chest_w, girth)
    return s, joints


# ---- the head -------------------------------------------------------------------------------------------------
HEAD_ROWS, HEAD_COLUMNS = 44, 56
CHIN_Y = 1.526                          # where the chin is, whatever the size of the head
# hair: its low edge and its high edge (sines of the latitude on the skull), and how thick it lies
HAIR = {'crop': (-0.25, 0.64, 0.008), 'short': (-0.38, 0.60, 0.017), 'bob': (-0.50, 0.50, 0.019),
        'long': (-0.50, 0.54, 0.020), 'bun': (-0.40, 0.62, 0.014),
        # as people in Korea wear it: a dandy cut (natural fringe over the forehead), a two-block (the sides and the
        # back cut close, the top longer and falling forward), a side parting swept across, and a short perm
        'dandy': (-0.34, 0.50, 0.021), 'two_block': (-0.24, 0.54, 0.023), 'side_part': (-0.34, 0.56, 0.019),
        'perm': (-0.30, 0.56, 0.030)}
FRINGE = {'dandy': 'full', 'two_block': 'full'}   # styles worn with a fringe; others take it from the figure ('bangs')
SHORT_STYLES = ('crop', 'short', 'dandy', 'two_block', 'side_part', 'perm')
EAR_TOP = 0.13                          # hair worn short or tied back clears the ear: its edge there (sine of latitude)
EARS_SHOW = ('crop', 'short', 'bun', 'none', 'dandy', 'two_block', 'side_part', 'perm')
HAIR_UV = (0.752, 0.004, 0.998, 0.246)  # where in the texture the strands of the hair are drawn (u0, v0, u1, v1)
HAIR_MEAN = 0.5                         # the strands' mean (linear); the hair's vertices carry its colour over this


def _row_latitudes(rows):
    """Latitudes of the head's rows: closer together down the face, where the nose, the lips and the chin are."""
    fine = np.linspace(-math.pi / 2, math.pi / 2, 4001)
    density = 1.0 + 1.8 * np.exp(-((np.sin(fine) + 0.32) / 0.48) ** 2)
    total = np.concatenate([[0.0], np.cumsum((density[1:] + density[:-1]) / 2)])
    return np.interp(np.linspace(0.0, 1.0, rows + 1), total / total[-1], fine)


HEAD_LATS = _row_latitudes(HEAD_ROWS)


class Portrait(NamedTuple):
    # Relative skull width, jaw and nose adjustments in mm, eye spacing,
    # opening and lip fullness. These are original character designs.
    width: float = 1.
    jaw: float = 0.
    nose: float = 0.
    eyes: float = 31.5
    opening: float = 1.
    lips: float = 1.


DEFAULT_PORTRAIT = Portrait()
PORTRAITS = {
    'person_01':       Portrait(.973,-1.6, 1.3,30.2,.91,1.03),
    'person_02':       Portrait(.982,-.8,-1.2,32.1,.98,1.13),
    'person_03':       Portrait(1.01,1.,-.2,33.,1.09,1.18),
    'person_04':       Portrait(1.04,2.9,-1.8,30.8,1.07,.94),
    'person_05':       Portrait(1.03,3.2,.7,32.1,.87,.96),
    'person_06':       Portrait(.965,.5,1.6,30.,.93,.9),
    'person_07':       Portrait(.958,-3.3,-2.4,31.,1.03,1.17),
    'person_08':       Portrait(1.,2.3,.5,31.4,.9,.86),
    'ground_crew_01':  Portrait(1.032,3.7,-1.,32.9,.89,.93),
    'ground_crew_02':  Portrait(.979,-2.,.7,30.6,.97,1.08),
    'staff_01':        Portrait(1.02,1.4,-.5,31.9,1.04,1.),
    'pilot_01':        Portrait(1.028,3.3,-.7,32.6,.98,.92),
    'officer_01':      Portrait(1.012,1.8,2.1,30.5,.88,1.1),
    'child_01':        Portrait(1.,1.4,-1.3,35.6,1.1,1.),
    'child_02':        Portrait(.97,.2,-2.2,37.,1.14,.89),
    'child_03':        Portrait(1.033,3.,-2.4,40.6,1.17,1.12),
}


def head_form(spec):
    """Half the skull's width, height and depth, and its centre. A head varies less than a stature does, so a
    short figure's is a little larger for its body."""
    # a child's head is nearer an adult's size than its body is (a seven-year-old's is a sixth of its height)
    power = 0.75 if spec.get('age', 35) < 13 else 0.5
    adult = spec.get('age',35) > 16
    build = np.clip((spec.get('girth',1)-1)*.4,-.034,.045) if adult else 0.
    profile = spec.get('portrait', DEFAULT_PORTRAIT)
    half = np.array([.0775*(1+build)*profile.width,.114,.098*(1+build*.55)]) * (REFERENCE_M / spec['height']) ** power
    return half, np.array([0.0, CHIN_Y + half[1], 0.006])


def head_theta(j):
    """The angle of the j-th column round the head (0 looks forward): closer together across the face."""
    s = 2.0 * j / HEAD_COLUMNS - 1.0
    return math.pi * (0.55 * s + 0.45 * s ** 3)


def jaw_taper(spec):
    return (.315 if spec['sex']=='f' else .25) - .024*spec.get('portrait', DEFAULT_PORTRAIT).jaw


def hairline(style, theta):
    """The sine of the latitude below which there is no hair: high over the forehead, down past the ears, low
    at the back."""
    low, high, _ = HAIR[style]
    if style in ('bob', 'long'):                              # parted in the middle and falling past the ears
        turn = abs(math.degrees(theta))
        return high - .08*smooth(18., 44., turn) + (low+.08-high)*smooth(41., 99., turn)
    # worn short or tied back: level across the forehead, down at the temple, over the ear, and down to the nape
    turn = abs(math.degrees(theta))
    if style == 'side_part':                                  # parted on the left: swept across, lower on the right
        high -= 0.20 * smooth(15.0, -35.0, math.degrees(theta)) * (1 - smooth(50.0, 80.0, turn))
    side = .205*math.exp(-((turn-74.)/8.7)**2) if style in SHORT_STYLES else 0.
    return high + (EAR_TOP-high)*smooth(36., 80., turn) + (low-EAR_TOP)*smooth(99., 125., turn) - side


def skull(spec, half, lat, theta, features=True):
    """A point of the head's skin from its centre. A head is not an egg: across the face and down its sides it is
    flatter than at the back, the jaw narrows to a chin that stands forward, and the back of the skull turns in to
    the neck. On that form (`features` False) lie the features: sockets the eyes sit in, a brow, a nose with a
    bridge, a tip and wings, lips, the hollow under them, a chin, cheekbones and the corner of the jaw. What a face
    looks like is in the texture; these shapes are what it shows against the sky and from the side."""
    female = spec['sex'] == 'f'
    d = np.array([math.cos(lat) * math.sin(theta), math.sin(lat), math.cos(lat) * math.cos(theta)])
    k = 2.0 + 0.32 * max(0.0, d[2] / max(1e-9, math.cos(lat))) * smooth(-0.95, -0.2, d[1])
    sx, cz = math.sin(theta), math.cos(theta)
    across = np.array([math.copysign(abs(sx) ** (2 / k), sx), math.copysign(abs(cz) ** (2 / k), cz)])
    p = np.array([math.cos(lat) * across[0], d[1], math.cos(lat) * across[1]]) * half
    front = max(0.0, d[2])
    if d[1] < 0:                                              # the jaw narrows to the chin, which sits forward
        p[0] *= 1 - jaw_taper(spec) * d[1] ** 2 * (0.6 + 0.4 * front)
        p[2] += 0.012 * front * (-d[1]) ** 1.5
        p[2] *= 1 - 0.30 * (-d[1]) ** 3 * (1 - front)          # and the back of the skull turns in to the neck
    # Seen from the side a face is nearly upright from the brow to the chin: the lower face comes forward of the
    # round form, and under the jaw the head goes back to the neck.
    ahead = max(0.0, math.cos(theta)) ** 1.15
    p[2] += 0.001 * float(np.interp(d[1], [-1., -.988, -.953, -.91, -.842, -.77, -.6, -.35, 0.], [17., 24., 32., 33.4, 29., 20.8, 12., 4., 0.])) * ahead
    if d[1] > 0.2:                                            # the crown is a little fuller behind than before
        p[2] -= 0.006 * smooth(0.2, 0.9, d[1]) * (1 - front)
    corner = math.exp(-(((abs(theta) - math.radians(68)) / math.radians(24)) ** 2 + ((p[1] * 1000 + 80) / 22) ** 2))
    profile = spec.get('portrait', DEFAULT_PORTRAIT)
    p[0] += math.copysign(((.0031 if female else .0066) + .001*profile.jaw)*corner, d[0])          # the corner of the jaw
    temple = math.exp(-(((abs(theta) - math.radians(64)) / math.radians(16)) ** 2 + ((p[1] * 1000 - 34) / 22) ** 2))
    p[0] -= math.copysign(0.0028 * temple, d[0])                                  # the temples, a little in
    if not features:
        return p
    x, y = p[0] * 1000, p[1] * 1000                           # millimetres from the middle line and above the eyes
    ax = abs(x)
    face = smooth(0.0, 0.35, d[2])
    g = lambda cx, cy, sx_, sy: math.exp(-(((ax - cx) / sx_) ** 2 + ((y - cy) / sy) ** 2))
    dz = -5.5 * g(profile.eyes, 3, 15, 11)                                                  # the eye sits in its socket
    dz += 3.15 * g(profile.eyes, 0.5, 10., 6.5*profile.opening)
    dz += .89 * g(profile.eyes, -5., 11., 2.35)                                              # and fills it, under its lids
    dz += (2.0 if female else 3.4) * math.exp(-((y - 20) / 8) ** 2) * math.exp(-(ax / 46) ** 4)   # the brow
    dz -= 1.6 * g(0, 9, 9, 6)                                                     # the bridge begins below it
    ridge = float(np.interp(y, [-57, -53, -47, -42, -36, -29, -12, 2, 10], [0., 2.5, 14., 16. if female else 17.2, 16., 14., 8., 3.5, 0.]))
    width = float(np.interp(y, [-53, -42, -25, 0, 10], [14.0, 12.1, 9.2, 7.9, 6.0]))
    dz += ridge * math.exp(-(x / width) ** 2)                                     # the nose
    dz += (3.4 + .75*profile.nose) * g(0, -40, 10.4, 8.6)                                               # its tip, rounded
    wing = g(15.0, -45, 6.0, 6.5)
    dz += 5.9 * wing                                                              # its wings
    dz += 3.4 * profile.lips * g(0, -64, 18, 5.2)                                                # the upper lip
    dz += 4.0 * profile.lips * g(0, -77, 16, 5.1)                                                # the lower lip
    dz -= 1.1 * g(0, -70.5, 21, 2.2)                                              # the line between them
    dz -= 1.5 * g(0, -88, 15, 3.6)                                                # the hollow under the lower lip
    dz += 5.1 * g(0, -100, 22, 13)                                                # the chin
    cheek = g(47, -23, 15, 12)
    dz += 2.4 * cheek                                                             # the cheekbones
    if not female:
        dz -= 1.0 * g(45, -58, 12, 14)                                            # and under them
    p[2] += dz / 1000 * face
    p[0] += math.copysign((2.0 * wing + 2.4 * cheek) / 1000 * face, d[0])
    return p


def skull_normal(spec, half, lat, theta):
    """The normal of the head's smooth form (its features left out) at a place on it."""
    e = 1e-3
    lat = max(-math.pi / 2 + 2 * e, min(math.pi / 2 - 2 * e, lat))
    du = skull(spec, half, lat, theta + e, False) - skull(spec, half, lat, theta - e, False)
    dv = skull(spec, half, lat + e, theta, False) - skull(spec, half, lat - e, theta, False)
    n = np.cross(du, dv)
    if np.linalg.norm(n) < 1e-12:
        return np.array([0.0, math.copysign(1.0, lat), 0.0])
    n /= np.linalg.norm(n)
    out = skull(spec, half, lat, theta, False)
    return n if n @ out >= 0 else -n


def face_point(spec, half, x, y):
    """(angle round the head, latitude) of the place on the face x mm to the figure's left of its middle line
    and y mm above its eyes, on the head as it is made (skull, with its features)."""
    half = np.asarray(half, float)
    lat = math.asin(max(-0.999, min(0.999, y / (half[1] * 1000))))
    theta = math.asin(max(-1.0, min(1.0, x / (half[0] * 1000 * max(0.2, math.cos(lat))))))
    e = 1e-4
    for _ in range(8):
        p = skull(spec, half, lat, theta)[:2] * 1000
        miss = p - (x, y)
        if abs(miss).max() < 0.02:
            break
        a = (skull(spec, half, lat, theta + e)[:2] * 1000 - p) / e
        b = (skull(spec, half, lat + e, theta)[:2] * 1000 - p) / e
        det = a[0] * b[1] - a[1] * b[0]
        if abs(det) < 1e-9:
            break
        step_theta = (miss[0] * b[1] - miss[1] * b[0]) / det
        step_lat = (a[0] * miss[1] - a[1] * miss[0]) / det
        theta = max(-math.pi, min(math.pi, theta - max(-0.3, min(0.3, step_theta))))
        lat = max(-math.pi / 2 + 1e-3, min(math.pi / 2 - 1e-3, lat - max(-0.3, min(0.3, step_lat))))
    return theta, lat


def figure_seed(spec):
    return int(hashlib.sha256(spec['title'].encode()).hexdigest()[:8], 16)


def hair_uv(u, v):
    """A place in the strands' part of the texture: u round the head (0 to 1), v down the hair (0 to 1)."""
    u0, v0, u1, v1 = HAIR_UV
    return (u0 + (u1 - u0) * min(1.0, max(0.0, u)), v0 + (v1 - v0) * min(1.0, max(0.0, v)))


def hair_colour(c):
    """The colour the hair's vertices carry: the strands drawn over it average to the hair's own colour."""
    return np.clip(c['hair'] / HAIR_MEAN, 0.0, 1.0)


def head(s, spec, c):
    """Skull, jaw, nose and lips as one skin, ears, and hair as a shell over the skull, lying in locks."""
    half, centre = head_form(spec)
    rows, columns = HEAD_ROWS, HEAD_COLUMNS
    weights = {'head': 1.0}
    grid = []
    start = len(s.position)
    smooth_normals = []
    # Keep every sample across the eyes, mouth and nose. Under the hair
    # behind the ears, a coarser arc is enough for the untextured skull.
    meridians = [j for j in range(columns + 1) if j % 2 == 0 or 12 <= j <= columns-12]
    for i, latitude in enumerate(HEAD_LATS):
        # Keep the skull watertight under the opaque crown. From above
        # the highest hairline, the hair shell carries its own silhouette.
        if spec['hair'] != 'none' and math.sin(latitude)>.76 and i%2 and i!=rows:
            continue
        lat = float(latitude)
        row = []
        for j in meridians:
            theta = head_theta(j)
            at = len(s.position)
            s.position.append(centre + skull(spec, half, lat, theta)); s.colour.append(np.ones(3)); s.weights.append(weights)
            s.uv.append(((theta / (2 * math.pi) + 0.5) * FACE_W / TEXTURE[0], 0.5 * (1 - (0.02 + 0.96 * (lat / math.pi + 0.5)))))
            smooth_normals.append(skull_normal(spec, half, lat, theta))
            row.append(at)
        grid.append(row)
    s.face = (start, len(s.position) - start, centre, half, np.array(smooth_normals))   # the skull, for its shading
    for i in range(len(grid)-1):
        for j in range(len(meridians)-1):
            a, b, cc, d = grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]
            s.faces += [(a, b, cc), (a, cc, d)]
    style = spec['hair']
    X, Y, Z = np.eye(3)
    if style in EARS_SHOW:
        ears(s, spec, c, half, centre)
    if style == 'none':
        return
    rng = np.random.default_rng(figure_seed(spec))
    phases = rng.uniform(0, 2 * math.pi, 8)
    hair = hair_colour(c)
    low, high, thick = HAIR[style]
    loose = style in ('bob', 'long')

    def lock(theta, lat):
        """-1..1: the hair lies in locks, a little apart, that run down from the crown."""
        sweep = theta + 0.35 * math.sin(lat)
        return (0.40 * math.sin(7 * sweep + phases[0] + 1.5 * lat) + 0.35 * math.sin(17 * sweep + phases[1] + 3.0 * lat)
                + 0.25 * math.sin(29 * sweep + phases[2] - 2.0 * lat))

    def edge_of(theta):
        """The hairline, a little ragged where the hair stops (a fringe is not cut with a ruler)."""
        ragged = (0.014 if not loose else 0.012) * (0.5 * math.sin(23 * theta + phases[3]) + 0.3 * math.sin(41 * theta + phases[4]) + 0.2 * math.sin(67 * theta + phases[5]))
        return max(-1.0, min(1.0, hairline(style, theta) + ragged * (0.4 + 0.6 * (1 + math.cos(theta)) / 2)))
    # Sample from the hairline itself, not from the chin. Clamping a copy
    # of the skin grid left a thousand unused vertices and folded quads.
    shell = []
    bands = 21 if loose else 27
    for i in range(bands + 1):
        phase = i/bands
        row = []
        for j in range(columns + 1):
            theta = head_theta(j)
            line = edge_of(theta)
            edge_lat = math.asin(line)
            here = edge_lat + phase*(math.pi/2 - edge_lat)
            base = skull(spec, half, here, theta)
            edge = smooth(0.0, 0.26, math.sin(here) - line)
            if loose:                                         # worn long it thins only where it frames the face
                edge = max(edge, smooth(55.0, 95.0, abs(math.degrees(theta))))
            out = base / np.linalg.norm(base)
            fuller = 0.62 + 0.95 * max(0.0, math.sin(here)) ** 1.5
            parted = 1.0
            if loose:                                         # parted in the middle, from the forehead to the crown
                parted -= 0.55 * math.exp(-(theta / 0.07) ** 2) * smooth(0.40, 0.55, math.sin(here)) * (1 - smooth(0.90, 0.99, math.sin(here)))
            cut = 1.0
            rise, turn = math.sin(here), abs(math.degrees(theta))
            if style in SHORT_STYLES:                         # cut shorter at the sides, fuller over the front of the crown
                cut += {'short': 0.55, 'crop': 0.25, 'dandy': 0.40, 'two_block': 0.50, 'side_part': 0.30, 'perm': 0.20}[style] \
                    * math.exp(-(theta / 0.75) ** 2) * math.exp(-((rise - 0.74) / 0.16) ** 2)
                sides = smooth(45.0, 80.0, turn) * (1 - smooth(125.0, 165.0, turn)) * (1 - smooth(0.25, 0.70, rise))
                back = smooth(120.0, 160.0, turn) * (1 - smooth(-0.10, 0.35, rise))
                cut -= {'two_block': 0.80, 'perm': 0.10}.get(style, 0.40) * sides
                if style == 'two_block':                      # and the back taken up close to the nape
                    cut -= 0.70 * back
            if style == 'side_part':                          # the parting, and the hair swept up and across from it
                cut -= 0.65 * math.exp(-((theta - 0.40) / 0.05) ** 2) * smooth(0.50, 0.62, rise) * (1 - smooth(0.86, 0.97, rise))
                cut += 0.45 * math.exp(-((theta + 0.30) / 0.55) ** 2) * math.exp(-((rise - 0.62) / 0.20) ** 2)
            texture = lock(theta, here)
            if style == 'perm':                               # small curls all over
                texture = math.sin(27 * theta + phases[6]) * math.sin(33 * here + phases[7]) * 0.7 + 0.3 * lock(theta, here)
            body = thick * (0.08 + 0.92 * edge) * fuller * parted * cut * (1 + (0.16 if loose else 0.22 if style == 'perm' else 0.12) * texture * edge)
            # The final ring has coincident tips even where locks part.
            body += smooth(.77, .992, phase) * (1.62*thick - body)
            s.position.append(centre + base + out * body)
            s.colour.append(hair * (0.74 + 0.26 * edge) * (0.94 + 0.06 * texture))
            slant = -0.06 * math.sin(here) if style == 'side_part' else 0.0     # swept hair runs across, not down
            s.uv.append(hair_uv(theta / (2 * math.pi) + 0.5 + slant, (1 - math.sin(here)) / 2 * 0.80))
            s.weights.append(weights)
            row.append(len(s.position) - 1)
        shell.append(row)
    for i in range(bands):
        for j in range(columns):
            a,b = shell[i][j:j+2]
            d,cc = shell[i+1][j:j+2]
            s.faces.append((a,b,cc))
            if i < bands-1:
                s.faces.append((a,cc,d))
    wide, cy = half[0] / 0.0775, centre[1]
    if loose:
        hair_fall(s, spec, hair, wide, cy, rng)
    fringe = FRINGE.get(style, spec.get('bangs'))
    if fringe:
        bangs(s, spec, hair, half, centre, rng, fringe)
    if style == 'bun':
        mirror = lambda phi: hair_uv(1 - abs(phi / math.pi - 1), 0.30)
        s.loft([dict(centre=(0, cy - 0.006, -0.094), u=X, w=Y, a=0.030, b=0.030, colour=hair, weights=weights, uv=mirror),
                dict(centre=(0, cy - 0.004, -0.108), u=X, w=Y, a=0.039, b=0.038, colour=hair * 0.96, weights=weights, uv=mirror),
                dict(centre=(0, cy - 0.002, -0.126), u=X, w=Y, a=0.042, b=0.041, colour=hair * 0.92, weights=weights, uv=mirror),
                dict(centre=(0, cy + 0.000, -0.146), u=X, w=Y, a=0.030, b=0.029, colour=hair * 0.86, weights=weights, uv=mirror),
                dict(centre=(0, cy + 0.001, -0.156), u=X, w=Y, a=0.012, b=0.012, colour=hair * 0.82, weights=weights, uv=mirror)], n=16, start=False)


def bangs(s, spec, hair, half, centre, rng, kind):
    """A fringe over the forehead, standing a little off it: 'full' to the brows (a dandy cut, a two-block), or
    'see_through', thin locks with the forehead showing between them, as is worn in Korea."""
    weights = {'head': 1.0}
    phases = rng.uniform(0, 2 * math.pi, 4)
    rows, columns = 7, 30
    top, reach = 0.68, math.radians(42 if kind == 'full' else 36)
    grid = []
    vertex_from, face_from = len(s.position), len(s.faces)
    for j in range(columns + 1):
        theta = -reach + 2 * reach * j / columns
        k = j / columns
        if kind == 'full':                                    # to just above the brows, the ends uneven
            end = 0.301 + 0.024 * math.sin(13 * theta + phases[0]) + 0.011 * math.sin(37 * theta + phases[1]) + 0.08 * (2 * k - 1) ** 4
        else:                                                 # locks and gaps: every other one stops short
            lock = 0.5 + 0.5 * math.cos(2 * math.pi * 6.5 * k + phases[2])
            end = .377 + .016*math.sin(18*theta+phases[3]) + .037*(1.-lock)**2 + .103*(2*k-1)**4
        line = []
        for i in range(rows + 1):
            f = i / rows
            rise = top - (top - end) * f
            turn = theta + (.087+.13*math.sin(3.9*theta+phases[0]))*f**1.68
            base = skull(spec, half, math.asin(rise), turn)
            out = base / np.linalg.norm(base)
            lift = (0.011 if kind == 'full' else 0.008) * (1 - f) + 0.003 + 0.002 * f * (1 - f)
            line.append(len(s.position))
            s.position.append(centre + base + out * lift + np.array([0.0, -0.004 * f * f, 0.0]))
            s.colour.append(hair * (1.09 - .21*f + .125*math.sin(29*theta+phases[1])))
            s.uv.append(hair_uv(theta / (2 * math.pi) + 0.5, 0.35 + 0.25 * f))
            s.weights.append(weights)
        grid.append(line)
    for a, b in zip(grid, grid[1:]):
        for i in range(rows):
            s.faces += [(a[i], b[i], b[i + 1]), (a[i], b[i + 1], a[i + 1])]
    # turned to face out from the forehead
    p = np.array(s.position)
    tri = np.array(s.faces[face_from:])
    normal = np.cross(p[tri[:, 1]] - p[tri[:, 0]], p[tri[:, 2]] - p[tri[:, 0]])
    if (normal * (p[tri].mean(axis=1) - centre)).sum() < 0:
        s.faces[face_from:] = [(a, c_, b) for a, b, c_ in s.faces[face_from:]]


def hair_fall(s, spec, hair, wide, cy, rng):
    """Hair worn long or in a bob, falling behind the ears and down the neck or the back: a sheet of locks whose
    ends are not all one length, turned in at its edge so that it has a thickness."""
    long = spec['hair'] == 'long'
    length = 1.36 if long else 1.535
    head_w, neck_w = {'head': 1.0}, blend(('head', 0.7), ('neck', 0.3))
    low_w = blend(('head', 0.35), ('chest', 0.65)) if long else blend(('head', 0.7), ('neck', 0.3))
    end_w = {'chest': 1.0} if long else blend(('head', 0.6), ('neck', 0.4))
    # (height, depth of the middle, half breadth, half depth, weights) from where it leaves the head to its ends
    keys = [(cy + 0.050, -0.030, 0.062 * wide, 0.070, head_w), (cy - 0.010, -0.026, 0.090 * wide, 0.090, head_w),
            (cy - 0.060, -0.034, 0.096 * wide, 0.080, neck_w),
            ((cy - 0.060 + length) / 2, -0.046, (0.099 if long else 0.093) * wide, 0.064, low_w),
            (length, -0.058 if long else -0.040, (0.092 if long else 0.084) * wide, 0.048, end_w)]
    count = 12
    rows = []
    for k in range(count + 1):
        t = k / count
        f = t * (len(keys) - 1)
        i = min(int(f), len(keys) - 2)
        u = f - i
        p0, p1 = keys[max(0, i - 1)], keys[i]
        p2, p3 = keys[i + 1], keys[min(len(keys) - 1, i + 2)]
        spline = lambda a, b, c_, d: 0.5 * ((2 * b) + (-a + c_) * u + (2 * a - 5 * b + 4 * c_ - d) * u * u + (-a + 3 * b - 3 * c_ + d) * u ** 3)
        values = [spline(p0[m], p1[m], p2[m], p3[m]) for m in range(4)]
        w = {name: (1 - u) * p1[4].get(name, 0.0) + u * p2[4].get(name, 0.0) for name in set(p1[4]) | set(p2[4])}
        rows.append((t, values, {n: v for n, v in w.items() if v > 0}))
    n = 44
    phases = rng.uniform(0, 2 * math.pi, 6)
    ends = [(0.040 if long else 0.016) * (0.5 + 0.5 * (0.6 * math.sin(7 * 2 * math.pi * j / n + phases[0])
                                                        + 0.4 * math.sin(13 * 2 * math.pi * j / n + phases[1]))) for j in range(n + 1)]
    ends[n] = ends[0]
    grid = []
    vertex_from, face_from = len(s.position), len(s.faces)
    for (t, (y, cz, a, b), w), inner in [(row, False) for row in rows] + [(rows[-1], True)]:   # the ends turn in
        line = []
        for j in range(n + 1):
            psi = 2 * math.pi * j / n                         # 0 at the front (hidden by the neck), round the left
            lift = ends[j] * t ** 3
            lockiness = 1 + (0.04 + 0.05 * t) * (0.6 * math.sin(9 * psi + phases[2] + 3 * t) + 0.4 * math.sin(17 * psi + phases[3]))
            curl = 0.0 if long else smooth(0.62, 1.0, t)     # a bob turns in under at its ends
            ra = a * lockiness * (1 - 0.10 * curl) * ((0.86 if long else 0.76) if inner else 1.0)
            rb = b * lockiness * (1 - 0.12 * curl) * ((0.80 if long else 0.72) if inner else 1.0)
            at = np.array([ra * math.sin(psi), y + lift + ((0.012 if long else 0.024) if inner else 0.0), cz + rb * math.cos(psi)])
            # Curve the front of the back locks behind the neck. The
            # previous elliptical section covered the throat below the jaw.
            if math.cos(psi)>0.:
                at[2] = min(at[2], -.067 + .15*smooth(.042,.081,abs(at[0])))
            line.append(len(s.position))
            s.position.append(at)
            s.colour.append(hair * (0.58 if inner else (0.92 - 0.12 * t)) * (0.95 + 0.05 * lockiness))
            s.uv.append(hair_uv(j / n, 0.30 + 0.68 * t))
            s.weights.append(w)
        grid.append(line)
    for a_, b_ in zip(grid, grid[1:]):
        for j in range(n):
            s.faces += [(a_[j], b_[j], b_[j + 1]), (a_[j], b_[j + 1], a_[j + 1])]
    s.outward(face_from, vertex_from)


def ears(s, spec, c, half, centre):
    """An ear stands out from the head: a rim round a hollow, its top a little back, opening a little forward."""
    skin = c['skin'] * np.array([1.0, 0.93, 0.92])
    weights = {'head': 1.0}
    female = spec['sex'] == 'f'
    size = 0.93 if female else 1.0
    tilt = math.radians(16)
    up = np.array([0.0, math.cos(tilt), -math.sin(tilt)])
    back = np.array([0.0, -math.sin(tilt), -math.cos(tilt)])
    for sign in (1, -1):
        theta = sign * math.radians(94)
        lat = math.asin(-14.0 / (half[1] * 1000))
        base = skull(spec, half, lat, theta, False)
        out = np.array([sign, 0.0, 0.30]); out /= np.linalg.norm(out)
        flare = back * 0.88 + np.array([sign, 0.0, 0.0]) * 0.48     # the back of the ear stands off the head
        flare /= np.linalg.norm(flare)
        root = centre + base - out * 0.004 + back * 0.004
        s.loft([dict(centre=root, u=up, w=back, a=0.025 * size, b=0.011 * size, colour=skin, weights=weights),
                dict(centre=root + out * 0.0040 + back * 0.004, u=up, w=flare, a=0.0300 * size, b=0.0165 * size, colour=skin, weights=weights),
                dict(centre=root + out * 0.0068 + back * 0.006, u=up, w=flare, a=0.0290 * size, b=0.0155 * size, colour=skin * 0.97, weights=weights),
                dict(centre=root + out * 0.0074 + back * 0.006, u=up, w=flare, a=0.0238 * size, b=0.0116 * size, colour=skin * 0.92, weights=weights),
                dict(centre=root + out*.0037 + back*.005, u=up,w=flare,a=.0205*size,b=.0092*size,
                     colour=skin*.72, weights=weights),
                dict(centre=root + out*.0065 + back*.002, u=up,w=flare,a=.0158*size,b=.0076*size,
                     colour=skin*.93, weights=weights),
                dict(centre=root + out*.001 - back*.001, u=up,w=flare,a=.0094*size,b=.0052*size,
                     colour=skin*[.59,.43,.40], weights=weights)],
               n=16, start=False)


def extras(s, spec, c, J, chest_w, girth):
    """What a person carries or wears over their clothes."""
    X, Y, Z = np.eye(3)
    chest = {'chest': 1.0}
    for item in spec.get('extras', ()):
        if item == 'backpack':
            colour = c['bag']
            s.loft([dict(centre=(0, 1.42, -0.125 * girth), u=X, w=Z, a=0.115, b=0.030, colour=colour, weights=chest, power=3.0),
                    dict(centre=(0, 1.34, -0.160 * girth), u=X, w=Z, a=0.135, b=0.062, colour=colour, weights=chest, power=3.2),
                    dict(centre=(0, 1.18, -0.165 * girth), u=X, w=Z, a=0.138, b=0.070, colour=colour, weights=blend(('chest', 0.6), ('spine', 0.4)), power=3.2),
                    dict(centre=(0, 1.06, -0.150 * girth), u=X, w=Z, a=0.125, b=0.055, colour=colour * 0.9, weights={'spine': 1.0}, power=3.0)], n=14)
            bust = 0.026 if spec['sex'] == 'f' else 0.0
            for sign in (1, -1):                              # the straps over the shoulders, lying on the chest
                points = [(sign * chest_w * 0.62, 1.20, 0.105 * girth + bust * 0.2), (sign * chest_w * 0.64, 1.29, 0.108 * girth + bust * 1.2),
                          (sign * chest_w * 0.66, 1.37, 0.108 * girth + bust * 0.7),
                          (sign * chest_w * 0.62, 1.455, 0.02), (sign * chest_w * 0.60, 1.42, -0.10 * girth)]
                s.loft([dict(centre=p, u=X, w=(Z if k in (0, 1, 2) else Y), a=0.021, b=0.007, colour=colour * 0.8, weights=chest, power=3.0)
                        for k, p in enumerate(points)], n=8)
        elif item == 'tote':                                  # a bag on the left shoulder, hanging at the hip
            colour = c['bag']
            s.loft([dict(centre=(0.215 * girth + 0.01, 1.06, 0.0), u=Z, w=X, a=0.150, b=0.045, colour=colour, weights={'spine': 1.0}, power=3.5),
                    dict(centre=(0.220 * girth + 0.01, 0.94, 0.0), u=Z, w=X, a=0.160, b=0.055, colour=colour, weights=blend(('spine', 0.6), ('pelvis', 0.4)), power=3.5),
                    dict(centre=(0.220 * girth + 0.01, 0.82, 0.0), u=Z, w=X, a=0.150, b=0.050, colour=colour * 0.9, weights={'pelvis': 1.0}, power=3.5)], n=12)
            for dz in (-0.07, 0.07):                          # its two handles, up to the shoulder
                s.loft([dict(centre=(0.205 * girth + 0.01, 1.06, dz), u=Z, w=X, a=0.012, b=0.006, colour=colour * 0.8, weights={'spine': 1.0}),
                        dict(centre=(0.186, 1.28, dz * 0.5), u=Z, w=X, a=0.012, b=0.006, colour=colour * 0.8, weights=chest),
                        dict(centre=(0.170, 1.412, dz * 0.25), u=Z, w=X, a=0.012, b=0.006, colour=colour * 0.8, weights=chest)], n=8)
        elif item == 'ear_defenders':
            head = {'head': 1.0}
            (hx, hy, hz), (_, cy, cz) = head_form(spec)
            ear = cy - 0.008
            # Soft pad, recess, metal retaining lip and a separate housing
            # profile, all within the figure's existing opaque draw.
            cushion = srgb('#272929')
            rim = srgb('#757c80') if spec.get('tie') else srgb('#656a69')
            for sign in (1, -1):
                shape = ((.000,.034,.042,cushion*.76),(.012,.038,.047,cushion),
                         (.017,.036,.044,cushion*.5),(.020,.037,.046,rim),
                         (.022,.037,.046,c['gear']*.68),(.032,.034,.042,c['gear']),
                         (.039,.028,.034,c['gear']*.87),(.041,.021,.027,c['gear']*.63))
                s.loft([dict(centre=(sign*(hx+offset), ear, cz), u=Z, w=Y, a=a,b=b,
                             colour=colour, weights=head, power=2.3) for offset,a,b,colour in shape],n=12)
            s.loft([dict(centre=((hx+.025)*math.sin(t), ear+(hy+.034)*math.cos(t), cz),
                         u=Z,w=np.array([math.sin(t),math.cos(t),0.]), a=.0125,b=.0048,
                         colour=cushion, weights=head,power=3.) for t in np.linspace(-1.38,1.38,11)],n=6)
        elif item == 'cap':
            head = {'head': 1.0}
            (hx, hy, hz), (_, cy, cz) = head_form(spec)
            s.loft([dict(centre=(0, cy + 0.052, cz - 0.002), u=X, w=Z, a=hx + 0.009, b=hz + 0.008, colour=c['gear'], weights=head),
                    dict(centre=(0, cy + 0.094, cz - 0.006), u=X, w=Z, a=hx - 0.002, b=hz - 0.004, colour=c['gear'], weights=head),
                    dict(centre=(0, cy + hy + 0.012, cz - 0.010), u=X, w=Z, a=0.046, b=0.058, colour=c['gear'], weights=head)], n=16, start=False)
            s.loft([dict(centre=(0, cy + 0.055, cz + hz - 0.010), u=X, w=Y, a=0.070, b=0.006, colour=c['gear'] * 0.8, weights=head, power=3.0),
                    dict(centre=(0, cy + 0.048, cz + hz + 0.050), u=X, w=Y, a=0.060, b=0.005, colour=c['gear'] * 0.8, weights=head, power=3.0),
                    dict(centre=(0, cy + 0.044, cz + hz + 0.072), u=X, w=Y, a=0.030, b=0.004, colour=c['gear'] * 0.8, weights=head)], n=10)
        elif item == 'lanyard':
            s.loft([dict(centre=(0, 1.26, 0.118 * girth), u=X, w=Y, a=0.030, b=0.042, colour=srgb('#f2f2ee'), weights=chest, power=4.0),
                    dict(centre=(0, 1.26, 0.124 * girth), u=X, w=Y, a=0.030, b=0.042, colour=srgb('#f2f2ee'), weights=chest, power=4.0)], n=8)


# ---- the face ---------------------------------------------------------------------------------------------------

@functools.lru_cache(maxsize=1)
def cast_reference():
    """Immutable material reference for the fictional cast. Never loaded in the viewer."""
    root = Path(__file__).with_name('cast_reference')
    calibration = json.loads((root / 'projection.json').read_text('utf8'))
    source = (root / calibration['source']).read_bytes()
    if hashlib.sha256(source).hexdigest() != calibration['sha256']:
        raise ValueError('Cast reference differs from its calibration')
    with Image.open(io.BytesIO(source)) as plate:
        if list(plate.size) != calibration['size_px']:
            raise ValueError('Invalid cast reference dimensions')
        samples = np.asarray(plate.convert('RGB'))
    samples.flags.writeable = False
    return samples, calibration['landmarks_px']


def portrait_pixels(spec, anchors, x, y):
    """Project head coordinates (mm in bind pose) to a single front camera.

    The reference has a different scale at the chin, lips, nostrils and
    pupils for every character. Fit these before the model is skinned.
    """
    lx, ly, rx, ry, nx, ny, mx, my, mouth_half, chin = anchors
    eye_mm = spec['portrait'].eyes
    lip_mm = 22.7 if spec['sex'] == 'f' else 24.5
    pupil = (ly + ry) * .5
    vertical = [-114., -70.5, -46., 0., 60.]
    centre = np.interp(y, vertical, [mx, mx, nx, (lx+rx)*.5, (lx+rx)*.5])
    v = np.interp(y, vertical, [chin, my, ny, pupil, pupil-75.])
    lower = np.clip((-y-42.)/25., 0., 1.)
    lower = lower*lower*(3.-2.*lower)
    u = centre + x * ((rx-lx)/(2.*eye_mm)*(1.-lower) + mouth_half/lip_mm*lower)
    v += (ry-ly)*.5*np.clip(x/eye_mm, -1.2, 1.2)*np.clip((y+40.)/32., 0., 1.)
    # Match the lifted mouth corners and eyebrow arch of the sculpt.
    v += 3.35 * np.minimum(1., (x/lip_mm)**2) * np.exp(-((y+70.5)/9.)**2)
    v += 1.95 * np.clip((np.abs(x)-15.)/16., 0., 1.) * np.exp(-((y-22.)/9.)**2)
    return u, v


def portrait_material(spec, half, theta, lat, base):
    """Bake the calibrated diffuse projection into the existing model UVs.

    The silhouette, ears, scalp and neck keep their authored material.
    Lights, skinning and head turns act on the original three-dimensional
    surface. No billboard, extra primitive or second texture in flight.
    """
    atlas, rows = cast_reference()
    anchors = rows[spec['portrait_id']]

    def ramp(lo, hi, d):
        f = np.clip((d-lo)/(hi-lo), 0., 1.)
        return f*f*(3.-2.*f)

    # Same superellipse and jaw as skull(). Project vertically from the
    # anatomical eye plane so the eyes stay centred in their sockets.
    z, st = np.cos(theta), np.sin(theta)
    sy, cy = np.sin(lat), np.cos(lat)
    y = 1000.*half[1]*sy
    power = 2./(2.+.32*z*ramp(-.95, -.2, sy))
    x = 1000.*half[0]*cy*np.sign(st)*np.abs(st)**power
    x *= 1.-jaw_taper(spec)*np.minimum(0.,sy)**2*(.6+.4*z*cy)
    a = np.abs(x)
    x += np.sign(x)*(2.*np.exp(-(((a-15.)/6.)**2+((y+45.)/6.5)**2))
                     + 2.4*np.exp(-(((a-47.)/15.)**2+((y+23.)/12.)**2)))
    u, v = portrait_pixels(spec, anchors, x, y)
    # Bilinear sampling, within this person's part of the material sheet.
    i = np.clip(u.astype(int), 0, atlas.shape[1]-2)
    j = np.clip(v.astype(int), 0, atlas.shape[0]-2)
    f, g = (u-i)[...,None], (v-j)[...,None]
    top = (1.-f)*atlas[j,i] + f*atlas[j,i+1]
    bottom = (1.-f)*atlas[j+1,i] + f*atlas[j+1,i+1]
    albedo = (1.-g)*top + g*bottom
    # Neutral reflectance of each face relative to the neck and hands.
    sample = ((a>19)&(a<42)&(y>-30)&(y<-15)) | ((a<24)&(y>29)&(y<36))
    rest = np.array(list(bytes.fromhex(spec['colours']['skin'][1:])))
    gain = np.clip(rest/np.maximum(1., np.median(albedo[sample],axis=0)), .75, 1.32)
    # Let the material approach the actor's own skin at hair, neck and
    # temples. A frontal photograph has no samples for the side of the jaw.
    # Reject dark off-axis samples (projected hair next to the eyebrow,
    # collar or background) before applying the model's own hairstyle.
    scatter = (.047 + .087*ramp(-43., -60., y))[..., None]
    diffuse = (1.-scatter)*1.041*albedo*gain + scatter*rest
    luma = np.array([.2126, .7152, .0722])
    level = (diffuse@luma)/(rest@luma)
    periphery = np.maximum.reduce([ramp(24., 31., y), ramp(45., 59., a),
                                   ramp(-40., -64., y)*ramp(27., 34., a)])
    cover = 1.-periphery*ramp(.83, .47, level)
    cover *= ramp(1.14, .72, np.abs(theta))*ramp(-109., -90., y)
    cover *= ramp(54., 28., y)*ramp(67., 51., a)
    # Reject wisps between the front hairline and the eyebrows, including
    # those on the outside of the temples in the swept and parted cuts.
    bangs = (spec['portrait_id'] in ('person_01', 'person_07', 'child_01', 'child_03'))
    if bangs:
        ends = ramp(21., 32., y)*ramp(22., 42., a)
        cover *= 1.-ends
    return base + cover[..., None]*(diffuse-base)


def complexion(image, spec, half):
    """Low-contrast skin, beard shadow and folds in physical face coordinates.

    Detail is confined to the visible face so the single 1024 atlas stays
    compressible. The seed follows the same individual into the cabin.
    """
    rng=np.random.default_rng(figure_seed(spec)+113)
    age=spec.get('age',35)
    male=spec['sex']=='m'
    cx,cy=FACE_W//2,TEXTURE[1]//4
    region=(cx-140,cy-105,cx+140,cy+185)
    rgb=np.asarray(image.crop(region),float).copy()
    v,u=np.indices(rgb.shape[:2])
    t=(u-140+.5)*(2*math.pi/FACE_W)
    lat=(105-v-.5)*(math.pi/(.96*2*cy))
    x=np.sin(t)*np.cos(lat)*half[0]*1000
    y=np.sin(lat)*half[1]*1000
    a=np.abs(x)
    mask=np.clip((1.13-np.abs(t))*6,0,1)*np.clip((51-y)/13,0,1)*np.clip((y+102)/12,0,1)
    def band(x0,y0,w,h):
        return np.exp(-(((a-x0)/w)**2+((y-y0)/h)**2))
    # Embedded occlusion along the nose, eye sockets and lower lip.
    tone=1.-.052*band(8,-21,6,19)-.079*band(32,7,16,8)-.038*band(33,-7,12,3)
    tone+=.039*band(41,-15,16,6)+.05*band(0,-35,4,7)+.034*band(0,-92,13,6)
    tone-=.085*band(4,-48,8,2.6)+.043*band(6,-83,12,3.4)
    tone-=.046*band(19-(y+41)*.39,-59,2.35,15)*np.clip(age/41,.12,1.23)
    tone-=.078*band(55,-46,13,26)
    tone-=.058*band(33,17,19,4.2)
    # A narrow lower lid and a warm transition at the nose, interpolated
    # into the atlas before minification.
    eye = spec.get('portrait',DEFAULT_PORTRAIT).eyes
    rim = -5.3 + .013*(a-eye)**2
    tone+=.052*band(eye,rim-.65,11.5,1.1)-.083*band(eye,rim-2.,11.,1.02)
    tone-=.065*band(9.2,-41,3.4,6.1)+.092*band(7.,-46.1,3.1,1.62)
    tone+=.05*band(1.,-42,5.9,2.4)-.076*band(2.,-54,1.8,5.)
    tone-=.076*band(18.,-48.,2.0,4.4)
    tone+=.044*band(6,-75.,9.,1.8)
    if age>=33:
        lines=np.clip((age-28.)/28.,0.,1.)
        for level in (31.,39.,46.):
            tone-=lines*.043*band(5.,level-.006*x*x+np.sin(x*.15),34.,.86)
        tone-=lines*.068*band(47.,-3.-(a-47)*.56,6.6,.84)
    tone+=.022*band(28,1,6,8)
    if age>=17 and male:
        beard=np.clip((a-16)/24,0,1)*np.clip((-y-23)/39,0,1)+.47*band(0,-61,23,6)+.8*band(0,-92,33,11)
        tone-=.115*beard
    else:
        beard=0.
    # Tissue colour is not spatially uniform. The high-frequency part is
    # luminance only to avoid coloured speckles when mipmapped.
    flush=band(42,-27,20,16)+.36*band(11,-44,13,7)+.19*band(0,28,40,24)
    detail=np.clip(1.-(x/62)**4,0,1)*np.clip(1.-((y+22)/74)**4,0,1)
    grain=rng.normal(0,1.,x.shape)*detail*(1.57+3.7*beard)
    # Faint irregular pigment across the cheekbones. Keep the forehead,
    # whites and eyelids clear at oblique view angles.
    grain += band(38.,-22.,21.,11.)*np.maximum(0.,rng.normal(0,1.,x.shape)-1.25)*-13.
    tint=rgb*(tone[:,:,None]-1)+flush[:,:,None]*[3.,-2.6,-2.]
    final=rgb+mask[:,:,None]*(tint+grain[:,:,None])
    if spec.get('portrait_id'):
        final=portrait_material(spec,half,t,lat,final)
    image.paste(Image.fromarray(np.uint8(np.rint(np.clip(final,0,255)))),region)
    return image


def scalp_material(image, spec, half):
    """Blend the skin into the actor's hair at the edge of the shell.

    Sines of latitude are the same as the geometry. The strip wraps around
    the skull without a second sampler. Subpixel flyaways and temple colour
    soften the silhouette even after minification or a turn of the head.
    """
    style = spec['hair']
    if style == 'none':
        return image
    fw, fh = FACE_W, TEXTURE[1]//2
    theta = ((np.arange(fw)+.5)/fw-.5)*2*math.pi
    level = np.sin(((.5-(np.arange(fh)+.5)/fh)/.96)*math.pi)[:, None]
    edge = np.array([hairline(style, a) for a in theta])[None, :]
    offset = 1000.*half[1]*(level-edge)
    phase = figure_seed(spec) % 145
    shift = theta + .004*offset + .06*np.sin(3.*theta)
    tuft = 1.45*np.sin(35.*shift+phase) + .82*np.sin(82.*shift-.59*phase)
    root = np.clip(.73 + (offset+tuft)/14., 0., 1.)
    fine = .5 + .31*np.cos(205.*shift+phase)+.19*np.sin(146.*shift-1.4*phase)
    fibre = np.clip(.66 + (offset+tuft)/17.+.38*fine, 0., 1.)
    root = .62*root**2 + .38*fibre**2
    root = np.rint(root*43.)/43.
    hair = np.array(list(bytes.fromhex(spec['colours']['hair'][1:])))
    skin = np.asarray(image.crop((0, 0, fw, fh)), float)
    result = skin + root[...,None]*(hair-skin)
    image.paste(Image.fromarray(np.uint8(np.rint(result))), (0, 0))
    return image


def face_texture(spec):
    """A single texture, including the projected face, hair and garments."""
    w, h = TEXTURE[0] * 2, TEXTURE[1] * 2
    fw = 2*FACE_W
    rgb = lambda name: tuple(bytes.fromhex(spec['colours'][name][1:]))
    mix = lambda a, b, t: tuple(int(round(a[k] + (b[k] - a[k]) * t)) for k in range(3))
    half, _ = head_form(spec)
    image = Image.new('RGB', (w, h), (255, 255, 255))
    image.paste(rgb('skin'), (0, 0, fw, h // 2))
    image.paste(hair_strands(spec, w - fw, h // 4), (fw, 0))
    image.paste(torso_paint(spec, w, h // 2, rgb, mix), (0, h // 2))
    image = complexion(image.resize(TEXTURE, Image.LANCZOS), spec, half)
    image = garment_folds(scalp_material(image, spec, half), spec)
    stream = io.BytesIO()
    image.save(stream, format='PNG', optimize=True)
    return stream.getvalue()


def hair_strands(spec, w, h):
    """The strands of the hair, in grey, for the hair's own colour to be laid over: across, round the head (it
    wraps); down, from the crown to the ends. Strands of every fineness, drifting a little as they fall, darker
    between the locks, and the band of light that lies across hair where it turns to the sky."""
    rng = np.random.default_rng(figure_seed(spec) + 1)
    x = (np.arange(w) + 0.5) / w
    v = (np.arange(h) + 0.5) / h
    drift = 0.010 * np.sin(2 * math.pi * (2 * v + rng.uniform())) + 0.004 * np.sin(2 * math.pi * (5 * v + rng.uniform()))
    X = x[None, :] + drift[:, None]
    fine = np.zeros((h, w))
    for f in range(6, 150):                                   # whole numbers of turns: the pattern wraps round the head
        fine += rng.normal() / f ** 0.75 * np.sin(2 * math.pi * f * X + rng.uniform(0, 2 * math.pi))
    fine /= np.abs(fine).max()
    locks = np.sin(2 * math.pi * 7 * X + 1.3 + 3 * v[:, None]) * 0.5 + np.sin(2 * math.pi * 17 * X + 0.4 + 5 * v[:, None]) * 0.3
    breaks = np.zeros((h, w))                                 # strands catch the light unevenly along their length
    for f in (3, 7, 13):
        breaks += np.sin(2 * math.pi * (f * v[:, None] + 0.7 * np.sin(2 * math.pi * 4 * X)) + rng.uniform(0, 6)) / f
    if spec['hair'] == 'perm':                                # curls: no long strands, small round turns
        curls = np.zeros((h, w))
        for _ in range(40):
            fx, fy = rng.integers(20, 60), rng.uniform(25, 70)
            curls += np.sin(2 * math.pi * fx * X + rng.uniform(0, 6)) * np.sin(2 * math.pi * fy * v[:, None] + rng.uniform(0, 6))
        fine = 0.35 * fine + 0.65 * curls / np.abs(curls).max()
    sheen = np.exp(-((v[:, None] - 0.22) / 0.09) ** 2) + 0.55 * np.exp(-((v[:, None] - 0.52) / 0.07) ** 2)
    linear = HAIR_MEAN * (1 + 0.42 * fine - 0.16 * locks + 0.08 * breaks) * (1 + (0.55 if spec['hair'] != 'crop' else 0.25) * sheen * (0.6 + 0.4 * fine))
    linear *= HAIR_MEAN / linear.mean()
    linear = np.clip(linear, 0.05, 1.0)
    grey = np.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)
    return Image.fromarray(np.uint8(np.rint(np.repeat(grey[:, :, None], 3, axis=2) * 255)))


def garment_folds(atlas, spec):
    """Paint compressed ridges under the arms and over the belt line.

    The same UVs and mip chain carry the folds and seams at every distance.
    Quantise the *change* to keep the solid fabric between folds compressible.
    """
    w,h = TEXTURE
    cloth = np.asarray(atlas.crop((0,h//2,w,h))).astype(np.float32)
    x = (np.arange(w)+.5)*360./w-180.
    y = (TORSO_Y[1]-(np.arange(h//2)+.5)*(TORSO_Y[1]-TORSO_Y[0])/(h//2))[:,None]
    u = np.minimum(abs(x),180.-abs(x))
    v = u/90
    rng = np.random.default_rng(figure_seed(spec)+191)
    tone = np.zeros((h//2,w))
    tailored = spec['top'] in ('jacket','coat','vest')
    for height,fall,centre,span,depth,r in (
        (1.359,-.099,67,34,.085,.013), (1.265,.038,56,30,.093,.009),
        (1.229,.058,58,26,.07,.007), (1.164,-.056,43,37,.078,.011),
        (1.069,.052,38,39,.135,.009), (1.04,.049,41,40,.10,.008),
        (1.01,-.041,31,41,.104,.007), (.972,.034,44,34,.068,.012)):
        bias = rng.uniform(-.012,.012)*np.sin(x*.045)
        track = height + fall*(v-.5) + bias + .011*np.sin(.106*x+21*height)
        delta = (y-track)/r
        tone += depth*np.exp(-((u-centre)/span)**2) * (.72*np.exp(-(delta-.81)**2)-np.exp(-(delta+.41)**2))
    tone *= (1.22 if tailored else 1.) * np.clip(u*.087,0.,1.)
    tone -= .132*np.exp(-((u-76)/11)**2-((y-1.298)/.082)**2)
    # Pressed side seam. Both sides fade to the same neutral back seam.
    tone += .056*np.exp(-((u-83)/1.3)**2)-.089*np.exp(-((u-85)/1.1)**2)
    tone *= np.clip((y-.96)/.04,0.,1.) * np.clip((1.468-y)/.021,0.,1.)
    intensity = np.clip(cloth.mean(axis=2),58.,145.)
    relief = np.rint(tone*intensity)
    atlas.paste(Image.fromarray(np.uint8(np.clip(cloth+relief[:,:,None],0,255))),(0,h//2))
    return atlas


def torso_paint(spec, w, h, rgb, mix):
    """The torso's clothes, unwrapped: the figure's front is the middle, its back the two edges."""
    top, legs = spec['top'], spec['legs']
    cloth, shirt, lower = rgb('top'), rgb('shirt'), rgb('legs')
    image = Image.new('RGB', (w, h), cloth)
    draw = ImageDraw.Draw(image)
    low, high = TORSO_Y

    def at(angle_deg, y):
        return w * (angle_deg / 360.0 + 0.5), h * (1 - (y - low) / (high - low))
    line = max(3, w // 500)
    hem = hem_of(top)
    darker = lambda colour, t=0.28: mix(colour, (0, 0, 0), t)
    lighter = lambda colour, t=0.25: mix(colour, (255, 255, 255), t)
    draw.rectangle([0, at(0, hem)[1], w, h], fill=lower)
    if legs != 'skirt':
        draw.rectangle([0, at(0, 1.004)[1], w, at(0, 0.974)[1]], fill=rgb('belt'))
        draw.rectangle([at(-2.4, 0)[0], at(0, 1.006)[1], at(2.4, 0)[0], at(0, 0.972)[1]], fill=(150, 146, 138))      # the buckle
        draw.line([at(0, 0.972), at(0, low)], fill=darker(lower), width=line)                                          # the fly
    if top in ('jacket', 'coat', 'vest'):
        deep, spread = (1.15, 24.0) if top != 'vest' else (1.33, 13.0)
        half = lambda y: 1.2 + spread * max(0.0, (y - deep) / (1.47 - deep)) ** 0.85
        heights = [deep + (1.50 - deep) * k / 12 for k in range(13)]
        opening = [at(-half(y), y) for y in heights] + [at(half(y), y) for y in reversed(heights)]
        draw.polygon(opening, fill=shirt)
        if top != 'vest':
            draw.line([at(0.9, 1.47), at(0.9, deep)], fill=darker(shirt, 0.12), width=line)                              # the shirt's placket
            for y in (1.40, 1.32, 1.24):
                x, yy = at(0.9, y)
                draw.ellipse([x - line * 1.6, yy - line * 1.6, x + line * 1.6, yy + line * 1.6], fill=darker(shirt, 0.22))
        if spec.get('tie'):
            tie = rgb('tie')
            draw.polygon([at(-2.6, 1.47), at(2.6, 1.47), at(1.9, 1.445), at(4.2, 1.22), at(0, 1.17), at(-4.2, 1.22), at(-1.9, 1.445)], fill=tie)
            draw.line([at(-2.2, 1.44), at(2.2, 1.44)], fill=darker(tie), width=line)
        for side in (-1, 1):                                  # the edge of each front, and the lapel's notch
            draw.line([at(side * half(y), y) for y in heights], fill=darker(cloth, 0.34), width=line + 1)
            if top != 'vest':
                draw.line([at(side * half(1.36), 1.36), at(side * (half(1.36) + 9), 1.385)], fill=darker(cloth, 0.3), width=line)
        draw.line([at(1.2, deep), at(1.2, hem)], fill=darker(cloth, 0.38), width=line + 1)                                # the fronts meeting
        if top == 'vest':
            band = rgb('band')
            for y0, y1 in ((1.115, 1.165), (1.235, 1.285)):
                draw.rectangle([0, at(0, y1)[1], w, at(0, y0)[1]], fill=band)
            for centre in (-32, 32, -148, 148):
                draw.rectangle([at(centre - 4.5, 0)[0], at(0, 1.47)[1], at(centre + 4.5, 0)[0], at(0, 1.285)[1]], fill=band)
            draw.line([at(1.2, deep), at(1.2, hem)], fill=(70, 70, 72), width=line * 2)                                  # the zip
        else:
            for y in ((1.12, 1.04) if top == 'jacket' else (1.12, 1.02, 0.92)):
                x, yy = at(3.4, y)
                draw.ellipse([x - line * 2.6, yy - line * 2.6, x + line * 2.6, yy + line * 2.6], fill=darker(cloth, 0.45))
            draw.line([at(22, 1.30), at(35, 1.305)], fill=darker(cloth, 0.3), width=line)                                # the breast pocket
            for side in (-1, 1):
                draw.line([at(side * 20, 1.02), at(side * 38, 1.03)], fill=darker(cloth, 0.3), width=line)               # the hip pockets
    elif top in ('shirt', 'polo'):
        end = hem if top == 'shirt' else 1.36
        draw.rectangle([at(-1.5, 0)[0], at(0, 1.48)[1], at(1.5, 0)[0], at(0, end)[1]], fill=lighter(cloth, 0.10))
        draw.line([at(-1.5, 1.48), at(-1.5, end)], fill=darker(cloth, 0.2), width=line)
        draw.line([at(1.5, 1.48), at(1.5, end)], fill=darker(cloth, 0.2), width=line)
        y = 1.43
        while y > end + 0.02:
            x, yy = at(0, y)
            draw.ellipse([x - line * 1.8, yy - line * 1.8, x + line * 1.8, yy + line * 1.8], fill=lighter(cloth, 0.55))
            y -= 0.085 if top == 'shirt' else 0.045
        if top == 'shirt':
            draw.rectangle([at(20, 0)[0], at(0, 1.33)[1], at(34, 0)[0], at(0, 1.25)[1]], outline=darker(cloth, 0.2), width=line)
        if spec.get('tie'):
            tie = rgb('tie')
            draw.polygon([at(-2.6, 1.47), at(2.6, 1.47), at(1.9, 1.445), at(4.0, 1.14), at(0, 1.09), at(-4.0, 1.14), at(-1.9, 1.445)], fill=tie)
            for side in (-1, 1):                              # and epaulettes are drawn on by the same hand
                draw.rectangle([at(min(side * 58, side * 84), 0)[0], at(0, 1.47)[1], at(max(side * 58, side * 84), 0)[0], at(0, 1.435)[1]], fill=tie)
    elif top == 'hoodie':
        draw.polygon([at(-27, 1.14), at(27, 1.14), at(33, 1.00), at(-33, 1.00)], outline=darker(cloth, 0.3), fill=darker(cloth, 0.05), width=line)
        for side in (-1, 1):
            draw.line([at(side * 5, 1.47), at(side * 6.5, 1.33)], fill=(232, 230, 224), width=line + 1)
        draw.rectangle([0, at(0, hem + 0.045)[1], w, at(0, hem)[1]], fill=darker(cloth, 0.12))
    elif top == 'knit':
        for y0, y1 in ((hem, hem + 0.05), (1.455, 1.50)):
            draw.rectangle([0, at(0, y1)[1], w, at(0, y0)[1]], fill=darker(cloth, 0.07))
            for k in range(0, 360, 3):
                draw.line([at(k - 180, y0), at(k - 180, y1)], fill=darker(cloth, 0.16), width=max(1, line // 2))
    elif top == 'tshirt':
        x, y = at(0, 1.492)
        draw.ellipse([x - 17 / 360 * w, y - 0.035 / (high - low) * h, x + 17 / 360 * w, y + 0.035 / (high - low) * h], fill=rgb('skin'))
        draw.arc([x - 19 / 360 * w, y - 0.042 / (high - low) * h, x + 19 / 360 * w, y + 0.042 / (high - low) * h], 0, 180, fill=darker(cloth, 0.15), width=line + 1)
    for angle in (-90, 90):                                   # the side seams
        draw.line([at(angle, 1.36), at(angle, hem)], fill=darker(cloth, 0.10), width=max(1, line // 2))
    return image.filter(ImageFilter.GaussianBlur(1.0))


# ---- poses and clips --------------------------------------------------------------------------------------------

JOINT_ORDER = ['root', 'pelvis', 'spine', 'chest', 'neck', 'head'] + [f'{part}_{side}' for side in 'lr'
                                                                       for part in ('shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle', 'toe')]
ARMS_IN = 5.0                           # the arms hang closer than the bind pose holds them
STANCE, REACH_FRONT, REACH_BACK = 0.60, 0.27, -0.41
STRIDE_M = (REACH_FRONT - REACH_BACK) / STANCE
WALK_S = STRIDE_M / WALK_MPS


def leg(hip, ankle, pelvis_rotation, foot_pitch, toe_out=0.0):
    """Rotations of hip, knee, ankle and toe (each in its parent's frame) that put the ankle at `ankle`, the foot
    pitched (toes down positive) and turned out (toward the figure's left positive)."""
    dx, dy, dz = ankle - hip
    reach = min(math.hypot(dy, dz), THIGH + SHIN - 1e-4)
    toward = math.atan2(dz, -dy)
    inner = math.acos(max(-1, min(1, (THIGH ** 2 + reach ** 2 - SHIN ** 2) / (2 * THIGH * reach))))
    knee = math.pi - math.acos(max(-1, min(1, (THIGH ** 2 + SHIN ** 2 - reach ** 2) / (2 * THIGH * SHIN))))
    thigh = toward + inner
    side = math.degrees(math.atan2(dx, math.hypot(dy, dz)))
    thigh_world = rot('z', side) @ rot('x', -math.degrees(thigh))
    shin_world = thigh_world @ rot('x', math.degrees(knee))
    foot_world = rot('y', toe_out) @ rot('x', foot_pitch)
    toe = rot('x', -max(0.0, foot_pitch) * 0.9)
    return pelvis_rotation.T @ thigh_world, rot('x', math.degrees(knee)), shin_world.T @ foot_world, toe


def foot_track(phase):
    """Ankle (forward of the hip, height above the ground) and foot pitch (toes down positive) through one cycle."""
    phase %= 1.0
    if phase < STANCE:
        z = REACH_FRONT - (REACH_FRONT - REACH_BACK) * phase / STANCE
        pitch = -14 * (1 - smooth(0.0, 0.10, phase)) + 38 * smooth(0.36, STANCE, phase)
        return z, ANKLE_Y + 0.135 * math.sin(math.radians(max(0.0, pitch))), pitch
    u = (phase - STANCE) / (1 - STANCE)
    z = REACH_BACK + (REACH_FRONT - REACH_BACK) * (u * u * (3 - 2 * u))
    lift = 0.135 * math.sin(math.radians(38)) * (1 - u) ** 2 + 0.085 * math.sin(math.pi * u) ** 1.3
    return z, ANKLE_Y + lift, 38 * (1 - smooth(0.0, 0.5, u)) - 14 * smooth(0.5, 1.0, u)


def arms(pose, swing_l, swing_r, flex_l, flex_r, turn_l=0.0, turn_r=0.0, wrist_l=0.0, wrist_r=0.0):
    """The arms: `swing` back from the shoulder (forward negative), `flex` at the elbow, `turn` of the upper arm
    that carries the forearm across to the body's middle, and `wrist` turning the palm down from facing the thigh."""
    for side, sign, swing, flex, turn, wrist in (('l', 1, swing_l, flex_l, turn_l, wrist_l), ('r', -1, swing_r, flex_r, turn_r, wrist_r)):
        pose[f'shoulder_{side}'] = rot('x', swing) @ rot('y', -sign * turn) @ rot('z', -sign * ARMS_IN)
        pose[f'elbow_{side}'] = rot('x', -flex)
        pose[f'wrist_{side}'] = rot('y', -sign * wrist)


def walk_pose(t):
    c, sn = math.cos(2 * math.pi * t), math.sin(2 * math.pi * t)
    pelvis = rot('y', -5.0 * c) @ rot('z', 2.5 * sn) @ rot('x', 2.0)
    lift = -0.026 - 0.014 * math.cos(4 * math.pi * t)          # lowest with both feet down
    shift = np.array([0.014 * sn, lift, 0.0])
    pose = {'pelvis': pelvis, 'pelvis_shift': shift, 'spine': rot('y', 4.0 * c) @ rot('z', -1.5 * sn) @ rot('x', 1.5),
            'chest': rot('y', 4.5 * c) @ rot('z', -1.0 * sn), 'neck': rot('y', -1.5 * c) @ rot('x', -2.0), 'head': rot('y', -2.0 * c) @ rot('x', -1.5)}
    rest_pelvis = np.array([0, 0.985, 0.0])
    for side, sign, phase in (('l', 1, t), ('r', -1, t + 0.5)):
        z, y, pitch = foot_track(phase)
        hip = rest_pelvis + shift + pelvis @ (np.array([sign * HIP_X, HIP_Y, 0.0]) - rest_pelvis)
        ankle = np.array([sign * HIP_X * 0.80, y, z])
        pose[f'hip_{side}'], pose[f'knee_{side}'], pose[f'ankle_{side}'], pose[f'toe_{side}'] = leg(hip, ankle, pelvis, pitch, sign * 5.0)
    arms(pose, 17 * c - 3, -17 * c - 3, 17 - 11 * c, 17 + 11 * c, 6, 6)
    return pose


STANDS = ('relaxed', 'phone', 'clasped', 'behind')


def idle_pose(t, stand='relaxed', lean=1):
    """Standing as people stand: the weight on one leg (`lean` +1 the figure's left, -1 its right), the other knee
    easy and that foot a little out and ahead, the shoulders answering the hips; breathing, and shifting a little.
    `stand` is what the arms are doing: hanging, holding a phone up to read, clasped in front, or held behind."""
    a, b = math.sin(2 * math.pi * t), math.sin(4 * math.pi * t + 0.6)
    pelvis = rot('z', lean * 2.6 + 0.8 * a) @ rot('y', lean * 3.0 + 0.8 * a)
    shift = np.array([lean * 0.024 + 0.007 * a, -0.006 - 0.002 * abs(a), 0.0])
    reading = stand == 'phone'
    pose = {'pelvis': pelvis, 'pelvis_shift': shift, 'spine': rot('z', -lean * 1.8 - 0.5 * a) @ rot('x', 0.6 * b),
            'chest': rot('z', -lean * 1.0 - 0.3 * a) @ rot('y', -lean * 2.0) @ rot('x', 0.8 * b),
            'neck': rot('x', 11.0) @ rot('y', 1.5 * a) if reading else rot('y', 4.0 * a - lean * 1.0),
            'head': rot('x', 15.0 + 1.0 * b) @ rot('y', 2.0 * a) if reading else rot('y', 6.0 * a) @ rot('z', lean * 1.2) @ rot('x', -1.0 + 1.0 * b)}
    rest_pelvis = np.array([0, 0.985, 0.0])
    for side, sign in (('l', 1), ('r', -1)):
        free = sign != lean
        hip = rest_pelvis + shift + pelvis @ (np.array([sign * HIP_X, HIP_Y, 0.0]) - rest_pelvis)
        ankle = np.array([sign * HIP_X * (1.30 if free else 0.92), ANKLE_Y, 0.050 if free else -0.010])
        pose[f'hip_{side}'], pose[f'knee_{side}'], pose[f'ankle_{side}'], pose[f'toe_{side}'] = leg(hip, ankle, pelvis, 0.0, sign * (14.0 if free else 6.0))
    if stand == 'clasped':
        arms(pose, -7 + 0.4 * b, -7 - 0.4 * b, 54, 50, 54, 50)
    elif stand == 'behind':
        arms(pose, 12 + 0.4 * b, 12 - 0.4 * b, 42, 46, 118, 122)
    else:
        easy = 4.0 * lean
        arms(pose, -1 + 0.6 * b, -3 - 0.6 * b, 11 + easy, 11 - easy, 10, 10)
        if reading:                                           # the right hand holds it up; the eyes are on it
            pose['shoulder_r'] = rot('x', -22 + 0.5 * b) @ rot('y', 40) @ rot('z', ARMS_IN)
            pose['elbow_r'] = rot('x', -(114 + 1.0 * b))
            pose['wrist_r'] = rot('y', 25)
    return pose


SEAT_M = 0.45


def sit_pose(t, seat=SEAT_M, reach=0.415, recline=0.0, hands=None):
    """Seated on a seat `seat` metres high with the ankles `reach` ahead of the hips, leaning back `recline`
    degrees, the hands lying on the thighs. `hands` (shoulder swing, elbow bend) puts them somewhere else."""
    b = math.sin(2 * math.pi * t)
    pelvis = rot('x', -9.0 - recline)
    shift = np.array([0.0, seat + 0.085 - HIP_Y, 0.0])
    pose = {'pelvis': pelvis, 'pelvis_shift': shift, 'spine': rot('x', 2.0 + 0.5 * b), 'chest': rot('x', 3.0 + 0.6 * b),
            'neck': rot('x', 2.0 + recline * 0.5), 'head': rot('x', 2.5 + recline * 0.5) @ rot('y', 3.0 * b)}
    rest_pelvis = np.array([0, 0.985, 0.0])
    for side, sign in (('l', 1), ('r', -1)):
        hip = rest_pelvis + shift + pelvis @ (np.array([sign * HIP_X, HIP_Y, 0.0]) - rest_pelvis)
        ankle = np.array([sign * HIP_X * 1.15, ANKLE_Y, hip[2] + reach])
        pose[f'hip_{side}'], pose[f'knee_{side}'], pose[f'ankle_{side}'], pose[f'toe_{side}'] = leg(hip, ankle, pelvis, 0.0, sign * 4.0)
    swing, bend = hands if hands else (4.0 + recline, 63.0)
    palm = 0.0 if hands else 72.0
    arms(pose, swing, swing, bend, bend, 0.0, 0.0, palm, palm)
    return pose


def signal_pose(t, stand='relaxed', lean=1):
    pose = idle_pose(0.0, 'relaxed', lean)
    wave = math.sin(2 * math.pi * t)
    for side, sign in (('l', 1), ('r', -1)):
        pose[f'shoulder_{side}'] = rot('x', -68 - 6 * wave) @ rot('z', sign * 12)
        pose[f'elbow_{side}'] = rot('x', -72 - 30 * wave)
        pose[f'wrist_{side}'] = np.eye(3)
    return pose


CLIPS = {'walk': (walk_pose, WALK_S, 24), 'idle': (idle_pose, 6.0, 24), 'sit': (sit_pose, 4.0, 8), 'signal': (signal_pose, 1.3, 12)}


def clip_pose(spec, clip):
    """The pose of a clip at a fraction of its length, for this figure: how it stands is its own."""
    stand = spec.get('stand', {})
    if clip in ('idle', 'signal'):
        return lambda t: CLIPS[clip][0](t, **stand)
    return CLIPS[clip][0]


def world_matrices(joints, pose, scale=1.0):
    """4x4 of every joint for a pose (rotations in the parent's frame; rest rotations are identity)."""
    out = {}
    for name in JOINT_ORDER:
        parent, position = joints[name]
        local = np.eye(4)
        local[:3, :3] = pose.get(name, np.eye(3))
        offset = np.array(position, float) - (np.array(joints[parent][1], float) if parent else 0.0)
        if name == 'pelvis':
            offset = offset + pose.get('pelvis_shift', 0.0)
        local[:3, 3] = offset * scale
        out[name] = local if parent is None else out[parent] @ local
    return out


def skinned(positions, weights, joints, pose, scale=1.0):
    """The vertices as the pose moves them (for previews and checks)."""
    world = world_matrices(joints, pose, scale)
    out = np.zeros_like(positions)
    for name in JOINT_ORDER:
        column = np.array([w.get(name, 0.0) for w in weights])
        if not column.any():
            continue
        bind = np.eye(4); bind[:3, 3] = -np.array(joints[name][1], float) * scale
        m = world[name] @ bind
        out += column[:, None] * (positions @ m[:3, :3].T + m[:3, 3])
    return out


def skinned_normals(normals, weights, joints, pose):
    """The vertices' normals as the pose turns them."""
    world = world_matrices(joints, pose)
    out = np.zeros_like(normals)
    for name in JOINT_ORDER:
        column = np.array([w.get(name, 0.0) for w in weights])
        if column.any():
            out += column[:, None] * (normals @ world[name][:3, :3].T)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


# ---- writing the file -----------------------------------------------------------------------------------------
FACE_FILL = 0.62                        # how far a face's normals are tipped toward the sky (added to a unit normal)
FACE_FOLDS = 0.40                       # how much of the shade of its own folds a face keeps
FACE_SHAPE = 0.63                       # how much a face's normals follow its features (the rest: its smooth form)
GROUND_SHADE = (0.34, 0.36, 0.015)      # the shade under a figure: its radius (m), how dark at its middle, its height


def shade(positions, faces, normals):
    """How open each vertex is to the sky around it, as a factor for its colour: the folds of the body's own shape."""
    import open3d as o3d
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(positions.astype(np.float32)), o3d.core.Tensor(faces.astype(np.uint32)))
    count = 48
    i = np.arange(count) + 0.5
    r, phi = np.sqrt(i / count), i * math.pi * (3 - math.sqrt(5))
    samples = np.c_[r * np.cos(phi), r * np.sin(phi), np.sqrt(1 - i / count)]
    helper = np.where(np.abs(normals[:, 1:2]) < 0.9, [[0, 1.0, 0]], [[1.0, 0, 0]])
    tangent = np.cross(helper, normals); tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    bitangent = np.cross(normals, tangent)
    direction = samples[None, :, 0:1] * tangent[:, None] + samples[None, :, 1:2] * bitangent[:, None] + samples[None, :, 2:3] * normals[:, None]
    origin = np.broadcast_to((positions + normals * 0.004)[:, None], direction.shape)
    hit = scene.cast_rays(o3d.core.Tensor(np.concatenate([origin, direction], axis=2).astype(np.float32)))['t_hit'].numpy()
    return 0.42 + 0.58 * (hit > 0.30).mean(axis=1)


def assemble(spec):
    surface, joints = build_body(spec)
    # A child's larger head for its body (head_form) stands higher above the chin: the whole child is drawn a little
    # smaller so that the crown is still at its own stature (adults as they were).
    crown = (CHIN_Y + 2 * 0.114) / (CHIN_Y + 2 * head_form(spec)[0][1]) if spec.get('age', 35) < 13 else 1.0
    scale = spec['height'] / REFERENCE_M * crown
    positions = np.array(surface.position) * scale
    faces = np.array(surface.faces)
    # Filter after rounding to uploaded float coordinates. Keep the original
    # vertex order so the face range and every skin/texture seam stay paired.
    tri = positions.astype(np.float32)[faces]
    area = np.linalg.norm(np.cross(tri[:,1]-tri[:,0], tri[:,2]-tri[:,0]),axis=1)
    used, ids = np.unique(faces[area > 1.e-10], return_inverse=True)
    faces = ids.reshape(-1,3)
    positions = positions[used]
    normal = np.zeros_like(positions)
    tri = positions[faces]
    face_normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    for k in range(3):
        np.add.at(normal, faces[:, k], face_normal)
    # vertices that share a place share a normal (the seam at the back of the head)
    key = np.rint(positions / 1e-5).astype(np.int64)
    _, inverse = np.unique(key, axis=0, return_inverse=True)
    merged = np.zeros((inverse.max() + 1, 3))
    np.add.at(merged, inverse.ravel(), normal)
    normal = merged[inverse.ravel()]
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
    # The display lights a figure with the sun and a constant, so a face's own small shapes (under the nose, the
    # brow) would go dark in it, and a face turned from the sun would be dark below and light above: a mask. The
    # skull is lit as the smooth form it is, tipped toward the sky so that light reaches the whole of a face that
    # the sun is in front of; its features are in the texture, and the shade of its own folds is kept slight.
    start, count, centre, half, smooth_normal = surface.face
    first, end = np.searchsorted(used, [start,start+count])
    smooth_normal = smooth_normal[used[first:end]-start]
    start, count = first, end-first
    blended = (1 - FACE_SHAPE) * smooth_normal + FACE_SHAPE * normal[start:start + count]
    blended /= np.linalg.norm(blended, axis=1, keepdims=True)
    blended[:, 1] += FACE_FILL
    normal[start:start + count] = blended / np.linalg.norm(blended, axis=1, keepdims=True)
    open_to_sky = shade(positions, faces, normal)
    open_to_sky[start:start + count] = 1 - FACE_FOLDS * (1 - open_to_sky[start:start + count])
    colours = np.array(surface.colour)[used] * open_to_sky[:, None]
    return dict(positions=positions, normals=normal, faces=faces, colours=np.clip(colours, 0, 1), uv=np.array(surface.uv)[used],
                weights=[surface.weights[i] for i in used], joints=joints, scale=scale, skull=(start, count))


class Buffer:
    def __init__(self):
        self.blob, self.views, self.accessors = bytearray(), [], []

    def add(self, array, kind, component, target=None, normalized=False, bounds=False):
        array = np.ascontiguousarray(array)
        self.blob.extend(b'\0' * (-len(self.blob) % 4))
        view = {'buffer': 0, 'byteOffset': len(self.blob), 'byteLength': array.nbytes}
        if target:
            view['target'] = target
        self.blob.extend(array.tobytes())
        self.views.append(view)
        accessor = {'bufferView': len(self.views) - 1, 'componentType': component, 'count': int(len(array)), 'type': kind}
        if normalized:
            accessor['normalized'] = True
        if bounds:
            flat = array.reshape(len(array), -1)
            accessor['min'] = [float(v) for v in flat.min(axis=0)]
            accessor['max'] = [float(v) for v in flat.max(axis=0)]
        self.accessors.append(accessor)
        return len(self.accessors) - 1

    def image(self, data):
        self.blob.extend(b'\0' * (-len(self.blob) % 4))
        self.views.append({'buffer': 0, 'byteOffset': len(self.blob), 'byteLength': len(data)})
        self.blob.extend(data)
        return len(self.views) - 1


def write_glb(spec, body):
    joints, scale = body['joints'], body['scale']
    buffer = Buffer()
    index_of = {name: i for i, name in enumerate(JOINT_ORDER)}
    count = len(body['positions'])
    joint_ids = np.zeros((count, 4), np.uint8)
    joint_weights = np.zeros((count, 4), np.float32)
    for i, weights in enumerate(body['weights']):
        top = sorted(weights.items(), key=lambda item: -item[1])[:4]
        total = sum(w for _, w in top)
        for k, (name, w) in enumerate(top):
            joint_ids[i, k], joint_weights[i, k] = index_of[name], w / total
    # weights in bytes (glTF's normalised unsigned byte), each vertex's four still summing to exactly one
    byte_weights = np.rint(joint_weights * 255).astype(np.int32)
    biggest = byte_weights.argmax(axis=1)
    byte_weights[np.arange(count), biggest] += 255 - byte_weights.sum(axis=1)
    joint_ids[byte_weights == 0] = 0
    rgba = np.c_[body['colours'], np.ones(count)]
    attributes = {
        'POSITION': buffer.add(body['positions'].astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
        'NORMAL': buffer.add(body['normals'].astype(np.float32), 'VEC3', 5126, 34962),
        'TEXCOORD_0': buffer.add(np.uint16(np.rint(body['uv'] * 65535)), 'VEC2', 5123, 34962, normalized=True),
        'COLOR_0': buffer.add(np.uint16(np.rint(rgba * 65535)), 'VEC4', 5123, 34962, normalized=True),
        'JOINTS_0': buffer.add(joint_ids, 'VEC4', 5121, 34962),
        'WEIGHTS_0': buffer.add(byte_weights.astype(np.uint8), 'VEC4', 5121, 34962, normalized=True)}
    indices = buffer.add(body['faces'].astype(np.uint16 if count < 65536 else np.uint32).reshape(-1, 1), 'SCALAR',
                         5123 if count < 65536 else 5125, 34963)
    # The shade a body leaves on the ground it stands on: without it a figure floats. A soft dark disc under the
    # feet, belonging to the figure's root so that it stays on the ground whatever the body does.
    radius, depth, lift = GROUND_SHADE
    rim = 14
    ground = [(0.0, 0.0, depth)] + [(f * math.cos(2 * math.pi * k / rim), f * math.sin(2 * math.pi * k / rim), a)
                                    for f, a in ((0.42, depth * 0.72), (0.74, depth * 0.24), (1.0, 0.0)) for k in range(rim)]
    ground_at = np.array([[x * radius * scale, lift, z * radius * 1.12 * scale + 0.03] for x, z, _ in ground], np.float32)
    ground_rgba = np.array([[0.0, 0.0, 0.0, a] for _, _, a in ground])
    ground_faces = [(0, 1 + (k + 1) % rim, 1 + k) for k in range(rim)]
    for ring in range(2):
        a, b = 1 + ring * rim, 1 + (ring + 1) * rim
        for k in range(rim):
            j = (k + 1) % rim
            ground_faces += [(a + k, a + j, b + j), (a + k, b + j, b + k)]
    ground_weights = np.zeros((len(ground), 4), np.float32); ground_weights[:, 0] = 1.0
    ground_attributes = {
        'POSITION': buffer.add(ground_at, 'VEC3', 5126, 34962, bounds=True),
        'NORMAL': buffer.add(np.tile(np.array([0.0, 1.0, 0.0], np.float32), (len(ground), 1)), 'VEC3', 5126, 34962),
        'COLOR_0': buffer.add(np.uint16(np.rint(ground_rgba * 65535)), 'VEC4', 5123, 34962, normalized=True),
        'JOINTS_0': buffer.add(np.zeros((len(ground), 4), np.uint8), 'VEC4', 5121, 34962),
        'WEIGHTS_0': buffer.add(ground_weights, 'VEC4', 5126, 34962)}
    ground_indices = buffer.add(np.array(ground_faces, np.uint16).reshape(-1, 1), 'SCALAR', 5123, 34963)
    # nodes: 0 the figure, 1 its mesh, then the joints
    nodes = [{'name': 'Figure', 'children': [2]}, {'name': 'Body', 'mesh': 0, 'skin': 0}]
    first = len(nodes)
    for name in JOINT_ORDER:
        parent, position = joints[name]
        offset = (np.array(position, float) - (np.array(joints[parent][1], float) if parent else 0.0)) * scale
        nodes.append({'name': name, 'translation': [float(v) for v in offset]})
    for name in JOINT_ORDER:
        parent = joints[name][0]
        if parent:
            nodes[first + index_of[parent]].setdefault('children', []).append(first + index_of[name])
    inverse = np.tile(np.eye(4, dtype=np.float32), (len(JOINT_ORDER), 1, 1))
    for i, name in enumerate(JOINT_ORDER):
        inverse[i, 3, :3] = -np.array(joints[name][1], np.float32) * scale          # column-major: translation in the last row
    skin = {'joints': [first + i for i in range(len(JOINT_ORDER))], 'skeleton': first,
            'inverseBindMatrices': buffer.add(inverse.reshape(-1, 16), 'MAT4', 5126)}
    animations = []
    for clip, (pose_at, seconds, frames) in CLIPS.items():
        if clip == 'signal' and 'signal' not in spec.get('clips', ()):
            continue
        pose_at = clip_pose(spec, clip)
        if clip == 'walk':                                    # a shorter body takes shorter steps in less time, at the same pace
            seconds = seconds * spec['height'] / REFERENCE_M
        times = np.linspace(0, seconds, frames + 1, dtype=np.float32)
        poses = [pose_at(k / frames) for k in range(frames)] + [pose_at(0.0)]
        time_accessor = buffer.add(times.reshape(-1, 1), 'SCALAR', 5126, bounds=True)
        samplers, channels = [], []
        for name in JOINT_ORDER[1:]:
            keys = np.array([quaternion(p.get(name, np.eye(3))) for p in poses], np.float32)
            for k in range(1, len(keys)):                    # the short way round between neighbouring keys
                if np.dot(keys[k], keys[k - 1]) < 0:
                    keys[k] = -keys[k]
            samplers.append({'input': time_accessor, 'output': buffer.add(keys, 'VEC4', 5126), 'interpolation': 'LINEAR'})
            channels.append({'sampler': len(samplers) - 1, 'target': {'node': first + index_of[name], 'path': 'rotation'}})
        rest = (np.array(joints['pelvis'][1], float) - np.array(joints['root'][1], float))
        moves = np.array([(rest + p['pelvis_shift']) * scale for p in poses], np.float32)
        samplers.append({'input': time_accessor, 'output': buffer.add(moves, 'VEC3', 5126), 'interpolation': 'LINEAR'})
        channels.append({'sampler': len(samplers) - 1, 'target': {'node': first + index_of['pelvis'], 'path': 'translation'}})
        animations.append({'name': clip, 'samplers': samplers, 'channels': channels})
    texture_view = buffer.image(body.get('texture') or face_texture(spec))
    blob = bytes(buffer.blob) + b'\0' * (-len(buffer.blob) % 4)
    doc = {
        'asset': {'version': '2.0', 'generator': f'AeroDT {Path(TOOL).name} {VERSION}'},
        'scene': 0, 'scenes': [{'nodes': [0,1]}], 'nodes': nodes,
        'meshes': [{'name': 'Body', 'primitives': [{'attributes': attributes, 'indices': indices, 'material': 0, 'mode': 4},
                                                   {'attributes': ground_attributes, 'indices': ground_indices, 'material': 1, 'mode': 4}]}],
        'skins': [skin], 'animations': animations,
        'materials': [{'name': 'Person', 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0.0, 'roughnessFactor': 0.82}},
                      {'name': 'GroundShade', 'pbrMetallicRoughness': {'baseColorFactor': [0.0, 0.0, 0.0, 1.0], 'metallicFactor': 0.0, 'roughnessFactor': 1.0},
                       'alphaMode': 'BLEND'}],
        'textures': [{'source': 0, 'sampler': 0}], 'images': [{'bufferView': texture_view, 'mimeType': 'image/png', 'name': 'face'}],
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}],
        'bufferViews': buffer.views, 'accessors': buffer.accessors, 'buffers': [{'byteLength': len(blob)}]}
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)) + struct.pack('<I4s', len(text), b'JSON') + text
            + struct.pack('<I4s', len(blob), b'BIN\x00') + blob)


# ---- who they are ---------------------------------------------------------------------------------------------

def person(title, sex, height, top, legs, hair, colours, **more):
    base = dict(belt='#231f1c', sole='#1a1a1a', shirt='#e9e7e1', hose='#caa48a', bag='#2b2f36', tie='#2a3350', band='#c9cdd0', gear='#22262b')
    return dict(title=title, sex=sex, height=height, top=top, legs=legs, hair=hair, colours={**base, **colours}, **more)


CAST = {
    'aerodt_person_01': person('Traveller, navy jacket', 'm', 1.77, 'jacket', 'trousers', 'side_part',
                               dict(skin='#e2b697', hair='#1b1613', top='#27324a', legs='#3a3d42', shoes='#2a211c', shirt='#dfe3e8'), age=38, stand=dict(stand='relaxed', lean=-1)),
    'aerodt_person_02': person('Traveller, camel coat', 'f', 1.64, 'coat', 'slim', 'long',
                               dict(skin='#eac4a8', hair='#231914', top='#b08a5e', legs='#22252b', shoes='#1d1b1b', shirt='#efe9df', bag='#5a3b2a'),
                               extras=('tote',), age=31, bangs='see_through', stand=dict(stand='relaxed', lean=1)),
    'aerodt_person_03': person('Traveller, grey hoodie', 'm', 1.80, 'hoodie', 'trousers', 'two_block',
                               dict(skin='#d7a988', hair='#151211', top='#7c8288', legs='#2c3848', shoes='#e6e4de', sole='#f4f4f0', bag='#3d4a3a'),
                               extras=('backpack', 'phone'), age=24, stand=dict(stand='phone', lean=1)),
    'aerodt_person_04': person('Traveller, cream knit and skirt', 'f', 1.61, 'knit', 'skirt', 'bob',
                               dict(skin='#edc9ae', hair='#3a2618', top='#e6dcc8', legs='#4a2f33', shoes='#3b2a22', hose='#2a2424'), age=27, bangs='see_through',
                               stand=dict(stand='clasped', lean=-1)),
    'aerodt_person_05': person('Traveller, olive polo', 'm', 1.72, 'polo', 'trousers', 'side_part',
                               dict(skin='#c99673', hair='#7d7a76', top='#566147', legs='#b6a78c', shoes='#4a3526', shirt='#566147'), girth=1.12, age=58, stand=dict(stand='behind', lean=1)),
    'aerodt_person_06': person('Traveller, light blue shirt', 'f', 1.68, 'shirt', 'trousers', 'bun',
                               dict(skin='#d9ab8c', hair='#17120f', top='#aebfd2', legs='#2a2d33', shoes='#262220', shirt='#aebfd2', bag='#23262c'),
                               extras=('backpack', 'phone'), age=41, stand=dict(stand='phone', lean=-1)),
    'aerodt_person_07': person('Traveller, white T-shirt', 'm', 1.75, 'tshirt', 'slim', 'dandy',
                               dict(skin='#d4a283', hair='#120f0d', top='#e8e6e1', legs='#35506e', shoes='#d9d6cf', sole='#efefec'), age=29, stand=dict(stand='relaxed', lean=1)),
    'aerodt_person_08': person('Traveller, burgundy jacket', 'f', 1.59, 'jacket', 'trousers', 'perm',
                               dict(skin='#e6bf9f', hair='#b9b5ae', top='#6a2c35', legs='#3f3a36', shoes='#2a2422', shirt='#ece6da'), girth=1.08, age=66, stand=dict(stand='clasped', lean=1)),
    'aerodt_ground_crew_01': person('Ground crew, yellow vest', 'm', 1.76, 'vest', 'trousers', 'two_block',
                                    dict(skin='#dcae8e', hair='#16120f', top='#c8d81e', legs='#252a33', shoes='#17191c', shirt='#2d3a4f', gear='#d8501e'),
                                    extras=('ear_defenders',), clips=('signal',), age=36, stand=dict(stand='relaxed', lean=1)),
    'aerodt_ground_crew_02': person('Ground crew, orange vest', 'f', 1.66, 'vest', 'trousers', 'bun',
                                    dict(skin='#e8c3a6', hair='#1c1512', top='#ee6a1c', legs='#262b34', shoes='#17191c', shirt='#2d3a4f', gear='#2a2d31'),
                                    extras=('ear_defenders',), clips=('signal',), age=29, stand=dict(stand='relaxed', lean=-1)),
    'aerodt_staff_01': person('Terminal staff, navy uniform', 'f', 1.65, 'jacket', 'skirt', 'bun',
                              dict(skin='#eac5a9', hair='#191310', top='#1c2a44', legs='#1c2a44', shoes='#17171a', shirt='#f1efe9', tie='#b23a3a', hose='#3a2f2c'),
                              tie=True, extras=('lanyard',), age=30, stand=dict(stand='clasped', lean=-1)),
    'aerodt_pilot_01': person('Pilot', 'm', 1.78, 'shirt', 'trousers', 'side_part',
                              dict(skin='#deb292', hair='#17130f', top='#f0f1f2', legs='#1a2236', shoes='#141416', shirt='#f0f1f2', tie='#1a2236',
                                   gear='#23262b'), extras=('ear_defenders',), tie=True, age=42),
    'aerodt_officer_01': person('Security officer', 'm', 1.79, 'shirt', 'trousers', 'crop',
                                dict(skin='#d6a685', hair='#14110f', top='#a9bdd3', legs='#1e222b', shoes='#141416', shirt='#a9bdd3', gear='#1e222b'),
                                extras=('cap', 'lanyard'), girth=1.06, age=45, stand=dict(stand='behind', lean=-1)),
    # Children travelling with their families (2026-11-23, user: "사람 중에 애기들도"). A child is drawn by the same
    # rules at its own stature: the head keeps more of its size than the body does (head_form), so it reads as a
    # child's and not as a small adult's.
    'aerodt_child_01': person('Child, red hoodie', 'm', 1.24, 'hoodie', 'slim', 'dandy',
                              dict(skin='#eac3a4', hair='#1c1512', top='#c8463c', legs='#2f3f58', shoes='#f1f1ee', sole='#d9d9d5', bag='#f2b632'),
                              extras=('backpack',), girth=0.92, age=8, stand=dict(stand='relaxed', lean=1)),
    'aerodt_child_02': person('Child, yellow knit and skirt', 'f', 1.16, 'knit', 'skirt', 'bob',
                              dict(skin='#f0cdb2', hair='#2b1d15', top='#f2d36b', legs='#5b7fa8', shoes='#e07b8a', hose='#f4f0ea'),
                              girth=0.9, age=7, bangs='see_through', stand=dict(stand='clasped', lean=-1)),
    'aerodt_child_03': person('Child, striped T-shirt', 'm', 1.02, 'tshirt', 'trousers', 'two_block',
                              dict(skin='#e8bf9f', hair='#16110e', top='#6fa8d8', legs='#3b4a3e', shoes='#2d6bd0', sole='#f0f0ec'),
                              girth=0.9, age=5, stand=dict(stand='relaxed', lean=-1)),
}
for key, design in PORTRAITS.items():
    CAST['aerodt_'+key]['portrait'] = design
    CAST['aerodt_'+key]['portrait_id'] = key

ROLES = {'passenger': [k for k in CAST if 'person' in k], 'crew': [k for k in CAST if 'crew' in k],
         'staff': ['aerodt_staff_01'], 'officer': ['aerodt_officer_01'], 'pilot': ['aerodt_pilot_01'],
         'child': [k for k in CAST if 'child' in k]}


# ---- pictures, records, the library -----------------------------------------------------------------------------

def render(body, pose=None, size=(360, 640), turn=28.0, frame=None, sun=(0.45, 0.75, 0.48)):
    """A picture of the figure lit as the display lights it (its own normals, a constant and the sun), for the
    library's thumbnail and for looking at a pose or a face without a browser. `sun` is where the sun is, in the
    figure's own axes."""
    import open3d as o3d
    positions = body['positions'] if pose is None else skinned(body['positions'], body['weights'], body['joints'], pose, body['scale'])
    normals = body['normals'] if pose is None else skinned_normals(body['normals'], body['weights'], body['joints'], pose)
    faces = body['faces']
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(positions.astype(np.float32)), o3d.core.Tensor(faces.astype(np.uint32)))
    w, h = size
    height, middle = (body['scale'] * 1.86, body['scale'] * 1.86 * 0.52) if frame is None else (frame[1], frame[0])
    a = math.radians(turn)
    forward = np.array([-math.sin(a), -0.10, -math.cos(a)]); forward /= np.linalg.norm(forward)
    right = np.cross(forward, [0, 1, 0]); right /= np.linalg.norm(right)
    up = np.cross(right, forward)
    eye = np.array([0, middle, 0.0]) - forward * 6.0
    xs = ((np.arange(w) + 0.5) / w - 0.5) * height * w / h
    ys = (0.5 - (np.arange(h) + 0.5) / h) * height
    origin = eye[None, None] + xs[None, :, None] * right + ys[:, None, None] * up
    rays = np.concatenate([origin, np.broadcast_to(forward, origin.shape)], axis=2).astype(np.float32)
    hit = scene.cast_rays(o3d.core.Tensor(rays))
    ids = hit['primitive_ids'].numpy()
    ok = ids != scene.INVALID_ID
    image = np.full((h, w, 3), 0.86)
    tri = faces[ids[ok]]
    uvw = hit['primitive_uvs'].numpy()[ok]
    bary = np.c_[1 - uvw.sum(axis=1), uvw]
    colour = (body['colours'][tri] * bary[:, :, None]).sum(axis=1)
    uv = (body['uv'][tri] * bary[:, :, None]).sum(axis=1)
    texture = np.asarray(Image.open(io.BytesIO(body['texture'])).convert('RGB'), float) / 255.0
    fx, fy = np.clip(uv[:, 0] * TEXTURE[0] - 0.5, 0, TEXTURE[0] - 1.001), np.clip(uv[:, 1] * TEXTURE[1] - 0.5, 0, TEXTURE[1] - 1.001)
    x0, y0 = fx.astype(int), fy.astype(int)
    tx, ty = (fx - x0)[:, None], (fy - y0)[:, None]
    texel = (texture[y0, x0] * (1 - tx) + texture[y0, x0 + 1] * tx) * (1 - ty) + (texture[y0 + 1, x0] * (1 - tx) + texture[y0 + 1, x0 + 1] * tx) * ty
    colour = colour * texel ** 2.2
    normal = (normals[tri] * bary[:, :, None]).sum(axis=1)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
    light = np.array(sun, float); light /= np.linalg.norm(light)
    lit = colour * (AMBIENT + SUNLIGHT * np.clip(normal @ light, 0, 1))[:, None]
    image[ok] = np.clip(lit, 0, 1) ** (1 / 2.2)
    return Image.fromarray(np.uint8(image * 255))


def record(asset_id, spec, body, raw, thumbnail):
    sha = lambda data: hashlib.sha256(data).hexdigest()
    clips = [name for name in CLIPS if name != 'signal' or 'signal' in spec.get('clips', ())]
    role = next(role for role, ids in ROLES.items() if asset_id in ids)
    return {
        'schema_version': 1, 'asset_id': asset_id, 'category': CATEGORY, 'purpose': 'visual_only',
        'title': f"AeroDT {spec['title']}", 'representation': 'representative', 'aliases': [f'{role}_{asset_id[-2:]}'],
        'source': {'provider': 'AeroDT', 'url': 'https://github.com/', 'original_file': TOOL, 'version': VERSION},
        'rights': {'label': 'project-authored', 'url': 'https://github.com/', 'credit': 'AeroDT', 'public_export': True,
                   'note': 'Original AeroDT mesh and animation. Fictional face material from an OpenAI image_gen reference. See cast_reference/projection.json with the builder.'},
        'model': {'path': 'model.glb', 'bytes': len(raw), 'sha256': sha(raw)},
        'thumbnail': {'path': 'thumbnail.jpg', 'bytes': len(thumbnail), 'sha256': sha(thumbnail)},
        'conversion': {'operation': 'generated', 'note': f'Built by {TOOL} ({VERSION}).'},
        'validation': {'container': 'passed', 'gltf_validator': 'not_run', 'browser': 'passed',
                       'browser_scope': 'Loaded, skinned and animated in the dashboard\'s Cesium view; see the development log.'},
        'display': {'scale_basis': 'Authored in metres at the figure\'s own stature.', 'browser_measured_extent': round(spec['height'], 3),
                    'native_height': round(spec['height'], 3), 'reference_height_m': round(spec['height'], 3),
                    'forward_axis': '+Z', 'role': role},
        'geometry': {'meshes': 1, 'materials': 2, 'animations': len(clips), 'skins': 1, 'joints': len(JOINT_ORDER), 'required_extensions': [],
                     'native_coordinates': 'glTF right-handed +Y up; the figure faces +Z; feet at y = 0',
                     'physical_dimensions_verified': False, 'rendered_triangles': int(len(body['faces'])), 'vertices': int(len(body['positions']))},
        'animation_clips': clips,
        'walk': {'speed_mps': WALK_MPS, 'cycle_s': round(WALK_S * spec['height'] / REFERENCE_M, 4),
                 'stride_m': round(STRIDE_M * spec['height'] / REFERENCE_M, 4)},
        'seat_height_m': SEAT_M,
    }


def build(library=LIBRARY, preview=None):
    library = Path(library)
    report = {}
    for asset_id, spec in CAST.items():
        body = assemble(spec)
        body['texture'] = face_texture(spec)
        raw = write_glb(spec, body)
        folder = library / CATEGORY / asset_id
        folder.mkdir(parents=True, exist_ok=True)
        standing = clip_pose(spec, 'idle')
        stream = io.BytesIO()
        render(body, standing(0.1)).save(stream, format='JPEG', quality=86)
        thumbnail = stream.getvalue()
        (folder / 'model.glb').write_bytes(raw)
        (folder / 'thumbnail.jpg').write_bytes(thumbnail)
        meta = record(asset_id, spec, body, raw, thumbnail)
        (folder / 'asset.json').write_bytes((json.dumps(meta, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
        (folder / 'attribution.txt').write_bytes(f"{meta['title']}\nAuthor: AeroDT (generated by {TOOL})\nFace material: original fictional OpenAI image_gen reference, cast_reference/projection.json\nRights: project-authored\n".encode('utf-8'))
        report[asset_id] = {'bytes': len(raw), 'triangles': int(len(body['faces'])), 'vertices': int(len(body['positions'])), 'height_m': spec['height']}
        if preview:
            Path(preview).mkdir(parents=True, exist_ok=True)
            sheet = Image.new('RGB', (360 * 9, 640), (220, 220, 220))
            for k, (pose, turn) in enumerate(((standing(0.1), 0.0), (standing(0.1), 150.0), (standing(0.6), 60.0), (walk_pose(0.0), 90.0),
                                              (walk_pose(0.30), 40.0), (sit_pose(0.0), 60.0))):
                sheet.paste(render(body, pose, turn=turn), (360 * k, 0))
            near = (body['scale'] * 1.63, body['scale'] * 0.50)   # the head and shoulders: in the sun, turned from it, and from the side
            straight = walk_pose(0.25)
            for k, (turn, sun) in enumerate(((12.0, (0.45, 0.75, 0.48)), (-30.0, (0.3, 0.7, -0.65)), (88.0, (0.45, 0.75, 0.48)))):
                sheet.paste(render(body, straight, turn=turn, frame=near, sun=sun), (360 * (6 + k), 0))
            sheet.save(Path(preview) / f'{asset_id}.png')
    return report


def register(library=LIBRARY):
    """Add the cast to the library's catalogue (rows only; the other rows stay as they are)."""
    path = Path(library) / 'catalog.json'
    raw = path.read_bytes()
    newline = '\r\n' if b'\r\n' in raw else '\n'
    catalog = json.loads(raw)
    known = {row['asset_id'] for row in catalog['assets']}
    for asset_id in CAST:
        if asset_id not in known:
            catalog['assets'].append({'asset_id': asset_id, 'metadata': f'{CATEGORY}/{asset_id}/asset.json'})
    path.write_bytes((json.dumps(catalog, ensure_ascii=False, indent=2) + '\n').replace('\n', newline).encode('utf-8'))


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--library', type=Path, default=LIBRARY)
    parser.add_argument('--preview', type=Path, help='also write a sheet of poses per figure here')
    parser.add_argument('--no-register', action='store_true', help='leave catalog.json alone')
    args = parser.parse_args()
    report = build(args.library, args.preview)
    if not args.no_register and (args.library / 'catalog.json').exists():
        register(args.library)
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
