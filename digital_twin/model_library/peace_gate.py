"""Seoul Olympic Park's World Peace Gate, shared by the mesh and the flight's contact test.

Metres from the centre of the registered roof, x across the entrance, y towards Peace Plaza.
Overall dimensions from KSPO (https://www.ksponco.or.kr/menu.es?mid=a20107010000).
The arch section and pier openings are estimates from the elevations, not construction drawings.
"""
from math import cos, hypot, radians, sin, sqrt

NAME = "세계평화의 문"
NORTH, EAST = -37.5, -90.7
C, S = cos(radians(20)), sin(radians(20))
HALF_LENGTH, HALF_WIDTH, HEIGHT = 18.5, 31., 24.
AISLE, PIER_EDGE = 4.2, 8.85
SIDE_OPENING, SIDE_CLEARANCE = 7.5, 9.4
BEAM_IN, BEAM_OUT, BEAM_BOTTOM, BEAM_TOP = 8.1, 11.2, 15.1, 18.65
HEARTH_RADIUS, HEARTH_HEIGHT = 1.86, .92


def edge(y):
    """Plan radius of the concave outer eaves through (22, 0) and (31, ±18.5)."""
    inset = HALF_WIDTH - 22
    radius = (HALF_LENGTH ** 2 + inset ** 2) / (2 * inset)
    return 22 + radius - sqrt(radius ** 2 - y ** 2)


def soffit(y):
    return 15.2 + 7.45 * (y / HALF_LENGTH) ** 2


def crown(y):
    return 18.25 + (HEIGHT - 18.25) * (y / HALF_LENGTH) ** 2


def touches(north, east, bottom, top, radius):
    """Contact with a rotor disc or a vertical climb, local heights from the foot of the gate."""
    dn, de = north - NORTH, east - EAST
    x, y = abs(de * S - dn * C), abs(de * C + dn * S)
    if y > HALF_LENGTH + radius or x > HALF_WIDTH + radius or bottom > HEIGHT + radius:
        return False
    if bottom <= HEARTH_HEIGHT + radius and hypot(x, y) <= HEARTH_RADIUS + radius:
        return True
    if x <= AISLE + radius and BEAM_IN - radius <= y <= BEAM_OUT + radius:
        if top >= BEAM_BOTTOM - radius and bottom <= BEAM_TOP + radius:
            return True
    # The longer sides of the piers are open too. Follow the wing curvature over both passages.
    if x < AISLE - radius:
        return False
    near, far = max(0., y - radius), min(HALF_LENGTH, y + radius)
    if bottom > crown(far) + radius or x > edge(far) + radius:
        return False
    if x <= PIER_EDGE + radius:
        return far >= SIDE_OPENING or top >= SIDE_CLEARANCE - radius
    return top >= soffit(near) - radius
