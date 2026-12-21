"""Gwanghwamun. Plan in the Gwanghwamun Square survey, arch sections estimated from the elevation."""
from math import sqrt

NAME = "광화문"
NORTH, EAST, HEIGHT = 282.3, 12., 19.5
HALF_WIDTH, HALF_DEPTH = 14.9, 6.4
# Across the facade, spring height, radius.
ARCHES = ((-8.3, 2.9, 1.85), (0., 3.35, 2.23), (8.3, 2.9, 1.85))
# Half span, half depth, gallery floor, eave height and rise to ridge.
STOREYS = ((10.8, 4.05, 7.28, 11.5, 2.12), (9.6, 3.05, 12.45, 15.94, 3.05))
OVERHANG_X, OVERHANG_Y = 2.2, 2.25


def touches(north, east, bottom, top, radius):
    x, y = east - EAST, north - NORTH
    if abs(y) > HALF_DEPTH + radius or bottom > HEIGHT + radius or abs(x) > HALF_WIDTH + radius:
        return False
    if bottom <= 7.94 + radius:
        for center, spring, half in ARCHES:
            dx = abs(x - center) + radius
            if dx < half:
                return top + radius >= spring + sqrt(half**2 - dx**2)
        return True
    # Above the parapet the two galleries and their hipped roofs step back from the wall.
    x, y = max(0., abs(x)-radius), max(0., abs(y)-radius)
    for width, depth, floor, eaves, rise in STOREYS:
        if top + radius < floor:
            continue
        if bottom - radius <= eaves and x <= width + .3 and y <= depth + .31:
            return True
        rx, ry = width + OVERHANG_X, depth + OVERHANG_Y
        if x > rx or y > ry or top + radius < eaves - 1.:
            continue
        t = min(rx-x, ry-y)/ry
        height = eaves + .88*(1-t) + rise*(.37*t+.63*t*t)
        if y <= .26 and x <= rx-ry+.4:
            height = eaves + rise + .51
        if bottom - radius <= height:
            return True
    return False
