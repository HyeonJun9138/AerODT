"""Library portrait and practice picture of a NASA reference aircraft, drawn from its published near model.

thumbnail.jpg (760 x 428) shows the file as the library does, laid down for cruise; practice.webp (640 x 400, clear
ground) shows it as it stands before take-off, the fans turned up. build_nasa_aircraft.py --pictures calls draw().
"""
import io
import math
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from glb_scene import read_glb
from split_rotor_nodes import write_glb

RENDERER = Path(__file__).resolve().parent / 'render_aircraft_views.cjs'
SIZE = 760, 428


def turn(node, axis, angle):
    """Turn a node on its own axis, on top of what the file gives it."""
    s, c = math.sin(angle / 2), math.cos(angle / 2)
    a = [s * (axis == k) for k in 'xyz'] + [c]
    b = node.get('rotation', [0, 0, 0, 1])
    x, y, z, w = a
    X, Y, Z, W = b
    node['rotation'] = [w * X + x * W + y * Z - z * Y, w * Y - x * Z + y * W + z * X, w * Z + x * Y - y * X + z * W, w * W - x * X - y * Y - z * Z]


def pose(doc, rotors, tilt):
    """Put a model at a tilt in degrees, 0 with the fans up: hinges, and the screw actuators as rotor_linkage.js poses them."""
    at = {n.get('name'): n for n in doc['nodes']}
    spec = rotors.get('tilt') or {}
    for h in spec.get('nodes', []):
        turn(at[h['name']], h['axis'], math.radians(tilt * h['sign'] + h['offset_deg']))
    for link in spec.get('links', []):
        fixed, pivot = np.array(link['fixed']), np.array(link['pivot'])
        x, y, z = np.array(link['moving_at_cruise']) - pivot
        a = math.radians(90 - tilt) * (1 if link['tilt_sign'] > 0 else -1)
        moving = pivot + (x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a), z)
        along = (moving - fixed) / np.linalg.norm(moving - fixed)
        for name, origin, up in ((link['barrel_node'], fixed, along), (link['piston_node'], moving, -along)):
            side = np.cross(up, (0, 0, 1.) if abs(up[2]) < .92 else (1., 0, 0))
            side /= np.linalg.norm(side)
            m = np.eye(4)
            m[:3, :3], m[:3, 3] = np.column_stack([side, up, np.cross(side, up)]), origin
            at[name]['matrix'] = m.T.ravel().tolist()


def shot(doc, blob, view):
    """The bytes render_aircraft_views.cjs gives for a view."""
    with tempfile.TemporaryDirectory() as spare:
        model = Path(spare) / 'model.glb'
        write_glb(model, doc, bytearray(blob))
        subprocess.run(['node', str(RENDERER), '--model', str(model), '--out', spare, '--views', view, '--portrait', 'fitted'], check=True, stdout=subprocess.DEVNULL)
        return (Path(spare) / (view + ('.jpg' if view == 'thumbnail' else '.webp'))).read_bytes()


def draw(home, meta):
    """Write both pictures into the aircraft's folder."""
    from PIL import Image, ImageChops
    doc, blob = read_glb(home / 'model.glb')
    picture = Image.open(io.BytesIO(shot(doc, blob, 'thumbnail'))).convert('RGB')
    ground = picture.getpixel((2, 2))
    box = ImageChops.difference(picture, Image.new('RGB', picture.size, ground)).convert('L').point(lambda v: 255 * (v > 9)).getbbox()
    part = picture.crop(box)
    k = min(SIZE[0] * .94 / part.width, SIZE[1] * .92 / part.height)
    part = part.resize((round(part.width * k), round(part.height * k)), Image.LANCZOS)
    portrait = Image.new('RGB', SIZE, ground)
    portrait.paste(part, ((SIZE[0] - part.width) // 2, (SIZE[1] - part.height) // 2))
    portrait.save(home / 'thumbnail.jpg', quality=90, optimize=True)
    pose(doc, meta['rotors'], 0)
    (home / 'practice.webp').write_bytes(shot(doc, blob, 'practice'))
