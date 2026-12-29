"""What the four multirotor drones must keep, whatever is drawn round it: pivots, radii, contact plane, turns, node order.

Read by blender/drone_multirotor_parts.py (which draws them) and build_multirotor_drones.py (which assembles and checks).
Metres; +Y up, +Z nose, +X port. `turn` is the shaft's own sense about +Y in flight. For the three quads the record in
asset.json holds the opposite sign, the blade handedness (mission/catalog.py turns it round), and stays as it is.
`clock`: angle of the first blade from +X toward +Z, as the earlier drawings had it.
"""
import math

QUADS = (("compact", .35, .40, .26, .15), ("camera", .60, .39, .27, .16), ("utility", 1.10, .37, .30, .22))


def _quad(diagonal, lateral, radius, ground):
    fore = math.sqrt(.25 - lateral ** 2)
    rotors = [("DRONE_ROTOR_" + code, (sx * lateral * diagonal, .06 * diagonal, sz * fore * diagonal), -sx * sz, clock)
              for (code, sx, sz), clock in zip((("FL", 1, 1), ("FR", -1, 1), ("RL", 1, -1), ("RR", -1, -1)), (2.03, .44, 1.04, 2.72))]
    return dict(clearance=diagonal * ground, radius=diagonal * radius, rotors=rotors)


SPECS = {name: _quad(d, lat, r, g) for name, d, lat, r, g in QUADS}
SPECS["compact"] |= dict(gimbal=(0, -.02555, .056), marking="label_compact")
SPECS["camera"] |= dict(gimbal=(0, -.0504, .0984), marking="label_camera")
SPECS["utility"] |= dict(gimbal=(0, -.1353, .1001), marking="label_utility")
SPECS["hex_pro"] = dict(
    clearance=.28, radius=.24, gimbal=(0, -.145, .115), marking="label_hex_pro",
    rotors=[(f"DRONE_ROTOR_{i + 1}", (.6 * math.sin(math.radians(a)), .067, .6 * math.cos(math.radians(a))), (-1) ** (i + 1), .5 + .72 * i)
            for i, a in enumerate((30, -30, -90, -150, 150, 90))])
