"""What the fixed-wing drones and the traffic quadcopter must keep: pivots, radii, contact plane, turns, node order.

Read by blender/drone_fixedwing_parts.py (which draws them) and build_fixedwing_drones.py (which assembles and checks).
Metres; +Y up, +Z nose, +X port. `turn` is the sense about the node's own axis in flight, the one the record holds.
`axis`: +Y for a lift rotor, +Z for a propeller on the centre line. `clock`: angle of the first blade, from +X toward +Z
for a lift rotor and from +X toward +Y for the others.

`movers`: the parts that turn besides the propellers, each a node of its own: (node, the node it hangs on, pivot, axis, channel).
A positive angle puts a trailing edge down, the rudder's to starboard, the nose wheel to starboard and rolls a wheel forward.
The pivots lie on the hinge lines the shapes are drawn with; drone_fixedwing_parts.py stops when they do not.
"""

# The place of a part's angle in a flight's `surface_deg`, and what the Library's stick does with it (control_surface_pose.js).
CHANNELS = ("left_aileron", "right_aileron", "elevator", "rudder", "wheels")
STICK = {"left_aileron": {"roll": 1}, "right_aileron": {"roll": -1}, "elevator": {"pitch": -1}, "rudder": {"yaw": 1}}


def surface(node, channel, pivot, axis, hole=None):
    """A control surface, and its pushrod: a child that turns back about the horn's hole, so that it only shifts."""
    rod = [(node + "_ROD", node, hole, tuple(0.0 - v for v in axis), channel)] if hole else []
    return [(node, None, pivot, axis, channel), *rod]


def pair(node, channels, pivot, axis, hole=None, upright=False):
    """The port surface and its mirror image. Both trailing edges go down by a positive angle, or both to starboard."""
    x, (a, b, c) = -1 if upright else 1, axis
    over = lambda p: p and (-p[0], *p[1:])
    return surface(node + "_L", channels[0], pivot, axis, hole) + surface(node + "_R", channels[1], over(pivot), (x * a, -x * b, -x * c), over(hole))


SPECS = {
    "vtol_pusher": dict(
        movers=pair("DRONE_AILERON", CHANNELS[:2], (.73331, .09328, -.08051), (-.996123, -.086131, -.017892), (.73497, .07433, -.08164))
        + surface("DRONE_ELEVATOR", "elevator", (0, .312, -.9391), (-1, 0, 0), (0, .29837, -.93979))
        + pair("DRONE_RUDDER", ("rudder",) * 2, (.38942, .20271, -.92166), (.282372, .947313, -.151206), (.37481, .20695, -.92236), upright=True),
        clearance=.22, gimbal=(0, -.104, .25), marking="label_vtol_pusher",
        rotors=[("DRONE_ROTOR_" + code, (sx * .36, .165, sz * .48), turn, .4 + (sx + sz) * .52, "y", .24)
                for code, sx, sz, turn in (("FL", 1, 1, -1), ("FR", -1, 1, 1), ("RL", 1, -1, 1), ("RR", -1, -1, -1))]
        + [("DRONE_PUSHER", (0, .032, -.74), 1, .92, "z", .17)]),
    "high_wing": dict(
        movers=pair("DRONE_AILERON", CHANNELS[:2], (.62639, .20058, -.03287), (-.999476, -.032385, -.000135), (.62695, .18331, -.03498))
        + pair("DRONE_ELEVATOR", ("elevator",) * 2, (.14673, .06194, -.53), (-.998149, -.060819, 0))
        + [("DRONE_ELEVATOR_L_ROD", "DRONE_ELEVATOR_L", (.14567, .07936, -.5305), (.998149, .060819, 0), "elevator")]
        + surface("DRONE_RUDDER", "rudder", (0, .176, -.561), (0, .982711, -.185149), (-.01788, .1763, -.55939))
        + [("DRONE_NOSE_STEER", None, (0, -.07363, .338), (0, -1, 0), "rudder"),
           ("DRONE_NOSE_WHEEL", "DRONE_NOSE_STEER", (0, -.0902, .389), (1, 0, 0), "wheels"),
           ("DRONE_WHEELS", None, (0, -.079, -.042), (1, 0, 0), "wheels")],
        gear=dict(wheelbase=.431, legs=[("nose", "DRONE_NOSE_WHEEL", .0398, "DRONE_NOSE_STEER"), ("main", "DRONE_WHEELS", .051, None)]),
        clearance=.13, gimbal=None, marking="label_high_wing",
                      rotors=[("DRONE_PROP_1", (0, .06, .632), 1, 2.05, "z", .15)]),
    "powered_glider": dict(
        movers=pair("DRONE_AILERON", CHANNELS[:2], (.88427, .08619, .0121), (-.99633, -.079601, .031462), (.88519, .07446, .01148))
        + pair("DRONE_ELEVATOR", ("elevator",) * 2, (.11948, .2484, -.652), (-.999799, -.020075, 0))
        + [("DRONE_ELEVATOR_L_ROD", "DRONE_ELEVATOR_L", (.11973, .23575, -.65248), (.999799, .020075, 0), "elevator")]
        + surface("DRONE_RUDDER", "rudder", (0, .162, -.627), (0, .971959, -.235152), (-.01664, .1621, -.62659))
        + [("DRONE_NOSE_STEER", None, (0, -.06425, .438), (0, -1, 0), "rudder")],
        clearance=.12, gimbal=None, marking="label_powered_glider",
                           rotors=[("DRONE_PROP_1", (0, .035, .697), 1, 2.21, "z", .13)]),
    # Drawn nose +Z, published nose +X (`turned`), where the map points it. No flight model reads it; `extent` is what it is scaled by.
    "amvlab": dict(clearance=.184, gimbal=None, marking=None, root="AMVLAB_DRONE", turned=True, extent=(.8236, .3681, .6550),
                   rotors=[("DRONE_ROTOR_" + code, (sx * .249, .158, sz * .2435), turn, -1.178, "y", .1790)
                           for code, sx, sz, turn in (("FL", 1, 1, -1), ("FR", -1, 1, 1), ("RL", 1, -1, 1), ("RR", -1, -1, -1))]),
}
