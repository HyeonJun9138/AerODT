"""The landing gear that moves on the AMVLab eVTOL and the Joby S4 (2026-12-30): where it is cut, and its record.

visualization/web/gear_pose.js poses both as it poses the KP-2A (kp2a_landing_gear.py), from flight_visual.landing_gear:

- main leg, AMVLab: a leaf spring. The wheel in its fairing rises by the stroke and rolls, and the leaf turns about the
  point where it leaves the fuselage by the angle that keeps its foot in the fairing (the record's `links.upper`);
- main leg, Joby: the swept leg, with brake and wheel, slides up into its fairing along the line it comes out on;
- nose leg, both: everything under the collar steers about the oleo, the piston with fork and wheel rises, the torque
  links fold.

The files are drawn with the legs unloaded and the wheels on the ground: just the shape each aircraft had when its gear
was one piece. Standing, every leg is pressed by the same height, so all three wheels stay on the ground. Lengths are in
the file's scene units, +x nose, +y up, +z starboard; every node stands on its pivot, unturned.
"""
from __future__ import annotations

import math

import numpy as np

from kp2a_landing_gear import torque_link_table

VERSION = "evtol_running_gear_20261230"
# key: the key of what carries it (None: the airframe). An aircraft without a leaf has no main_*_leg.
TREE = {"main_R_leg": None, "main_R_piston": None, "main_R_wheel": "main_R_piston",
        "main_L_leg": None, "main_L_piston": None, "main_L_wheel": "main_L_piston",
        "nose_steer": None, "nose_link_upper": "nose_steer", "nose_piston": "nose_steer",
        "nose_link_lower": "nose_piston", "nose_wheel": "nose_piston"}
STEER_LIMIT_DEG = 50

_M = 1 / 2.149110824901418           # AMVLab scene units a metre (amvlab_airframe_geometry.M)
AMVLAB = {
    "prefix": "AMV",
    "main_wheel": (.115, .104, .660), "nose_wheel": (2.215, .082, 0.),              # centres; the height is the radius
    "leaf": ((.115 + .118 * _M, .588 * _M, .545 * _M), (.115 + .005 * _M, .415 * _M, .660 - .020 * _M)),      # root and foot
    "main_strut": (0., 1., 0.), "nose_strut": (0., 1., 0.), "steer": (2.215, .082, 0.),
    # torque links: pivots on the collar and on the crown fitting, and the elbow behind them
    "links": ((2.215 - .040 * _M, .4408736 * _M, 0.), (2.215 - .040 * _M, .3985 * _M, 0.), (2.215 - .108 * _M, .4244368 * _M, 0.)),
    "static": .008 * _M, "max": .018 * _M,                    # heights: the crown fitting stands 20 mm under the gland
}

_top, _crown = np.array([1.2600, .470, 0.]), np.array([1.300 - .010, .083 + .136, 0.])       # the Joby's nose oleo
_long = float(np.linalg.norm(_crown - _top))
_down = (_crown - _top) / _long
_at = lambda s, f: tuple(_top + _down * s + np.array([-_down[1], _down[0], 0.]) * f)  # noqa: E731   down the leg, ahead of it
JOBY = {
    "prefix": "Joby",
    "main_wheel": (-.148, .087, .5625), "nose_wheel": (1.300, .083, 0.),
    "main_strut": (.0927, .7571, -.6467),                      # up the line the leg comes out of its fairing on, starboard
    "nose_strut": tuple(-_down), "steer": tuple(_crown),
    "links": (_at(.158, -.024), _at(_long - .004, -.022), _at(_long * .5 + .092, -.064)),
    "static": .012, "max": .028,
}


def node(spec, key):
    return f"{spec['prefix']}_gear_{key}"


def tree(spec):
    return {key: carrier for key, carrier in TREE.items() if "leaf" in spec or not key.endswith("_leg")}


def _port(p):
    return p[0], p[1], -p[2]


def pivots(spec):
    """{key: where its node stands}, scene frame."""
    out = {}
    for side, turn in (("R", tuple), ("L", _port)):
        out[f"main_{side}_leg"] = turn(spec["leaf"][0]) if "leaf" in spec else None
        out[f"main_{side}_piston"] = out[f"main_{side}_wheel"] = turn(spec["main_wheel"])
    upper, lower, _ = spec["links"]
    out.update(nose_steer=spec["steer"], nose_link_upper=upper, nose_piston=spec["nose_wheel"], nose_link_lower=lower,
               nose_wheel=spec["nose_wheel"])
    return {key: np.asarray(out[key], float) for key in tree(spec)}


