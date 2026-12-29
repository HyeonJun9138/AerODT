"""Lines of the KP2A-SKID landing gear (file units, x forward, y up, z starboard), shared by the builder and Blender.

Two skid tubes on two continuous cross-tubes. A cross-tube runs level under the belly inside a fairing, bends down on
either side and is pinned in a saddle on the skid. The feet, track, tube sizes and the ground line are those of 2026-11-24.
"""
import numpy as np

SKID_Z, SKID_R = .700, .030
SKID_AFT, SKID_FWD, TOE_X, TOE_RISE = -.360, 1.980, 2.230, .135
STRUT_X = (1.520, .080)
FOOT_DX = .030                     # the feet stand this much further apart than the cross-tubes
CROSS_R = .021
CROSS_Y = .4685                    # belly .5115: .0220 above the tube for .018 of flexing
KNEE_Z, KNEE_R = .372, .105        # corner and radius of the bend
FAIRING_HALF = .410                # half span of the belly fairing
SLEEVE = (.475, .845)               # leg fairing, share of the way from the centre line to the foot
BOOT = .392
SHOE = .0018                       # shoes and lower saddle halves stand this far proud of the skid
SHOES = ((-.335, -.020), (.420, 1.180), (1.625, 1.820))


def curve(points, samples=8):
    """Catmull-Rom through the points."""
    p = np.asarray(points, float)
    p = np.vstack((2 * p[0] - p[1], p, 2 * p[-1] - p[-2]))
    t = np.linspace(0, 1, samples, endpoint=False)[:, None]
    out = [.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t ** 2 + (3 * b - a - 3 * c + d) * t ** 3)
           for a, b, c, d in zip(p, p[1:], p[2:], p[3:])]
    return np.vstack((*out, p[-2:-1]))


def skid_path(side):
    z = side * SKID_Z
    return curve([[SKID_AFT, SKID_R, z], [SKID_AFT + .3, SKID_R, z], [SKID_FWD - .4, SKID_R, z], [SKID_FWD, SKID_R, z],
                  [SKID_FWD + .14, SKID_R + .035, z], [TOE_X, SKID_R + TOE_RISE, z]])


def leg_direction():
    """From the foot up the leg, starboard side."""
    d = np.array([0., CROSS_Y - SKID_R, KNEE_Z - SKID_Z])
    return d / np.linalg.norm(d)


def leg_path(x, side, bend=12):
    """Centre line from the middle of the cross-tube to the foot in the skid."""
    dx = FOOT_DX if x > .8 else -FOOT_DX
    knee, foot = np.array([0., CROSS_Y, KNEE_Z]), np.array([0., SKID_R, SKID_Z])
    a, b = np.array([0., 0., -1.]), (foot - knee) / np.linalg.norm(foot - knee)
    half = np.arccos(np.clip(-a @ b, -1, 1)) / 2                      # half the turn
    cut = KNEE_R * np.tan(half)
    p0, p1 = knee + a * cut, knee + b * cut
    middle = p0 + np.array([0., -KNEE_R, 0.])
    turn = np.linspace(0, 2 * half, bend)
    arc = middle + KNEE_R * np.column_stack((np.zeros(bend), np.cos(turn), np.sin(turn)))
    down = p1 + np.linspace(0, 1, 14)[1:, None] * (foot - p1)
    points = np.vstack(([[0., CROSS_Y, z] for z in np.linspace(0, p0[2], 5)[:-1]], arc, down))
    share = np.clip((CROSS_Y - points[:, 1]) / (CROSS_Y - SKID_R), 0, 1)
    points[:, 0] = x + dx * share
    points[:, 2] *= side
    return points


def cross_tube(x):
    port, starboard = leg_path(x, -1), leg_path(x, 1)
    return np.vstack((port[::-1], starboard[1:]))
