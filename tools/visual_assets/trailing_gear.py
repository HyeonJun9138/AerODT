"""Landing gear with trailing main legs and a steered nose leg, laid out as nodes for visualization/web/gear_pose.js.

build_nasa_aircraft.py and build_x57_airframe.py draw the parts; this says which node stands on which, where it turns and what
flight_visual.landing_gear reads. Points are metres, x to the nose, y up, z to starboard, in the frame the nodes hang in. The rest
pose is a leg without load with its wheels on the ground, as the KP-2A's (kp2a_landing_gear.py). The two main legs move alike, and
so do wheels on one axle: one node each, one draw.

A main leg trails: arm and wheel turn about the knee, so the node that slides ('piston') carries nothing and only says how high the
wheel has come, and the shock strut's rod is the link that keeps pointing at its upper pin. The nose leg slides along its rake.
"""
import math

import numpy as np

from kp2a_landing_gear import torque_link_table

ACROSS = (0, 0, 1)                                                 # every wheel, arm and link turns about it; rolling ahead is a negative angle


AIM = .3                                                           # how far down the strut the rod aims, of its length


def exact(v, digits=6):
    return [round(float(x), digits) + 0. for x in v]


def trailing_table(knee, hub, low, top, most, samples=11):
    """[height the wheel has come up, degrees of the arm about the knee, degrees of the rod about its lower pin on the arm]. The
    cylinder stands still, so the rod aims between its pin and its mouth: it stays inside and hardly leans."""
    knee, hub, low, top = (np.asarray(v, float)[:2] for v in (knee, hub, low, top))
    top = top + AIM * (low - top)
    long, drop = math.hypot(*(hub - knee)), hub[1] - knee[1]
    towards = lambda q: math.atan2(top[1] - q[1], top[0] - q[0])
    rows = []
    for up in np.linspace(0, most, samples):
        arm = math.asin(drop / long) - math.asin((drop + up) / long)        # it points aft: rising is a turn back about +z
        c, s = math.cos(arm), math.sin(arm)
        pin = knee + np.array([[c, -s], [s, c]]) @ (low - knee)
        rows.append([round(float(up), 5), *exact((math.degrees(arm), math.degrees(towards(pin) - towards(low) - arm)), 3)])
    return rows


def articulate(prefix, root, ends, reach, put, stroke, steer):
    """The record's legs and wheelbase. ends(part) -> the two points of a part's line, None for a part that is
    not there; reach(part) -> radius of a wheel; put(name, parent, at, part) -> name, a node at a point under another with that part
    drawn on it; part None: an empty node. stroke: height a leg gives under the parked weight and at its stop; steer: degrees either way."""
    wheel = lambda name, parent, part: {'node': put(name, parent, ends(part)[0], part), 'axis': list(ACROSS), 'radius': round(reach(part), 5)}
    knee, hub, (low, top) = ends('mainarm')[0], ends('mainwheel')[0], ends('mainrod')
    foot, arm = put(prefix + 'main_travel', root, hub, None), put(prefix + 'main_arms', root, knee, 'mainarm')
    main = {'name': 'main', 'piston': foot, 'axis': [0, 1, 0], 'static': stroke[0], 'max': stroke[1], 'wheels': [wheel(prefix + 'main_wheels', arm, 'mainwheel')],
            'links': {'upper': arm, 'lower': put(prefix + 'main_rods', arm, low, 'mainrod'), 'axis': list(ACROSS), 'table': trailing_table(knee, hub, low, top, stroke[1])}}
    (low, top), upper = ends('nosefork'), ends('noseupper')
    way = (top - low) / np.linalg.norm(top - low)
    pivot = put(prefix + 'nose_steer', root, low if upper is None else low + way * ((upper[0] - low) @ way), None)
    fork = put(prefix + 'nose_piston', pivot, low, 'nosefork')
    give = [round(v / float(way[1]), 5) for v in stroke]            # along a raked leg, so that every leg lowers the aircraft alike
    nose = {'name': 'nose', 'piston': fork, 'axis': exact(way), 'static': give[0], 'max': give[1], 'wheels': [wheel(prefix + 'nose_wheel', fork, 'nosewheel')],
            'steer': {'node': pivot, 'axis': exact(way), 'max_deg': steer}}
    if upper is not None:                                           # a leg that shows
        (a, bend), (b, _) = upper, ends('noselower')
        nose['links'] = {'upper': put(prefix + 'nose_link_upper', pivot, a, 'noseupper'), 'lower': put(prefix + 'nose_link_lower', fork, b, 'noselower'),
                         'axis': list(ACROSS), 'table': torque_link_table(a, b, bend, way, ACROSS, give[1])}
    return {'legs': [main, nose], 'modelled': 'legs without load, wheels on the ground', 'wheelbase_file': round(float(ends('nosewheel')[0][0] - hub[0]), 4)}
