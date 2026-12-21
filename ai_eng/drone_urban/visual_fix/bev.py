"""The ground under the drone as the downward lens sees it, laid north-up at the map's scale (bird's-eye view).

The recorded flights keep the six lenses of the camera rig as one 896 x 1344 atlas (`*_lenses.jpg`: two columns and
three rows, up|down, left|right, front|rear, 448 pixels each). The down lens is the top-right tile: a pinhole of 108
degrees each way (focal length 224 / tan 54 = 162.7 pixels), the nose at the top of the picture and the right wing at
its right (civil_profiles.json camera.reality_cameras.vertical_mounts). The drone is posed as three.js poses it
(drone_urban_world.js UrbanCamera.rigTransform: Euler(pitch, -heading, -roll, 'YXZ') in world x east, y up, z south),
and the campus ground is flat at height 0.
"""
import math

import cv2
import numpy as np

SIDE = 448
FOCAL = SIDE / 2 / math.tan(math.radians(54))
# Height of the down lens above the pose's altitude: the drone is drawn 0.096 m above it (clearance) and the lens
# sits 0.05 m below the drone's origin.
LENS_LIFT = 0.096 - 0.05


def down_lens(atlas):
    """The down lens's picture from a lens atlas (H x W x 3)."""
    return atlas[0:SIDE, SIDE:2 * SIDE]


def rotation(heading_deg, pitch_deg, roll_deg):
    """The drone's rotation, body to world (x east, y up, z south): Ry(-heading) Rx(pitch) Rz(-roll)."""
    h, p, r = (math.radians(v) for v in (-heading_deg, pitch_deg, -roll_deg))
    ry = np.array([[math.cos(h), 0, math.sin(h)], [0, 1, 0], [-math.sin(h), 0, math.cos(h)]])
    rx = np.array([[1, 0, 0], [0, math.cos(p), -math.sin(p)], [0, math.sin(p), math.cos(p)]])
    rz = np.array([[math.cos(r), -math.sin(r), 0], [math.sin(r), math.cos(r), 0], [0, 0, 1]])
    return ry @ rx @ rz


def ground_view(lens, pose, metres, size=128, lift=LENS_LIFT, centre=(0., 0.)):
    """The ground around the drone as the down lens saw it: a size x size north-up picture at `metres` a pixel,
    centred `centre` (north, east, metres) from the point under the drone, and the mask of what the lens saw.
    `pose`: heading_deg, pitch_deg, roll_deg and altitude_m (above the flat ground)."""
    r = rotation(pose["heading_deg"], pose.get("pitch_deg", 0.), pose.get("roll_deg", 0.))
    height = pose["altitude_m"] + lift
    half = (size - 1) / 2
    j, i = np.meshgrid(np.arange(size, dtype=np.float64), np.arange(size, dtype=np.float64))
    east = centre[1] + (j - half) * metres
    north = centre[0] - (i - half) * metres
    # From the lens to each ground point, in world (x east, y up, z south), then in the body's axes.
    world = np.stack([east, np.full_like(east, -height), -north], -1)
    body = world @ r            # r^T applied to each row vector
    depth = -body[..., 1]       # along the down lens's axis
    ok = depth > .05
    safe = np.where(ok, depth, 1.)
    u = SIDE / 2 - .5 + FOCAL * body[..., 0] / safe
    v = SIDE / 2 - .5 + FOCAL * body[..., 2] / safe
    ok &= (u >= 0) & (u <= SIDE - 1) & (v >= 0) & (v <= SIDE - 1)
    picture = cv2.remap(lens, u.astype(np.float32), v.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    picture[~ok] = 0
    return picture, ok
