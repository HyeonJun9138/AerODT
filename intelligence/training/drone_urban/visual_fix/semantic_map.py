"""The campus as a map of what is where, on the aerial photograph's grid: the structure a drone can carry and match
what its camera sees against (trees, kerbs, lane marks, walks, roads, lawns, the lake, buildings), drawn from
konkuk_campus.json, the simulator's own vector map in site metres.

Layers (one uint8 plane each, 255 inside):
    road, walk, parking, kerb, divider, mark, green, water, building, tree
"""
import numpy as np
import cv2

from . import geo

LAYERS = ("road", "walk", "parking", "kerb", "divider", "mark", "green", "water", "building", "tree")


def _pixels(ortho, points):
    points = np.asarray(points, np.float64)[:, :2]
    return np.round(ortho.pixel(points[:, 0], points[:, 1]) * 8).astype(np.int32)  # 3 fractional bits


def semantic_map(ortho, campus=None):
    """(H, W, len(LAYERS)) uint8 on the ortho picture's grid."""
    campus = campus or geo.campus()
    h, w = ortho.picture.shape[:2]
    planes = {name: np.zeros((h, w), np.uint8) for name in LAYERS}
    m = ortho.metres

    def fill(name, points, holes=()):
        rings = [_pixels(ortho, points)] + [_pixels(ortho, hole) for hole in holes]
        cv2.fillPoly(planes[name], [rings[0]], 255, cv2.LINE_AA, 3)
        for ring in rings[1:]:
            cv2.fillPoly(planes[name], [ring], 0, cv2.LINE_AA, 3)

    def line(name, points, width_m):
        thickness = max(1, int(round(width_m / m)))
        cv2.polylines(planes[name], [_pixels(ortho, points)], False, 255, thickness, cv2.LINE_AA, 3)

    survey = campus["street_survey"]
    for area in survey["areas"]:
        target = {"road": "road", "walk": "walk", "paving": "walk", "parking": "parking"}.get(area["kind"])
        if target:
            fill(target, area["points"])
    for path in campus["paths"]:
        target = {"road": "road", "service": "road", "avenue": "road"}.get(path["kind"], "walk")
        line(target, path["points"], path.get("width_m", 2.))
    for paved in campus.get("paved", []):
        fill("walk", paved["points"])
    for lawn in campus["lawns"]:
        fill("green", lawn["points"])
    for water in campus["water"]:
        fill("water", water["points"], water.get("holes", []))
    for building in campus["buildings"]:
        fill("building", building["footprint"])
    for item in survey["lines"]:
        target = {"curb": "kerb", "divider": "divider", "ramp": "divider", "mark": "mark"}[item["kind"]]
        line(target, item["points"], max(item.get("width_m", .15), .3))
    for n, e, height in list(campus["trees"]) + list(campus["observation_trees"]):
        x, y = ortho.pixel(n, e)
        radius = max(2., .32 * height) / m
        cv2.circle(planes["tree"], (int(round(x * 8)), int(round(y * 8))), int(round(radius * 8)), 255, -1, cv2.LINE_AA, 3)
    return np.stack([planes[name] for name in LAYERS], -1)


def colour(layers):
    """A picture of the layers for people to look at."""
    palette = {"road": (90, 90, 96), "walk": (190, 180, 160), "parking": (130, 130, 150), "green": (110, 170, 90),
               "water": (60, 120, 190), "building": (200, 120, 90), "tree": (40, 110, 50), "kerb": (250, 250, 250),
               "divider": (250, 220, 60), "mark": (255, 255, 255)}
    out = np.full(layers.shape[:2] + (3,), 30, np.float32)
    for index, name in enumerate(LAYERS):
        alpha = layers[..., index:index + 1].astype(np.float32) / 255
        out = out * (1 - alpha) + np.array(palette[name], np.float32) * alpha
    return out.astype(np.uint8)
