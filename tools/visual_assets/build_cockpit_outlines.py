"""Plan outlines of the AAM aircraft for the cockpit propulsion page: python build_cockpit_outlines.py

The distant exterior model of each aircraft is looked at from above with everything that turns or tilts taken off, and the
edge of what is left is written to cockpit_airframe_outlines.js as an SVG path in metres (x to starboard, y aft, from the
centre the rotor stations are counted from). Run it again when an exterior changes shape. Needs cv2 (the python_venv of the
run environment)."""
import json
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glb_scene import accessor, node_matrix, read_glb

ROOT = Path(__file__).resolve().parents[2]
AIRCRAFT = ROOT / 'models/visual_assets/aircraft/civilian'
TARGET = ROOT / 'solutions/aam/integrated_operations/ui/cockpit/cockpit_airframe_outlines.js'
# How far forward the drawn aircraft's own centre lies of the centre its flight model counts from (metres):
# rear rotor of the drawing against the rear rotor station of the package.
SHIFT = {'kp2a': -.68, 'joby_s4': 0., 'amvlab_evtol': -.64, 'projectairsim_airtaxi': 0., 'volocity': 0.}
MOVING = ('propeller', 'blade', 'motion_blur', 'rotor_disc')
PIXELS = 60  # per metre
SMOOTH = {'amvlab_evtol': 3.2}  # pixels an edge may be moved to save points


def names(items):
    return {item if isinstance(item, str) else item['name'] for item in items or []}


def outline(asset):
    folder = AIRCRAFT / asset
    visual = json.loads((folder / 'asset.json').read_text(encoding='utf-8'))['flight_visual']
    rotors = visual['rotors']
    moving = names(rotors.get('nodes')) | names((rotors.get('tilt') or {}).get('nodes'))
    scale = visual['display_extent_m'] / visual['measured_extent_m']
    doc, blob = read_glb(folder / visual['distant_path'])
    faces = []

    def walk(index, above):
        node = doc['nodes'][index]
        name = node.get('name') or ''
        if name in moving or any(word in name.lower() for word in MOVING):
            return
        here = above @ node_matrix(node)
        if 'mesh' in node:
            for part in doc['meshes'][node['mesh']]['primitives']:
                points = accessor(doc, blob, part['attributes']['POSITION']) @ here[:3, :3].T + here[:3, 3]
                order = accessor(doc, blob, part['indices']).astype(int).reshape(-1, 3) if 'indices' in part else np.arange(len(points)).reshape(-1, 3)
                faces.append(points[order][:, :, [2, 0]] * scale)
        for child in node.get('children', []):
            walk(child, here)

    for index in doc['scenes'][doc.get('scene', 0)]['nodes']:
        walk(index, np.eye(4))
    flat = np.concatenate(faces)
    half = np.abs(flat[:, :, 0]).max()
    low, high = flat[:, :, 1].min(), flat[:, :, 1].max()
    pad = 20
    middle = int(np.ceil(half * PIXELS)) + pad
    image = np.zeros((int(np.ceil((high - low) * PIXELS)) + 2 * pad, 2 * middle + 1), np.uint8)
    pixels = np.stack([flat[:, :, 0] * PIXELS + middle, (high - flat[:, :, 1]) * PIXELS + pad], 2)
    for face in np.round(pixels).astype(np.int32):
        cv2.fillConvexPoly(image, face, 255)
    image = cv2.morphologyEx(np.maximum(image, image[:, ::-1]), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    path = ''
    for edge in cv2.findContours(image, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)[0]:
        if cv2.contourArea(edge) < .05 * PIXELS ** 2:
            continue
        points = cv2.approxPolyDP(edge, SMOOTH.get(asset, 2.2), True)[:, 0].astype(float)
        metres = np.stack([(points[:, 0] - middle) / PIXELS, (points[:, 1] - pad) / PIXELS - high - SHIFT[asset]], 1)
        path += 'M' + 'L'.join(f'{x:.2f} {y:.2f}' for x, y in metres) + 'Z'
    return path


def main():
    rows = ''.join(f"  {asset}: '{outline(asset)}',\n" for asset in SHIFT)
    TARGET.write_text('// Written by tools/visual_assets/build_cockpit_outlines.py from the exterior models: do not edit by hand.\n'
                      '// Each aircraft seen from above without its rotors, in metres: x to starboard, y aft.\n'
                      'export const OUTLINES = {\n' + rows + '};\n', encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