def leaf_table(spec, samples=11):
    """[stroke, degrees the leaf turns, 0] so that its foot rises with the wheel."""
    reach = np.subtract(spec["leaf"][1], spec["leaf"][0])
    length, start = math.hypot(reach[1], reach[2]), math.atan2(reach[1], reach[2])
    return [[round(float(c), 6), round(math.degrees(math.asin((reach[1] + c) / length) - start), 4), 0.]
            for c in np.linspace(0, spec["max"], samples)]


def record(spec):
    """flight_visual.landing_gear. Each wheel says where it stands (`at`: ahead of the main axle, to starboard), so that it
    rolls by the ground it passes over itself: in a turn the outer one further."""
    plain = lambda v: [round(float(x), 6) + 0. for x in v]  # noqa: E731
    wheel = lambda key, centre: [{"node": node(spec, key), "axis": [0., 0., 1.], "radius": centre[1],  # noqa: E731
                                  "at": plain((centre[0] - spec["main_wheel"][0], centre[2]))}]
    legs = []

    def leg(name, up, key, centre, **more):
        up = np.asarray(up, float) / np.linalg.norm(up)              # the same height is more stroke along a leaning strut
        legs.append({"name": name, "piston": node(spec, f"{name}_piston"), "axis": plain(up), "static": round(spec["static"] / up[1], 6),
                     "max": round(spec["max"] / up[1], 6), "wheels": wheel(key, centre), **more})
        return up

    for side, turn, hinge in (("R", tuple, -1.), ("L", _port, 1.)):
        leaf = {"links": {"upper": node(spec, f"main_{side}_leg"), "axis": [hinge, 0., 0.], "table": leaf_table(spec)}} if "leaf" in spec else {}
        leg(f"main_{side}", turn(spec["main_strut"]), f"main_{side}_wheel", turn(spec["main_wheel"]), **leaf)
    up = leg("nose", spec["nose_strut"], "nose_wheel", spec["nose_wheel"])
    most = legs[-1]["max"]
    legs[-1].update(links={"upper": node(spec, "nose_link_upper"), "lower": node(spec, "nose_link_lower"), "axis": [0., 0., 1.],
                           "table": [[round(float(c), 6), a, b] for c, (_, a, b) in
                                     zip(np.linspace(0, most, 11), torque_link_table(*spec["links"], up, (0., 0., 1.), most))]},
                    steer={"node": node(spec, "nose_steer"), "axis": plain(up), "max_deg": STEER_LIMIT_DEG})
    return {"version": VERSION, "kind": "wheels", "units": "file", "legs": legs,
            "modelled": "fully extended (unloaded), wheels on the ground datum",
            "wheelbase_file": round(spec["nose_wheel"][0] - spec["main_wheel"][0], 4)}


def turn(axis, degrees):
    """A turn about an axis through the origin, 4 x 4."""
    x, y, z = np.asarray(axis, float) / np.linalg.norm(axis)
    a, k = math.radians(degrees), np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    m = np.eye(4)
    m[:3, :3] += math.sin(a) * k + (1 - math.cos(a)) * k @ k
    return m


def moves(gear, share=0., steer=0., roll=0.):
    """{node name: what gear_pose.js puts after its translation}, 4 x 4, with every leg at `share` of its stroke (1: full),
    the nose leg steered and the wheels rolled by so many degrees; and how far the body stands lower."""
    out, drop = {}, 0.
    for leg in gear["legs"]:
        c = share * leg["max"]
        m = np.eye(4)
        m[:3, 3] = np.asarray(leg["axis"]) * c
        out[leg["piston"]] = m
        drop += c * abs(leg["axis"][1]) / len(gear["legs"])
        for wheel in leg["wheels"]:
            out[wheel["node"]] = turn(wheel["axis"], -roll)
        if "links" in leg:
            table = np.asarray(leg["links"]["table"])
            for column, part in ((1, "upper"), (2, "lower")):
                if part in leg["links"]:
                    out[leg["links"][part]] = turn(leg["links"]["axis"], np.interp(c, table[:, 0], table[:, column]))
        if "steer" in leg:
            out[leg["steer"]["node"]] = turn(leg["steer"]["axis"], steer)
    return out, drop
